use nsh_core::element::{CallbackRet, JsIn, PropError, TsTypes};
use nsh_core::prelude::*;

pub struct AsyncString(pub String);

impl CallbackRet for AsyncString {
    fn ts_type(_types: &mut TsTypes) -> String {
        "string | Promise<string>".to_string()
    }

    fn from_js(value: JsIn<'_>) -> Result<Self, PropError> {
        let text = <String as JsValue>::from_js(value)?;
        Ok(Self(text))
    }
}

#[native_module("quire-legado")]
fn native(registry: &mut Registry) {
    registry.module::<Legado>();
}

#[module]
pub struct Legado;

#[module]
impl Legado {
    pub const DIRECT_TASKS: bool = true;

    pub fn available() -> bool {
        imp::available()
    }

    pub fn open(storage_dir: String) -> Result<(), String> {
        imp::open(storage_dir)
    }

    pub fn cancel() {
        imp::cancel()
    }

    pub async fn import(text: String) -> Result<String, String> {
        imp::import(text).await
    }

    pub fn apply_replace(
        text: String,
        rules_json: String,
        context_json: String,
        target: String,
    ) -> Result<String, String> {
        imp::apply_replace(text, rules_json, context_json, target)
    }

    pub fn start_task(
        source_json: String,
        action: String,
        args_json: String,
    ) -> Result<String, String> {
        imp::start_task(source_json, action, args_json)
    }

    pub async fn next_task(task_id: String) -> Result<String, String> {
        imp::next_task(task_id).await
    }

    pub fn complete_task(request_id: String, response_json: String) -> Result<bool, String> {
        imp::complete_task(request_id, response_json)
    }

    pub fn cancel_task(task_id: String) -> Result<bool, String> {
        imp::cancel_task(task_id)
    }

    pub fn cookie_header(source_url: String, url: String) -> Result<String, String> {
        imp::cookie_header(source_url, url)
    }

    pub fn set_cookie(source_url: String, url: String, cookie: String) -> Result<String, String> {
        imp::set_cookie(source_url, url, cookie)
    }

    pub fn source_variable(source_url: String) -> Result<String, String> {
        imp::source_variable(source_url)
    }

    pub fn set_source_variable(source_url: String, value: String) -> Result<String, String> {
        imp::set_source_variable(source_url, value)
    }

    pub async fn download(
        source_json: String,
        url: String,
        dest_path: String,
    ) -> Result<String, String> {
        imp::download(source_json, url, dest_path).await
    }

    pub fn clear_cookies(source_url: String) -> Result<String, String> {
        imp::clear_cookies(source_url)
    }

    pub fn describe_source(text: String) -> Result<String, String> {
        imp::describe_source(text)
    }

    pub async fn execute(
        source_json: String,
        action: String,
        args_json: String,
        timeout_ms: u64,
        on_request: Callback<String, AsyncString>,
    ) -> Result<String, String> {
        imp::execute(source_json, action, args_json, timeout_ms, on_request).await
    }

    pub async fn download_interactive(
        source_json: String,
        url: String,
        dest_path: String,
        on_request: Callback<String, AsyncString>,
    ) -> Result<String, String> {
        imp::download_interactive(source_json, url, dest_path, on_request).await
    }

    pub fn events() -> Result<String, String> {
        imp::events()
    }
}

mod stores;

#[cfg(not(target_arch = "wasm32"))]
mod imp {
    use std::cell::RefCell;
    use std::collections::{HashMap, VecDeque};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Condvar, Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use nsh_core::prelude::{Callback, blocking, timer};
    use reqwest::Client;
    use reqwest::header::{HeaderName, HeaderValue};
    use reqwest::redirect::Policy;
    use rule_rt::{
        BrowserCapability, BrowserCompletion, BrowserRequest, BrowserResponse, CancelToken,
        CompiledRssSource, CompiledSource, Config, CookieStore, Engine, EngineEvent, Error,
        EventSink, HostBridge, HttpCompletion, HttpRequest, HttpResponse, HttpTransport,
        OperationHandle, Result as EngineResult, RssArticle, RssSession, RssSource, SourceSession,
        VariableStore, VerificationCompletion,
    };
    use serde::Deserialize;
    use serde_json::{Value, json};
    use tokio::runtime::{Builder as RuntimeBuilder, Runtime};

    use crate::AsyncString;
    use crate::stores::{CookieBank, PersistentCache, PersistentVariables};

    struct Clients {
        follow: Client,
        no_follow: Client,
    }

    #[derive(Clone)]
    enum CachedSession {
        Book(SourceSession),
        Rss(RssSession),
    }

    struct SessionEntry {
        session: CachedSession,
        last_access: u64,
    }

    struct SessionCache {
        entries: HashMap<String, SessionEntry>,
        clock: u64,
        capacity: usize,
    }

    impl SessionCache {
        fn new(capacity: usize) -> Self {
            Self {
                entries: HashMap::new(),
                clock: 0,
                capacity: capacity.max(1),
            }
        }

        fn get(&mut self, key: &str) -> Option<CachedSession> {
            self.clock = self.clock.wrapping_add(1);
            let clock = self.clock;
            let entry = self.entries.get_mut(key)?;
            entry.last_access = clock;
            Some(entry.session.clone())
        }

        fn put(&mut self, key: String, session: CachedSession) {
            self.clock = self.clock.wrapping_add(1);
            let clock = self.clock;
            self.entries.insert(
                key,
                SessionEntry {
                    session,
                    last_access: clock,
                },
            );
            while self.entries.len() > self.capacity {
                let Some(oldest) = self
                    .entries
                    .iter()
                    .min_by_key(|(_, entry)| entry.last_access)
                    .map(|(key, _)| key.clone())
                else {
                    break;
                };
                self.entries.remove(&oldest);
            }
        }
    }

    struct EventLog {
        entries: VecDeque<Value>,
        capacity: usize,
    }

    impl EventLog {
        fn new(capacity: usize) -> Self {
            Self {
                entries: VecDeque::new(),
                capacity: capacity.max(1),
            }
        }

        fn push(&mut self, event: EngineEvent) {
            if let Ok(value) = serde_json::to_value(event) {
                self.entries.push_back(value);
                while self.entries.len() > self.capacity {
                    self.entries.pop_front();
                }
            }
        }
    }

    struct StateEventSink {
        log: Arc<Mutex<EventLog>>,
    }

    impl EventSink for StateEventSink {
        fn emit(&self, event: EngineEvent) {
            if let Ok(mut log) = self.log.lock() {
                log.push(event);
            }
        }
    }

    struct TaskState {
        requests: VecDeque<Value>,
        result: Option<EngineResult<String>>,
        handle: Option<OperationHandle>,
        cancelled: bool,
    }

    struct TaskSlot {
        state: Mutex<TaskState>,
        wake: Condvar,
    }

    impl TaskSlot {
        fn new() -> Self {
            Self {
                state: Mutex::new(TaskState {
                    requests: VecDeque::new(),
                    result: None,
                    handle: None,
                    cancelled: false,
                }),
                wake: Condvar::new(),
            }
        }
    }

    enum PendingHost {
        Browser {
            task_id: String,
            done: BrowserCompletion,
        },
        Verification {
            task_id: String,
            done: VerificationCompletion,
        },
    }

    impl PendingHost {
        fn task_id(&self) -> &str {
            match self {
                Self::Browser { task_id, .. } | Self::Verification { task_id, .. } => task_id,
            }
        }
    }

    #[derive(Deserialize)]
    #[serde(
        tag = "type",
        rename_all = "snake_case",
        rename_all_fields = "camelCase"
    )]
    enum HostResponse {
        Browser { response: BrowserResponse },
        BrowserError { message: String },
        VerificationCode { code: String },
        VerificationError { message: String },
    }

    struct State {
        variables: Arc<PersistentVariables>,
        cookies: Arc<CookieBank>,
        cache: Arc<PersistentCache>,
        cancel: Mutex<CancelToken>,
        tasks: Mutex<HashMap<String, Arc<TaskSlot>>>,
        pending_host: Mutex<HashMap<String, PendingHost>>,
        clients: Arc<Clients>,
        sessions: Mutex<SessionCache>,
        events: Arc<Mutex<EventLog>>,
    }

    #[derive(Clone)]
    struct SourceMeta {
        source_url: String,
        login_url: Option<String>,
        has_login_check: bool,
    }

    struct TaskSource {
        state: Arc<State>,
        meta: Mutex<SourceMeta>,
    }

    thread_local! {
        static TASK_CONTEXT: RefCell<Option<(Arc<State>, String)>> = const { RefCell::new(None) };
    }

    struct TaskContextGuard {
        previous: Option<(Arc<State>, String)>,
    }

    impl TaskContextGuard {
        fn enter(state: Arc<State>, task_id: String) -> Self {
            let previous = TASK_CONTEXT.with(|cell| cell.borrow_mut().replace((state, task_id)));
            Self { previous }
        }
    }

    impl Drop for TaskContextGuard {
        fn drop(&mut self) {
            TASK_CONTEXT.with(|cell| {
                *cell.borrow_mut() = self.previous.take();
            });
        }
    }

    fn current_task_context() -> Option<(Arc<State>, String)> {
        TASK_CONTEXT.with(|cell| cell.borrow().clone())
    }

    static STATE: OnceLock<Mutex<Option<Arc<State>>>> = OnceLock::new();
    static NEXT_TASK: AtomicU64 = AtomicU64::new(1);
    static NEXT_REQUEST: AtomicU64 = AtomicU64::new(1);

    fn state_slot() -> &'static Mutex<Option<Arc<State>>> {
        STATE.get_or_init(|| Mutex::new(None))
    }

    fn runtime() -> &'static Runtime {
        static RUNTIME: OnceLock<Runtime> = OnceLock::new();
        RUNTIME.get_or_init(|| {
            RuntimeBuilder::new_multi_thread()
                .worker_threads(2)
                .thread_name("quire-legado-http")
                .enable_all()
                .build()
                .expect("build quire-legado tokio runtime")
        })
    }

    fn build_clients() -> Result<Clients, String> {
        let follow = Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .redirect(Policy::limited(10))
            .build()
            .map_err(|error| format!("build http client: {error}"))?;
        let no_follow = Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .redirect(Policy::none())
            .build()
            .map_err(|error| format!("build http client: {error}"))?;
        Ok(Clients { follow, no_follow })
    }

    fn ensure_state(storage_dir: &str) -> Result<Arc<State>, String> {
        let mut guard = state_slot()
            .lock()
            .map_err(|_| "engine lock poisoned".to_string())?;
        if let Some(state) = guard.as_ref() {
            return Ok(state.clone());
        }
        let dir = if storage_dir.trim().is_empty() {
            None
        } else {
            let path = PathBuf::from(storage_dir.trim());
            fs::create_dir_all(&path)
                .map_err(|error| format!("create storage dir {}: {error}", path.display()))?;
            Some(path)
        };
        let state = Arc::new(State {
            variables: Arc::new(PersistentVariables::new(dir.as_deref())),
            cookies: Arc::new(CookieBank::new(dir.as_deref())),
            cache: Arc::new(PersistentCache::new(dir.as_deref(), 4096)),
            cancel: Mutex::new(CancelToken::new()),
            tasks: Mutex::new(HashMap::new()),
            pending_host: Mutex::new(HashMap::new()),
            clients: Arc::new(build_clients()?),
            sessions: Mutex::new(SessionCache::new(32)),
            events: Arc::new(Mutex::new(EventLog::new(256))),
        });
        *guard = Some(state.clone());
        Ok(state)
    }

    fn current_state() -> Result<Arc<State>, String> {
        if let Ok(guard) = state_slot().lock() {
            if let Some(state) = guard.as_ref() {
                return Ok(state.clone());
            }
        }
        ensure_state("")
    }

    pub fn available() -> bool {
        true
    }

    pub fn open(storage_dir: String) -> Result<(), String> {
        ensure_state(&storage_dir).map(|_| ())
    }

    fn finish_task(slot: &TaskSlot, result: EngineResult<String>) {
        if let Ok(mut state) = slot.state.lock() {
            state.result = Some(result);
            slot.wake.notify_all();
        }
    }

    fn push_task_request(state: &Arc<State>, task_id: &str, request: Value) -> Result<(), String> {
        let slot = state
            .tasks
            .lock()
            .map_err(|_| "task lock poisoned".to_string())?
            .get(task_id)
            .cloned()
            .ok_or_else(|| "task not found".to_string())?;
        let mut guard = slot
            .state
            .lock()
            .map_err(|_| "task lock poisoned".to_string())?;
        if guard.cancelled || guard.result.is_some() {
            return Err("task not found".to_string());
        }
        guard.requests.push_back(request);
        drop(guard);
        slot.wake.notify_all();
        Ok(())
    }

    fn cancel_pending_for_task(state: &Arc<State>, task_id: &str) {
        let removed: Vec<PendingHost> = {
            let Ok(mut pending) = state.pending_host.lock() else {
                return;
            };
            let ids: Vec<String> = pending
                .iter()
                .filter(|(_, entry)| entry.task_id() == task_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| pending.remove(&id))
                .collect()
        };
        for entry in removed {
            match entry {
                PendingHost::Browser { done, .. } => done(Err(Error::Cancelled)),
                PendingHost::Verification { done, .. } => done(Err(Error::Cancelled)),
            }
        }
    }

    pub fn cancel() {
        let Ok(guard) = state_slot().lock() else {
            return;
        };
        let Some(state) = guard.as_ref().cloned() else {
            return;
        };
        drop(guard);
        let slots: Vec<Arc<TaskSlot>> = state
            .tasks
            .lock()
            .map(|mut tasks| tasks.drain().map(|(_, slot)| slot).collect())
            .unwrap_or_default();
        for slot in slots {
            let handle = {
                let Ok(mut task) = slot.state.lock() else {
                    continue;
                };
                task.cancelled = true;
                task.requests.clear();
                task.handle.take()
            };
            if let Some(handle) = handle {
                handle.cancel();
            }
            slot.wake.notify_all();
        }
        let pending: Vec<PendingHost> = state
            .pending_host
            .lock()
            .map(|mut pending| pending.drain().map(|(_, entry)| entry).collect())
            .unwrap_or_default();
        for entry in pending {
            match entry {
                PendingHost::Browser { done, .. } => done(Err(Error::Cancelled)),
                PendingHost::Verification { done, .. } => done(Err(Error::Cancelled)),
            }
        }
        if let Ok(mut slot) = state.cancel.lock() {
            let old = std::mem::replace(&mut *slot, CancelToken::new());
            old.cancel();
        }
    }

    async fn run<T: Send + 'static>(
        f: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        blocking(f)
            .await
            .map_err(|error| format!("engine task failed: {error}"))?
    }

    fn parse_rss_source(raw: &str) -> Result<RssSource, String> {
        let value: Value =
            serde_json::from_str(raw).map_err(|error| format!("source JSON: {error}"))?;
        let value = match value {
            Value::Array(mut items) => items
                .drain(..)
                .next()
                .ok_or_else(|| "source JSON: the array contains no RSS source".to_string())?,
            other => other,
        };
        serde_json::from_value(value).map_err(|error| format!("source JSON: {error}"))
    }

    fn looks_like_challenge(status: u16, headers: &HashMap<String, String>, body: &[u8]) -> bool {
        let cf_header = headers.iter().any(|(name, value)| {
            name.eq_ignore_ascii_case("cf-mitigated")
                && value.to_ascii_lowercase().contains("challenge")
        });
        if cf_header {
            return true;
        }
        if status < 400 && body.len() > 60_000 {
            return false;
        }
        let lower = String::from_utf8_lossy(body).to_ascii_lowercase();
        let title_marker = lower.contains("<title>just a moment...</title>")
            || lower.contains("<title>just a moment</title>")
            || lower.contains("<title>attention required!")
            || lower.contains("checking your browser before accessing")
            || lower.contains("please wait... | cloudflare")
            || lower.contains("cf-browser-verification");
        let script_marker = lower.contains("/cdn-cgi/challenge-platform/")
            || lower.contains("cf-chl-")
            || lower.contains("__cf_chl_opt");
        let challenge_title = title_marker
            && (status >= 400
                || lower.contains("challenge-platform")
                || lower.contains("cf-chl")
                || lower.contains("cloudflare"));
        challenge_title || (script_marker && status >= 400)
    }

    fn looks_like_login_page(status: u16, body: &[u8]) -> bool {
        if !matches!(status, 401 | 403) {
            return false;
        }
        let lower = String::from_utf8_lossy(body).to_ascii_lowercase();
        (lower.contains("type=\"password\"")
            || lower.contains("type='password'")
            || lower.contains("name=\"password\"")
            || lower.contains("name='password'")
            || lower.contains("type=password"))
            && (lower.contains("<form") || lower.contains("<input"))
    }

    fn resolve_login_url(raw: &str, source_url: &str, response_url: &str) -> String {
        let raw = raw.trim();
        if raw.starts_with("http://") || raw.starts_with("https://") {
            return raw.to_string();
        }
        if raw.starts_with("//") {
            return format!("https:{raw}");
        }
        if raw.starts_with('/') {
            for base in [response_url, source_url] {
                if let Ok(parsed) = url::Url::parse(base) {
                    if let Ok(joined) = parsed.join(raw) {
                        return joined.to_string();
                    }
                }
            }
        }
        if source_url.trim().starts_with("http") {
            source_url.trim().to_string()
        } else {
            response_url.to_string()
        }
    }

    fn browser_http_response(response: BrowserResponse) -> HttpResponse {
        let mut headers = response.headers;
        if !headers
            .keys()
            .any(|key| key.eq_ignore_ascii_case("content-type"))
        {
            headers.insert(
                "content-type".to_string(),
                "text/html; charset=utf-8".to_string(),
            );
        }
        HttpResponse {
            status: if response.status == 0 {
                200
            } else {
                response.status
            },
            final_url: response.final_url,
            headers,
            body: response.html.into_bytes(),
        }
    }

    type TaskContext = (Arc<State>, String);

    async fn wait_cancel(cancel: CancelToken) {
        loop {
            if cancel.is_cancelled() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    impl TaskSource {
        fn new(state: Arc<State>) -> Arc<Self> {
            Arc::new(Self {
                state,
                meta: Mutex::new(SourceMeta {
                    source_url: String::new(),
                    login_url: None,
                    has_login_check: false,
                }),
            })
        }

        fn set_meta(
            &self,
            source_url: &str,
            login_url: Option<&str>,
            login_check_js: Option<&str>,
        ) {
            if let Ok(mut meta) = self.meta.lock() {
                *meta = SourceMeta {
                    source_url: source_url.trim().to_string(),
                    login_url: login_url
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_string),
                    has_login_check: login_check_js
                        .map(str::trim)
                        .is_some_and(|value| !value.is_empty()),
                };
            }
        }

        fn meta(&self) -> SourceMeta {
            self.meta
                .lock()
                .map(|meta| meta.clone())
                .unwrap_or(SourceMeta {
                    source_url: String::new(),
                    login_url: None,
                    has_login_check: false,
                })
        }

        fn enqueue_browser_with(
            &self,
            context: Option<TaskContext>,
            request: BrowserRequest,
            done: BrowserCompletion,
        ) {
            let Some((state, task_id)) = context else {
                done(Err(Error::Host(
                    "browser interaction is unavailable for this operation".to_string(),
                )));
                return;
            };
            let request_id = format!("request-{}", NEXT_REQUEST.fetch_add(1, Ordering::Relaxed));
            let request_value = match serde_json::to_value(&request) {
                Ok(value) => value,
                Err(error) => {
                    done(Err(Error::Host(format!(
                        "serialize browser request: {error}"
                    ))));
                    return;
                }
            };
            let payload = json!({
                "type": "browser",
                "taskId": task_id,
                "requestId": request_id,
                "request": request_value,
            });
            if let Ok(mut pending) = state.pending_host.lock() {
                pending.insert(
                    request_id.clone(),
                    PendingHost::Browser {
                        task_id: task_id.clone(),
                        done,
                    },
                );
            }
            if let Err(error) = push_task_request(&state, &task_id, payload) {
                let entry = state
                    .pending_host
                    .lock()
                    .ok()
                    .and_then(|mut pending| pending.remove(&request_id));
                if let Some(PendingHost::Browser { done, .. }) = entry {
                    done(Err(Error::Host(error)));
                }
            }
        }

        fn enqueue_browser(&self, request: BrowserRequest, done: BrowserCompletion) {
            self.enqueue_browser_with(current_task_context(), request, done);
        }

        fn enqueue_verification_with(
            &self,
            context: Option<TaskContext>,
            image_url: &str,
            done: VerificationCompletion,
        ) {
            let Some((state, task_id)) = context else {
                done(Err(Error::Host(
                    "verification is unavailable for this operation".to_string(),
                )));
                return;
            };
            let request_id = format!("request-{}", NEXT_REQUEST.fetch_add(1, Ordering::Relaxed));
            let payload = json!({
                "type": "verification_code",
                "taskId": task_id,
                "requestId": request_id,
                "imageUrl": image_url,
            });
            if let Ok(mut pending) = state.pending_host.lock() {
                pending.insert(
                    request_id.clone(),
                    PendingHost::Verification {
                        task_id: task_id.clone(),
                        done,
                    },
                );
            }
            if let Err(error) = push_task_request(&state, &task_id, payload) {
                let entry = state
                    .pending_host
                    .lock()
                    .ok()
                    .and_then(|mut pending| pending.remove(&request_id));
                if let Some(PendingHost::Verification { done, .. }) = entry {
                    done(Err(Error::Host(error)));
                }
            }
        }

        fn enqueue_verification(&self, image_url: &str, done: VerificationCompletion) {
            self.enqueue_verification_with(current_task_context(), image_url, done);
        }

        fn browser_request(
            &self,
            request: HttpRequest,
            url: String,
            method: String,
            body: Option<String>,
            reason: &str,
        ) -> BrowserRequest {
            BrowserRequest {
                url,
                html: None,
                method: Some(method),
                headers: request.headers,
                body,
                script: None,
                source_regex: None,
                title: Some(reason.to_string()),
                wait_for_user: true,
                timeout_ms: None,
                cancel: request.cancel,
            }
        }

        async fn open_browser_task(
            &self,
            request: BrowserRequest,
            context: Option<TaskContext>,
        ) -> EngineResult<BrowserResponse> {
            let cancel = request.cancel.clone();
            let timeout = request
                .timeout_ms
                .filter(|ms| *ms > 0)
                .map(|ms| Duration::from_millis(ms.min(120_000)))
                .unwrap_or(Duration::from_secs(120));
            let (tx, rx) = tokio::sync::oneshot::channel::<EngineResult<BrowserResponse>>();
            self.enqueue_browser_with(
                context,
                request,
                Box::new(move |result| {
                    let _ = tx.send(result);
                }),
            );
            let started = Instant::now();
            let mut rx = rx;
            let result = loop {
                if let Some(cancel) = &cancel {
                    if let Err(error) = cancel.check() {
                        break Err(error);
                    }
                }
                if started.elapsed() >= timeout {
                    break Err(Error::Timeout {
                        operation: "browser handshake".to_string(),
                        after_ms: timeout.as_millis().min(u128::from(u64::MAX)) as u64,
                    });
                }
                tokio::select! {
                    result = &mut rx => {
                        break match result {
                            Ok(result) => result,
                            Err(_) => Err(Error::Host("browser request callback dropped".to_string())),
                        };
                    }
                    _ = tokio::time::sleep(Duration::from_millis(10)) => {}
                }
            };
            match result {
                Ok(response) => {
                    let meta = self.meta();
                    for cookie in &response.cookies {
                        self.state
                            .cookies
                            .set(&meta.source_url, &response.final_url, cookie);
                    }
                    Ok(response)
                }
                Err(error) => Err(error),
            }
        }

        async fn send_once_async(
            &self,
            request: &HttpRequest,
            allow_login_retry: bool,
            context: Option<TaskContext>,
        ) -> EngineResult<HttpResponse> {
            if let Some(cancel) = &request.cancel {
                cancel.check()?;
            }
            let meta = self.meta();
            let method =
                reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|error| {
                    Error::Http(format!("invalid method `{}`: {error}", request.method))
                })?;
            let client = if request.follow_redirects {
                &self.state.clients.follow
            } else {
                &self.state.clients.no_follow
            };
            let mut builder = client.request(method, &request.url);
            if let Some(timeout) = request.timeout {
                builder = builder.timeout(timeout);
            }
            for (name, value) in &request.headers {
                if let (Ok(name), Ok(value)) = (
                    HeaderName::from_bytes(name.as_bytes()),
                    HeaderValue::from_str(value),
                ) {
                    builder = builder.header(name, value);
                }
            }
            if let Some(body) = &request.body {
                builder = builder.body(body.clone());
            }
            let send_result = if let Some(cancel) = request.cancel.clone() {
                tokio::select! {
                    result = builder.send() => Some(result),
                    _ = wait_cancel(cancel) => None,
                }
            } else {
                Some(builder.send().await)
            };
            let Some(send_result) = send_result else {
                return Err(Error::Cancelled);
            };
            let mut response = send_result.map_err(|error| {
                if let Some(cancel) = &request.cancel {
                    if cancel.is_cancelled() {
                        return Error::Cancelled;
                    }
                }
                Error::Http(format!(
                    "{} {} failed: {error}",
                    request.method, request.url
                ))
            })?;
            if let Some(cancel) = &request.cancel {
                cancel.check()?;
            }
            let status = response.status().as_u16();
            let final_url = response.url().to_string();
            let mut headers: HashMap<String, String> = HashMap::new();
            for (name, value) in response.headers() {
                let value = value.to_str().unwrap_or("").to_string();
                if name.as_str().eq_ignore_ascii_case("set-cookie") {
                    let entry = headers.entry("set-cookie".to_string()).or_default();
                    if !entry.is_empty() {
                        entry.push('\n');
                    }
                    entry.push_str(&value);
                } else {
                    headers.insert(name.as_str().to_string(), value);
                }
            }
            if let (Some(limit), Some(length)) =
                (request.max_response_bytes, response.content_length())
            {
                if length > limit as u64 {
                    return Err(Error::Http(format!(
                        "read body from {}: response body exceeds limit of {limit} bytes",
                        request.url
                    )));
                }
            }
            let mut body: Vec<u8> = Vec::new();
            loop {
                if let Some(cancel) = &request.cancel {
                    cancel.check()?;
                }
                let chunk_result = if let Some(cancel) = request.cancel.clone() {
                    tokio::select! {
                        result = response.chunk() => Some(result),
                        _ = wait_cancel(cancel) => None,
                    }
                } else {
                    Some(response.chunk().await)
                };
                let Some(chunk_result) = chunk_result else {
                    return Err(Error::Cancelled);
                };
                let chunk = chunk_result.map_err(|error| {
                    Error::Http(format!("read body from {}: {error}", request.url))
                })?;
                let Some(chunk) = chunk else {
                    break;
                };
                if let Some(limit) = request.max_response_bytes {
                    if body.len().saturating_add(chunk.len()) > limit {
                        return Err(Error::Http(format!(
                            "read body from {}: response body exceeds limit of {limit} bytes",
                            request.url
                        )));
                    }
                }
                body.extend_from_slice(&chunk);
            }
            if let Some(cancel) = &request.cancel {
                cancel.check()?;
            }
            if !meta.has_login_check {
                if looks_like_challenge(status, &headers, &body) {
                    let body_text = std::str::from_utf8(&body).ok().map(str::to_string);
                    let browser = self.browser_request(
                        request.clone(),
                        request.url.clone(),
                        request.method.clone(),
                        body_text,
                        "challenge",
                    );
                    let response = self.open_browser_task(browser, context.clone()).await?;
                    return Ok(browser_http_response(response));
                }
                if looks_like_login_page(status, &body) || status == 401 {
                    let login_url = meta
                        .login_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty());
                    if let Some(login_url) = login_url {
                        let target = resolve_login_url(login_url, &meta.source_url, &final_url);
                        let browser = self.browser_request(
                            request.clone(),
                            target,
                            "GET".to_string(),
                            None,
                            "login",
                        );
                        let response = self.open_browser_task(browser, context.clone()).await?;
                        if !response.html.trim().is_empty() {
                            return Ok(browser_http_response(response));
                        }
                        if allow_login_retry {
                            return Box::pin(self.send_once_async(request, false, context)).await;
                        }
                        return Ok(HttpResponse {
                            status,
                            final_url,
                            headers,
                            body,
                        });
                    }
                    if status == 401 {
                        return Err(Error::Http(format!(
                            "login required: the source answered 401 for {final_url}"
                        )));
                    }
                }
            }
            Ok(HttpResponse {
                status,
                final_url,
                headers,
                body,
            })
        }
    }

    impl BrowserCapability for TaskSource {
        fn render(&self, request: BrowserRequest, done: BrowserCompletion) {
            self.enqueue_browser(request, done);
        }

        fn open(&self, mut request: BrowserRequest, done: BrowserCompletion) {
            request.wait_for_user = true;
            self.enqueue_browser(request, done);
        }

        fn verification_code(&self, image_url: &str, done: VerificationCompletion) {
            self.enqueue_verification(image_url, done);
        }
    }

    struct TaskCookies {
        source: Arc<TaskSource>,
    }

    impl CookieStore for TaskCookies {
        fn cookie_header(&self, url: &str) -> String {
            let source_url = self.source.meta().source_url;
            self.source.state.cookies.header(&source_url, url)
        }

        fn set_cookie(&self, url: &str, cookie: &str) {
            let source_url = self.source.meta().source_url;
            self.source.state.cookies.set(&source_url, url, cookie);
        }

        fn clear_cookies(&self, url: &str) {
            let source_url = self.source.meta().source_url;
            self.source.state.cookies.clear_url(&source_url, url);
        }
    }

    struct ScopedTransport {
        source: Arc<TaskSource>,
    }

    impl HttpTransport for ScopedTransport {
        fn send(&self, request: HttpRequest, done: HttpCompletion) {
            let source = self.source.clone();
            let context = current_task_context();
            runtime().spawn(async move {
                let result = source.send_once_async(&request, true, context).await;
                done(result);
            });
        }

        fn cookie_header(&self, url: &str) -> String {
            let source_url = self.source.meta().source_url;
            self.source.state.cookies.header(&source_url, url)
        }

        fn set_cookie(&self, url: &str, cookie: &str) -> bool {
            let source_url = self.source.meta().source_url;
            self.source.state.cookies.set(&source_url, url, cookie);
            true
        }

        fn clear_cookies(&self, url: &str) -> bool {
            let source_url = self.source.meta().source_url;
            self.source.state.cookies.clear_url(&source_url, url);
            true
        }
    }

    fn source_engine(state: &Arc<State>, source: &Arc<TaskSource>) -> Result<Engine, String> {
        let host = HostBridge::new()
            .with_transport(Arc::new(ScopedTransport {
                source: source.clone(),
            }))
            .with_browser(source.clone())
            .with_variable_store(state.variables.clone() as Arc<dyn VariableStore>)
            .with_cache_store(state.cache.clone())
            .with_cookie_store(Arc::new(TaskCookies {
                source: source.clone(),
            }))
            .with_event_sink(Arc::new(StateEventSink {
                log: state.events.clone(),
            }));
        let config = Config {
            timeout: Duration::from_secs(30),
            ..Config::default()
        }
        .with_host(host);
        Engine::new(config).map_err(|error| error.to_string())
    }

    fn build_compiled(
        state: &Arc<State>,
        source: &Arc<TaskSource>,
        raw: &str,
    ) -> Result<CompiledSource, String> {
        let engine = source_engine(state, source)?;
        let compiled = engine
            .compile_source(raw)
            .map_err(|error| error.to_string())?;
        let spec = compiled.source();
        source.set_meta(
            spec.book_source_url.trim(),
            spec.login_url.as_deref(),
            spec.login_check_js.as_deref(),
        );
        Ok(compiled)
    }

    fn build_rss_compiled(
        state: &Arc<State>,
        source: &Arc<TaskSource>,
        raw: &str,
    ) -> Result<CompiledRssSource, String> {
        let parsed = parse_rss_source(raw)?;
        source.set_meta(
            &parsed.source_url,
            parsed.login_url.as_deref(),
            parsed.login_check_js.as_deref(),
        );
        let engine = source_engine(state, source)?;
        engine
            .compile_rss(parsed)
            .map_err(|error| error.to_string())
    }

    fn cancel_token(state: &Arc<State>) -> Result<CancelToken, String> {
        state
            .cancel
            .lock()
            .map(|token| token.clone())
            .map_err(|_| "engine lock poisoned".to_string())
    }

    fn cached_book_session(state: &Arc<State>, raw: &str) -> Result<SourceSession, String> {
        let key = format!("book\n{raw}");
        if let Some(session) = state
            .sessions
            .lock()
            .map_err(|_| "session cache lock poisoned".to_string())?
            .get(&key)
        {
            if let CachedSession::Book(session) = session {
                return Ok(session);
            }
        }
        let source = TaskSource::new(state.clone());
        let compiled = build_compiled(state, &source, raw)?;
        let session = SourceSession::new(compiled);
        if let Ok(mut cache) = state.sessions.lock() {
            cache.put(key, CachedSession::Book(session.clone()));
        }
        Ok(session)
    }

    fn cached_rss_session(state: &Arc<State>, raw: &str) -> Result<RssSession, String> {
        let key = format!("rss\n{raw}");
        if let Some(session) = state
            .sessions
            .lock()
            .map_err(|_| "session cache lock poisoned".to_string())?
            .get(&key)
        {
            if let CachedSession::Rss(session) = session {
                return Ok(session);
            }
        }
        let source = TaskSource::new(state.clone());
        let compiled = build_rss_compiled(state, &source, raw)?;
        let session = RssSession::new(compiled);
        if let Ok(mut cache) = state.sessions.lock() {
            cache.put(key, CachedSession::Rss(session.clone()));
        }
        Ok(session)
    }

    pub fn start_task(
        source_json: String,
        action: String,
        args_json: String,
    ) -> Result<String, String> {
        let state = current_state()?;
        let args: Value =
            serde_json::from_str(&args_json).map_err(|error| format!("task args JSON: {error}"))?;
        let task_id = format!("task-{}", NEXT_TASK.fetch_add(1, Ordering::Relaxed));
        let slot = Arc::new(TaskSlot::new());
        state
            .tasks
            .lock()
            .map_err(|_| "task lock poisoned".to_string())?
            .insert(task_id.clone(), slot.clone());
        let spawned = (|| -> Result<OperationHandle, String> {
            if matches!(action.as_str(), "rssArticles" | "rssContent") {
                let session = cached_rss_session(&state, &source_json)?;
                let state_ctx = state.clone();
                let task_ctx = task_id.clone();
                session
                    .spawn(
                        move |compiled| {
                            let default_url = compiled.source().source_url.trim().to_string();
                            let _context = TaskContextGuard::enter(state_ctx, task_ctx);
                            rss_task_result(compiled, &default_url, &action, &args)
                        },
                        {
                            let slot = slot.clone();
                            move |result| finish_task(&slot, result)
                        },
                    )
                    .map_err(|error| error.to_string())
            } else {
                let session = cached_book_session(&state, &source_json)?;
                let state_ctx = state.clone();
                let task_ctx = task_id.clone();
                session
                    .spawn(
                        move |compiled| {
                            let _context = TaskContextGuard::enter(state_ctx, task_ctx);
                            task_result(compiled, &action, &args)
                        },
                        {
                            let slot = slot.clone();
                            move |result| finish_task(&slot, result)
                        },
                    )
                    .map_err(|error| error.to_string())
            }
        })();
        let handle = match spawned {
            Ok(handle) => handle,
            Err(error) => {
                if let Ok(mut tasks) = state.tasks.lock() {
                    tasks.remove(&task_id);
                }
                cancel_pending_for_task(&state, &task_id);
                slot.wake.notify_all();
                return Err(error);
            }
        };
        if let Ok(mut task) = slot.state.lock() {
            if task.result.is_none() && !task.cancelled {
                task.handle = Some(handle);
            }
        }
        Ok(task_id)
    }

    fn next_task_sync(state: &Arc<State>, task_id: &str) -> Result<String, String> {
        loop {
            let slot = {
                let tasks = state
                    .tasks
                    .lock()
                    .map_err(|_| "task lock poisoned".to_string())?;
                tasks.get(task_id).cloned()
            };
            let Some(slot) = slot else {
                return Err("task not found".to_string());
            };
            let mut guard = slot
                .state
                .lock()
                .map_err(|_| "task lock poisoned".to_string())?;
            loop {
                if guard.cancelled {
                    return Err("task not found".to_string());
                }
                if let Some(request) = guard.requests.pop_front() {
                    return serde_json::to_string(&json!({
                        "status": "request",
                        "request": request,
                    }))
                    .map_err(|error| error.to_string());
                }
                if let Some(result) = guard.result.take() {
                    let handle = guard.handle.take();
                    drop(guard);
                    if let Ok(mut tasks) = state.tasks.lock() {
                        if tasks
                            .get(task_id)
                            .is_some_and(|existing| Arc::ptr_eq(existing, &slot))
                        {
                            tasks.remove(task_id);
                        }
                    }
                    drop(handle);
                    return Ok(match result {
                        Ok(value) => json!({"status": "done", "value": value}).to_string(),
                        Err(error) => json!({"status": "error", "error": error.info()}).to_string(),
                    });
                }
                guard = slot
                    .wake
                    .wait(guard)
                    .map_err(|_| "task lock poisoned".to_string())?;
            }
        }
    }

    pub async fn next_task(task_id: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            next_task_sync(&state, &task_id)
        })
        .await
    }

    fn complete_pending(
        state: &Arc<State>,
        request_id: &str,
        response: HostResponse,
    ) -> Result<bool, String> {
        let entry = {
            let mut pending = state
                .pending_host
                .lock()
                .map_err(|_| "task lock poisoned".to_string())?;
            let matches = pending.get(request_id).is_some_and(|entry| {
                matches!(
                    (entry, &response),
                    (
                        PendingHost::Browser { .. },
                        HostResponse::Browser { .. } | HostResponse::BrowserError { .. }
                    ) | (
                        PendingHost::Verification { .. },
                        HostResponse::VerificationCode { .. }
                            | HostResponse::VerificationError { .. }
                    )
                )
            });
            if !matches {
                return Ok(false);
            }
            pending.remove(request_id)
        };
        let Some(entry) = entry else {
            return Ok(false);
        };
        match (entry, response) {
            (PendingHost::Browser { done, .. }, HostResponse::Browser { response }) => {
                done(Ok(response));
                Ok(true)
            }
            (PendingHost::Browser { done, .. }, HostResponse::BrowserError { message }) => {
                done(Err(Error::Host(message)));
                Ok(true)
            }
            (PendingHost::Verification { done, .. }, HostResponse::VerificationCode { code }) => {
                done(Ok(code));
                Ok(true)
            }
            (
                PendingHost::Verification { done, .. },
                HostResponse::VerificationError { message },
            ) => {
                done(Err(Error::Host(message)));
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    pub fn complete_task(request_id: String, response_json: String) -> Result<bool, String> {
        let state = current_state()?;
        let response: HostResponse = serde_json::from_str(&response_json)
            .map_err(|error| format!("task response JSON: {error}"))?;
        complete_pending(&state, &request_id, response)
    }

    pub fn cancel_task(task_id: String) -> Result<bool, String> {
        let state = current_state()?;
        let slot = state
            .tasks
            .lock()
            .map_err(|_| "task lock poisoned".to_string())?
            .remove(&task_id);
        let Some(slot) = slot else {
            return Ok(false);
        };
        let handle = {
            let mut task = slot
                .state
                .lock()
                .map_err(|_| "task lock poisoned".to_string())?;
            task.cancelled = true;
            task.requests.clear();
            task.handle.take()
        };
        if let Some(handle) = handle {
            handle.cancel();
        }
        slot.wake.notify_all();
        cancel_pending_for_task(&state, &task_id);
        Ok(true)
    }

    enum TaskEvent {
        Request(Value),
        Done(EngineResult<String>),
        Pending,
    }

    fn poll_task_event(state: &Arc<State>, task_id: &str) -> Result<TaskEvent, String> {
        let slot = {
            let tasks = state
                .tasks
                .lock()
                .map_err(|_| "task lock poisoned".to_string())?;
            tasks.get(task_id).cloned()
        };
        let Some(slot) = slot else {
            return Err("task not found".to_string());
        };
        let mut guard = slot
            .state
            .lock()
            .map_err(|_| "task lock poisoned".to_string())?;
        if guard.cancelled {
            return Err("task not found".to_string());
        }
        if let Some(request) = guard.requests.pop_front() {
            return Ok(TaskEvent::Request(request));
        }
        if let Some(result) = guard.result.take() {
            let handle = guard.handle.take();
            drop(guard);
            if let Ok(mut tasks) = state.tasks.lock() {
                if tasks
                    .get(task_id)
                    .is_some_and(|existing| Arc::ptr_eq(existing, &slot))
                {
                    tasks.remove(task_id);
                }
            }
            drop(handle);
            return Ok(TaskEvent::Done(result));
        }
        Ok(TaskEvent::Pending)
    }

    fn cancel_task_state(state: &Arc<State>, task_id: &str) -> Result<bool, String> {
        let slot = state
            .tasks
            .lock()
            .map_err(|_| "task lock poisoned".to_string())?
            .remove(task_id);
        let Some(slot) = slot else {
            return Ok(false);
        };
        let handle = {
            let mut task = slot
                .state
                .lock()
                .map_err(|_| "task lock poisoned".to_string())?;
            task.cancelled = true;
            task.requests.clear();
            task.handle.take()
        };
        if let Some(handle) = handle {
            handle.cancel();
        }
        slot.wake.notify_all();
        cancel_pending_for_task(state, task_id);
        Ok(true)
    }

    async fn execute_impl(
        source_json: String,
        action: String,
        args_json: String,
        timeout_ms: u64,
        on_request: Callback<String, AsyncString>,
    ) -> Result<String, String> {
        let state = current_state()?;
        let task_id = start_task(source_json, action, args_json)?;
        let timeout = (timeout_ms > 0).then(|| Duration::from_millis(timeout_ms));
        let mut deadline = timeout.map(|timeout| Instant::now() + timeout);
        loop {
            match poll_task_event(&state, &task_id) {
                Ok(TaskEvent::Request(request)) => {
                    let request_id = request
                        .get("requestId")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let payload =
                        serde_json::to_string(&request).map_err(|error| error.to_string())?;
                    let reply = match on_request.call_async(payload).await {
                        Ok(AsyncString(reply)) => reply,
                        Err(error) => {
                            let _ = cancel_task_state(&state, &task_id);
                            return Err(error);
                        }
                    };
                    let value: Value = match serde_json::from_str(&reply) {
                        Ok(value) => value,
                        Err(error) => {
                            let _ = cancel_task_state(&state, &task_id);
                            return Err(format!("host response JSON: {error}"));
                        }
                    };
                    let response: HostResponse = match serde_json::from_value(value) {
                        Ok(response) => response,
                        Err(error) => {
                            let _ = cancel_task_state(&state, &task_id);
                            return Err(format!("host response payload: {error}"));
                        }
                    };
                    if let Err(error) = complete_pending(&state, &request_id, response) {
                        let _ = cancel_task_state(&state, &task_id);
                        return Err(error);
                    }
                    deadline = timeout.map(|timeout| Instant::now() + timeout);
                }
                Ok(TaskEvent::Done(result)) => return result.map_err(|error| error.to_string()),
                Ok(TaskEvent::Pending) => {
                    if let Some(deadline) = deadline {
                        let now = Instant::now();
                        if now >= deadline {
                            let _ = cancel_task_state(&state, &task_id);
                            return Err("operation timed out".to_string());
                        }
                        timer((deadline - now).min(Duration::from_millis(10))).await;
                    } else {
                        timer(Duration::from_millis(10)).await;
                    }
                }
                Err(error) => return Err(error),
            }
        }
    }

    pub async fn execute(
        source_json: String,
        action: String,
        args_json: String,
        timeout_ms: u64,
        on_request: Callback<String, AsyncString>,
    ) -> Result<String, String> {
        execute_impl(source_json, action, args_json, timeout_ms, on_request).await
    }

    pub async fn download_interactive(
        source_json: String,
        url: String,
        dest_path: String,
        on_request: Callback<String, AsyncString>,
    ) -> Result<String, String> {
        execute_impl(
            source_json,
            "downloadFile".to_string(),
            json!({"url": url, "destPath": dest_path}).to_string(),
            0,
            on_request,
        )
        .await
    }

    fn native_source_kind(text: &str) -> &'static str {
        let trimmed = text.trim_start_matches('\u{feff}').trim_start();
        if trimmed.starts_with('{') || trimmed.starts_with('[') {
            return "legacy";
        }
        if trimmed.starts_with("defineSource")
            || trimmed.starts_with("export default")
            || trimmed.starts_with("module.exports")
            || trimmed.starts_with("//")
            || trimmed.starts_with("/*")
            || trimmed.starts_with("const ")
            || trimmed.starts_with("var ")
            || trimmed.starts_with("let ")
            || trimmed.starts_with("function ")
            || trimmed.contains("defineSource(")
        {
            "native"
        } else {
            "legacy"
        }
    }

    pub fn describe_source(text: String) -> Result<String, String> {
        let state = current_state()?;
        let source = TaskSource::new(state.clone());
        let engine = source_engine(&state, &source)?;
        let trimmed = text.trim_start_matches('\u{feff}').trim();
        let compiled = engine
            .compile_source(trimmed)
            .map_err(|error| error.to_string())?;
        let report = compiled.report();
        let spec = compiled.source();
        Ok(json!({
            "kind": native_source_kind(trimmed),
            "name": spec.book_source_name.trim(),
            "url": spec.book_source_url.trim(),
            "group": spec.book_source_group.as_deref().unwrap_or("").trim(),
            "sourceType": spec.book_source_type.unwrap_or(0),
            "loginUrl": spec.login_url,
            "exploreUrl": spec.explore_url,
            "comment": spec.book_source_comment,
            "variableComment": spec.variable_comment,
            "variables": report.variables,
            "functions": report.functions,
            "issues": report.issues,
            "mode": report.mode,
        })
        .to_string())
    }

    pub fn events() -> Result<String, String> {
        let state = current_state()?;
        let entries: Vec<Value> = state
            .events
            .lock()
            .map(|mut log| log.entries.drain(..).collect())
            .unwrap_or_default();
        serde_json::to_string(&entries).map_err(|error| error.to_string())
    }

    fn import_sync(state: &Arc<State>, text: String) -> Result<String, String> {
        let trimmed = text.trim();
        if let Some(link) = rule_rt::parse_share_text(trimmed) {
            if rule_rt::is_remote(&link.src) {
                let client = state.clients.follow.clone();
                let url = link.src.clone();
                let (content_type, bytes) = runtime().block_on(async {
                    let response = client
                        .get(&url)
                        .timeout(Duration::from_secs(30))
                        .send()
                        .await
                        .map_err(|error| format!("import {}: {error}", link.src))?;
                    if !response.status().is_success() {
                        return Err(format!(
                            "import {}: the server answered {}",
                            link.src,
                            response.status()
                        ));
                    }
                    let content_type = response
                        .headers()
                        .get("content-type")
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string);
                    let bytes = response
                        .bytes()
                        .await
                        .map_err(|error| format!("import {}: {error}", link.src))?;
                    Ok((content_type, bytes.to_vec()))
                })?;
                let decoded = rule_rt::decode_bytes(&bytes, content_type.as_deref())
                    .map_err(|error| error.to_string())?;
                let mut imported =
                    rule_rt::split_sources(&decoded).map_err(|error| error.to_string())?;
                imported.declared_kind = link.kind;
                return serde_json::to_string(&imported).map_err(|error| error.to_string());
            }
        }
        let imported = rule_rt::import_text(trimmed).map_err(|error| error.to_string())?;
        serde_json::to_string(&imported).map_err(|error| error.to_string())
    }

    fn apply_replace_sync(
        text: String,
        rules_json: String,
        context_json: String,
        target: String,
    ) -> Result<String, String> {
        let rules: Vec<rule_rt::ReplaceRule> = serde_json::from_str(&rules_json)
            .map_err(|error| format!("replace rules JSON: {error}"))?;
        let context: rule_rt::ReplaceContext = serde_json::from_str(&context_json)
            .map_err(|error| format!("replace context JSON: {error}"))?;
        let target = match target.as_str() {
            "title" => rule_rt::ReplaceTarget::Title,
            _ => rule_rt::ReplaceTarget::Content,
        };
        let outcome = rule_rt::apply_replace_rules(&text, &rules, &context, target);
        Ok(outcome.text)
    }

    fn explore_result(
        source: &CompiledSource,
        url: &str,
        key: &str,
        page: i32,
    ) -> EngineResult<String> {
        let encoded_key = if key.is_empty() {
            String::new()
        } else {
            url::form_urlencoded::byte_serialize(key.as_bytes()).collect::<String>()
        };
        let url = if encoded_key.is_empty() {
            url.to_string()
        } else {
            url.replace("{{key}}", &encoded_key)
                .replace("{{searchKey}}", &encoded_key)
        };
        let entry = rule_rt::ExploreEntry {
            title: key.to_string(),
            url: Some(url),
            ..Default::default()
        };
        Ok(serde_json::to_string(
            &source.explore(&entry, page.max(1))?,
        )?)
    }

    fn info_result(source: &CompiledSource, book_url: &str) -> EngineResult<String> {
        let book = source.info(book_url)?;
        let mut value = serde_json::to_value(book)?;
        if let Some(obj) = value.as_object_mut() {
            let spec = source.source();
            obj.insert(
                "sourceType".to_string(),
                json!(spec.book_source_type.unwrap_or(0)),
            );
            obj.insert("origin".to_string(), json!(spec.book_source_url.trim()));
            if !spec.book_source_name.trim().is_empty() {
                obj.insert(
                    "originName".to_string(),
                    json!(spec.book_source_name.trim()),
                );
            }
        }
        Ok(value.to_string())
    }

    fn toc_result(source: &CompiledSource, args: &Value) -> EngineResult<String> {
        let book: rule_rt::Book = serde_json::from_value(args["book"].clone())?;
        let chapters = source.toc(&book)?;
        let mut value = serde_json::to_value(chapters)?;
        if let Some(items) = value.as_array_mut() {
            for (index, item) in items.iter_mut().enumerate() {
                if let Some(obj) = item.as_object_mut() {
                    obj.insert("index".to_string(), json!(index as i32));
                }
            }
        }
        Ok(value.to_string())
    }

    fn content_result(source: &CompiledSource, args: &Value) -> EngineResult<String> {
        let book: rule_rt::Book = serde_json::from_value(args["book"].clone())?;
        let chapter: rule_rt::Chapter = serde_json::from_value(args["chapter"].clone())?;
        let outcome = source.content_outcome(&book, &chapter)?;
        let mut text = outcome.text;
        if text.trim().is_empty() && !outcome.media.is_empty() && source.source().source_type() != 0
        {
            text = outcome
                .media
                .into_iter()
                .map(|item| item.url)
                .collect::<Vec<_>>()
                .join("\n");
        }
        Ok(text)
    }

    fn task_result(source: &CompiledSource, action: &str, args: &Value) -> EngineResult<String> {
        match action {
            "search" => {
                let key = args["key"].as_str().unwrap_or_default();
                let page = args["page"].as_i64().unwrap_or(1) as i32;
                Ok(serde_json::to_string(&source.search(key, page.max(1))?)?)
            }
            "explore" | "explorePage" => {
                let url = args["url"].as_str().unwrap_or_default();
                let key = args["key"].as_str().unwrap_or_default();
                let page = args["page"].as_i64().unwrap_or(1) as i32;
                explore_result(source, url, key, page)
            }
            "info" => info_result(source, args["bookUrl"].as_str().unwrap_or_default()),
            "toc" => toc_result(source, args),
            "content" => content_result(source, args),
            "mediaContent" => {
                let book: rule_rt::Book = serde_json::from_value(args["book"].clone())?;
                let chapter: rule_rt::Chapter = serde_json::from_value(args["chapter"].clone())?;
                Ok(serde_json::to_string(
                    &source.content_outcome(&book, &chapter)?,
                )?)
            }
            "downloadFile" => {
                let url = args["url"].as_str().unwrap_or_default();
                let dest_path = args["destPath"].as_str().unwrap_or_default();
                download_from_compiled(source, url, dest_path)
            }
            other => Err(Error::Host(format!("unknown source action `{other}`"))),
        }
    }

    fn rss_task_result(
        source: &CompiledRssSource,
        default_source_url: &str,
        action: &str,
        args: &Value,
    ) -> EngineResult<String> {
        match action {
            "rssArticles" => {
                let sort_url = args["sortUrl"].as_str().unwrap_or_default();
                let trimmed = sort_url.trim().to_string();
                let target = if trimmed.is_empty() {
                    default_source_url.trim().to_string()
                } else {
                    trimmed.clone()
                };
                let feed = source.articles(&trimmed, &target, 1, None)?;
                let mut value = serde_json::to_value(feed)?;
                if let Some(obj) = value.as_object_mut() {
                    if obj.get("nextUrl").is_none_or(Value::is_null) {
                        obj.insert("nextUrl".to_string(), json!(""));
                    }
                }
                Ok(value.to_string())
            }
            "rssContent" => {
                let article: RssArticle = serde_json::from_value(args["article"].clone())?;
                source.content(&article)
            }
            other => Err(Error::Host(format!("unknown RSS action `{other}`"))),
        }
    }

    fn cookie_header_sync(
        state: &Arc<State>,
        source_url: &str,
        url: String,
    ) -> Result<String, String> {
        url::Url::parse(&url).map_err(|error| format!("parse the cookie url {url}: {error}"))?;
        Ok(state.cookies.header(source_url.trim(), &url))
    }

    fn set_cookie_sync(
        state: &Arc<State>,
        source_url: &str,
        url: String,
        cookie: String,
    ) -> Result<String, String> {
        url::Url::parse(&url).map_err(|error| format!("parse the cookie url {url}: {error}"))?;
        state.cookies.set(source_url.trim(), &url, &cookie);
        Ok(String::new())
    }

    fn clear_cookies_sync(state: &Arc<State>, source_url: &str) -> Result<String, String> {
        state.cookies.clear_source(source_url.trim());
        Ok(String::new())
    }

    fn source_variable_sync(
        state: &Arc<State>,
        source_url: &str,
        value: Option<String>,
    ) -> Result<String, String> {
        let namespace = format!("source:{}", source_url.trim());
        match value {
            Some(value) => {
                state.variables.set(&namespace, "__source_variable", &value);
                Ok(String::new())
            }
            None => Ok(state
                .variables
                .get(&namespace, "__source_variable")
                .unwrap_or_default()),
        }
    }

    fn detect_charset(bytes: &[u8], content_type: Option<&str>) -> String {
        if let Some(label) = content_type.and_then(|value| {
            value.split(';').find_map(|part| {
                let (key, value) = part.split_once('=')?;
                key.trim()
                    .eq_ignore_ascii_case("charset")
                    .then(|| value.trim().trim_matches(['"', '\'']))
            })
        }) {
            if let Some(encoding) = encoding_rs::Encoding::for_label(label.as_bytes()) {
                return encoding.name().to_ascii_lowercase();
            }
        }
        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            return "utf-8".to_string();
        }
        if bytes.starts_with(&[0xFF, 0xFE]) {
            return "utf-16le".to_string();
        }
        if bytes.starts_with(&[0xFE, 0xFF]) {
            return "utf-16be".to_string();
        }
        if std::str::from_utf8(bytes).is_ok() {
            return "utf-8".to_string();
        }
        "gb18030".to_string()
    }

    fn download_from_compiled(
        source: &CompiledSource,
        url: &str,
        dest_path: &str,
    ) -> EngineResult<String> {
        let dest = PathBuf::from(dest_path);
        if dest_path.trim().is_empty() {
            return Err(Error::Host("dest_path is empty".to_string()));
        }
        let fetched = source.fetch_bytes(url)?;
        if fetched.body.is_empty() {
            return Err(Error::Http(format!(
                "the source sent an empty file for {url}"
            )));
        }
        if let Some(parent) = dest
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            fs::create_dir_all(parent)?;
        }
        let mut temp = dest.as_os_str().to_os_string();
        temp.push(".part");
        let temp = PathBuf::from(temp);
        fs::write(&temp, &fetched.body)?;
        if let Err(error) = fs::rename(&temp, &dest) {
            let _ = fs::remove_file(&temp);
            return Err(Error::Io(error));
        }
        let content_type = fetched
            .headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case("content-type"))
            .map(|(_, value)| value.clone());
        let charset = detect_charset(&fetched.body, content_type.as_deref());
        Ok(json!({
            "path": dest_path,
            "size": fetched.body.len(),
            "contentType": content_type,
            "charset": charset,
            "url": fetched.final_url,
        })
        .to_string())
    }

    fn download_sync(
        state: &Arc<State>,
        source_json: String,
        url: String,
        dest_path: String,
    ) -> Result<String, String> {
        let session = cached_book_session(state, &source_json)?;
        let cancel = cancel_token(state)?;
        let compiled = session.compiled();
        match compiled.with_cancel(&cancel, |source| {
            download_from_compiled(source, &url, &dest_path)
        }) {
            Ok(value) => Ok(value),
            Err(error) => Err(error.to_string()),
        }
    }

    pub async fn import(text: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            import_sync(&state, text)
        })
        .await
    }

    pub fn apply_replace(
        text: String,
        rules_json: String,
        context_json: String,
        target: String,
    ) -> Result<String, String> {
        apply_replace_sync(text, rules_json, context_json, target)
    }

    pub fn cookie_header(source_url: String, url: String) -> Result<String, String> {
        let state = current_state()?;
        cookie_header_sync(&state, &source_url, url)
    }

    pub fn set_cookie(source_url: String, url: String, cookie: String) -> Result<String, String> {
        let state = current_state()?;
        set_cookie_sync(&state, &source_url, url, cookie)
    }

    pub fn source_variable(source_url: String) -> Result<String, String> {
        let state = current_state()?;
        source_variable_sync(&state, &source_url, None)
    }

    pub fn set_source_variable(source_url: String, value: String) -> Result<String, String> {
        let state = current_state()?;
        source_variable_sync(&state, &source_url, Some(value))
    }

    pub async fn download(
        source_json: String,
        url: String,
        dest_path: String,
    ) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            download_sync(&state, source_json, url, dest_path)
        })
        .await
    }

    pub fn clear_cookies(source_url: String) -> Result<String, String> {
        let state = current_state()?;
        clear_cookies_sync(&state, &source_url)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::time::Instant;

        fn test_state() -> Arc<State> {
            Arc::new(State {
                variables: Arc::new(PersistentVariables::new(None)),
                cookies: Arc::new(CookieBank::new(None)),
                cache: Arc::new(PersistentCache::new(None, 16)),
                cancel: Mutex::new(CancelToken::new()),
                tasks: Mutex::new(HashMap::new()),
                pending_host: Mutex::new(HashMap::new()),
                clients: Arc::new(build_clients().unwrap()),
                sessions: Mutex::new(SessionCache::new(4)),
                events: Arc::new(Mutex::new(EventLog::new(32))),
            })
        }

        fn serve_once(
            body: impl Into<String>,
            extra_headers: &'static str,
        ) -> (u16, std::thread::JoinHandle<()>) {
            let body = body.into();
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n{}\r\n{}",
                    body.len(),
                    extra_headers,
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            });
            (addr.port(), server)
        }

        #[test]
        fn next_task_waits_independently_per_task() {
            let state = test_state();
            let slow_slot = Arc::new(TaskSlot::new());
            let fast_slot = Arc::new(TaskSlot::new());
            state
                .tasks
                .lock()
                .unwrap()
                .insert("slow".to_string(), slow_slot.clone());
            state
                .tasks
                .lock()
                .unwrap()
                .insert("fast".to_string(), fast_slot.clone());
            let slow_thread = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(250));
                finish_task(&slow_slot, Ok("slow".to_string()));
            });
            std::thread::sleep(Duration::from_millis(30));
            finish_task(&fast_slot, Ok("fast".to_string()));
            let started = Instant::now();
            let result = next_task_sync(&state, "fast").unwrap();
            assert!(result.contains("fast"));
            assert!(started.elapsed() < Duration::from_millis(180));
            slow_thread.join().unwrap();
            assert!(next_task_sync(&state, "slow").unwrap().contains("slow"));
        }

        #[test]
        fn async_task_serves_http_requests() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let body = r#"<html><body><div class="book"><a class="name" href="/book/1">Async Book</a></div></body></html>"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(response.as_bytes()).unwrap();
            });
            let state = ensure_state("").unwrap();
            let source = json!({
                "bookSourceName": "async-test",
                "bookSourceUrl": format!("http://{addr}"),
                "searchUrl": "/search?q={{key}}&page={{page}}",
                "ruleSearch": {
                    "bookList": "div.book",
                    "name": "a.name@text",
                    "bookUrl": "a.name@href"
                }
            })
            .to_string();
            let task_id = start_task(
                source,
                "search".to_string(),
                json!({"key": "x", "page": 1}).to_string(),
            )
            .unwrap();
            let reply = next_task_sync(&state, &task_id).unwrap();
            server.join().unwrap();
            let reply: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(reply["status"], "done");
            let books: Value = serde_json::from_str(reply["value"].as_str().unwrap()).unwrap();
            assert_eq!(books[0]["name"], "Async Book");
            assert_eq!(books[0]["bookUrl"], format!("http://{addr}/book/1"));
        }

        #[test]
        fn cache_reuses_compiled_sessions() {
            let state = test_state();
            let raw = json!({
                "bookSourceName": "cache-test",
                "bookSourceUrl": "https://cache.test",
                "searchUrl": "/search?q={{key}}",
                "ruleSearch": {
                    "bookList": "div.book",
                    "name": "a.name@text",
                    "bookUrl": "a.name@href"
                }
            })
            .to_string();
            let first = cached_book_session(&state, &raw).unwrap();
            let second = cached_book_session(&state, &raw).unwrap();
            assert!(std::ptr::eq(first.compiled(), second.compiled()));
        }

        #[test]
        fn async_transport_enforces_response_limit() {
            let (port, server) = serve_once(&"x".repeat(128), "");
            let source = TaskSource::new(test_state());
            let request = HttpRequest {
                method: "GET".to_string(),
                url: format!("http://127.0.0.1:{port}/big"),
                headers: HashMap::new(),
                body: None,
                timeout: Some(Duration::from_secs(5)),
                follow_redirects: true,
                cancel: None,
                max_response_bytes: Some(16),
            };
            let result = runtime().block_on(source.send_once_async(&request, true, None));
            server.join().unwrap();
            let error = result.unwrap_err().to_string();
            assert!(error.contains("exceeds limit"), "{error}");
        }

        #[test]
        fn async_transport_cancels_inflight_request() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                std::thread::sleep(Duration::from_millis(250));
                let body = "ok";
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes());
            });
            let cancel = CancelToken::new();
            let request = HttpRequest {
                method: "GET".to_string(),
                url: format!("http://{addr}/slow"),
                headers: HashMap::new(),
                body: None,
                timeout: Some(Duration::from_secs(5)),
                follow_redirects: true,
                cancel: Some(cancel.clone()),
                max_response_bytes: None,
            };
            let source = TaskSource::new(test_state());
            let started = Instant::now();
            let handle =
                runtime().spawn(async move { source.send_once_async(&request, true, None).await });
            std::thread::sleep(Duration::from_millis(30));
            cancel.cancel();
            let result = runtime().block_on(handle).unwrap();
            assert!(matches!(result, Err(Error::Cancelled)));
            assert!(started.elapsed() < Duration::from_millis(200));
            server.join().unwrap();
        }

        #[test]
        fn challenge_requests_browser_and_resumes() {
            let body = r#"<html><body>challenge</body></html>"#;
            let (port, server) = serve_once(body, "cf-mitigated: challenge\r\n");
            let state = ensure_state("").unwrap();
            let source = json!({
                "bookSourceName": "challenge-test",
                "bookSourceUrl": format!("http://127.0.0.1:{port}"),
                "searchUrl": "/search?q={{key}}",
                "ruleSearch": {
                    "bookList": "div.book",
                    "name": "a.name@text",
                    "bookUrl": "a.name@href"
                }
            })
            .to_string();
            let task_id = start_task(
                source,
                "search".to_string(),
                json!({"key": "x", "page": 1}).to_string(),
            )
            .unwrap();
            let reply: Value =
                serde_json::from_str(&next_task_sync(&state, &task_id).unwrap()).unwrap();
            server.join().unwrap();
            assert_eq!(reply["status"], "request");
            assert_eq!(reply["request"]["type"], "browser");
            let request_id = reply["request"]["requestId"].as_str().unwrap().to_string();
            let browser_reply = json!({
                "type": "browser",
                "response": {
                    "finalUrl": format!("http://127.0.0.1:{port}/search?q=x"),
                    "html": r#"<html><body><div class="book"><a class="name" href="/book/2">Browser Book</a></div></body></html>"#,
                    "status": 200,
                    "headers": {},
                    "cookies": []
                }
            });
            assert!(complete_task(request_id, browser_reply.to_string()).unwrap());
            let done: Value =
                serde_json::from_str(&next_task_sync(&state, &task_id).unwrap()).unwrap();
            assert_eq!(done["status"], "done");
            let books: Value = serde_json::from_str(done["value"].as_str().unwrap()).unwrap();
            assert_eq!(books[0]["name"], "Browser Book");
            assert_eq!(
                books[0]["bookUrl"],
                format!("http://127.0.0.1:{port}/book/2")
            );
        }

        #[test]
        fn verification_code_roundtrip() {
            let body = r#"<html><body><div class="book"><a class="name" href="/book/1">x</a></div></body></html>"#;
            let (port, server) = serve_once(body, "");
            let state = ensure_state("").unwrap();
            let source = json!({
                "bookSourceName": "verify-test",
                "bookSourceUrl": format!("http://127.0.0.1:{port}"),
                "searchUrl": "/search?q={{key}}",
                "ruleSearch": {
                    "bookList": "div.book",
                    "name": format!("@js:java.getVerificationCode('http://127.0.0.1:{port}/code.png')"),
                    "bookUrl": "a.name@href"
                }
            })
            .to_string();
            let task_id = start_task(
                source,
                "search".to_string(),
                json!({"key": "x", "page": 1}).to_string(),
            )
            .unwrap();
            let reply: Value =
                serde_json::from_str(&next_task_sync(&state, &task_id).unwrap()).unwrap();
            server.join().unwrap();
            assert_eq!(reply["status"], "request");
            assert_eq!(reply["request"]["type"], "verification_code");
            let request_id = reply["request"]["requestId"].as_str().unwrap().to_string();
            let verify_reply = json!({"type": "verification_code", "code": "8899"});
            assert!(complete_task(request_id, verify_reply.to_string()).unwrap());
            let done: Value =
                serde_json::from_str(&next_task_sync(&state, &task_id).unwrap()).unwrap();
            assert_eq!(done["status"], "done");
            let books: Value = serde_json::from_str(done["value"].as_str().unwrap()).unwrap();
            assert_eq!(books[0]["name"], "8899");
        }

        #[test]
        fn interactive_download_resumes_after_browser_handshake() {
            let body = r#"<html><body>challenge</body></html>"#;
            let (port, server) = serve_once(body, "cf-mitigated: challenge\r\n");
            let state = ensure_state("").unwrap();
            let source = json!({
                "bookSourceName": "download-test",
                "bookSourceUrl": format!("http://127.0.0.1:{port}"),
                "bookSourceType": 3
            })
            .to_string();
            let dest = std::env::temp_dir()
                .join(format!("quire-legado-download-{}.txt", std::process::id()));
            let dest_text = dest.to_string_lossy().to_string();
            let task_id = start_task(
                source,
                "downloadFile".to_string(),
                json!({"url": "/file.txt", "destPath": dest_text}).to_string(),
            )
            .unwrap();
            let reply: Value =
                serde_json::from_str(&next_task_sync(&state, &task_id).unwrap()).unwrap();
            server.join().unwrap();
            assert_eq!(reply["status"], "request");
            assert_eq!(reply["request"]["type"], "browser");
            let request_id = reply["request"]["requestId"].as_str().unwrap().to_string();
            let file_body = "downloaded file body";
            let browser_reply = json!({
                "type": "browser",
                "response": {
                    "finalUrl": format!("http://127.0.0.1:{port}/file.txt"),
                    "html": file_body,
                    "status": 200,
                    "headers": {"content-type": "text/plain; charset=utf-8"},
                    "cookies": []
                }
            });
            assert!(complete_task(request_id, browser_reply.to_string()).unwrap());
            let done: Value =
                serde_json::from_str(&next_task_sync(&state, &task_id).unwrap()).unwrap();
            assert_eq!(done["status"], "done");
            let result: Value = serde_json::from_str(done["value"].as_str().unwrap()).unwrap();
            assert_eq!(result["size"], file_body.len());
            assert_eq!(std::fs::read_to_string(&dest).unwrap(), file_body);
            let _ = std::fs::remove_file(&dest);
        }

        #[test]
        fn event_sink_records_http_and_progress() {
            let body = r#"<html><body><div class="book"><a class="name" href="/book/1">Event Book</a></div></body></html>"#;
            let (port, server) = serve_once(body, "");
            let state = test_state();
            let source = TaskSource::new(state.clone());
            let raw = json!({
                "bookSourceName": "event-test",
                "bookSourceUrl": format!("http://127.0.0.1:{port}"),
                "searchUrl": "/search?q={{key}}",
                "ruleSearch": {
                    "bookList": "div.book",
                    "name": "a.name@text",
                    "bookUrl": "a.name@href"
                }
            })
            .to_string();
            let compiled = build_compiled(&state, &source, &raw).unwrap();
            let books = compiled.search("x", 1).unwrap();
            server.join().unwrap();
            assert_eq!(books[0].name, "Event Book");
            let entries = state.events.lock().unwrap().entries.clone();
            let types: Vec<&str> = entries
                .iter()
                .filter_map(|entry| entry["type"].as_str())
                .collect();
            assert!(types.contains(&"http_started"));
            assert!(types.contains(&"http_finished"));
            assert!(types.contains(&"progress"));
        }

        #[test]
        fn describe_source_reads_native_metadata() {
            let script = r#"defineSource({
                meta: {
                    name: "Native Test",
                    url: "https://native.test",
                    type: "comic",
                    group: "测试",
                    loginUrl: "https://native.test/login",
                    explore: [{ title: "全部", url: "/all" }]
                },
                variables: [{ name: "token", label: "令牌", secret: true, defaultValue: "abc" }],
                capabilities: ["search"],
                async search(keyword) { return []; }
            })"#;
            let described: Value =
                serde_json::from_str(&describe_source(script.to_string()).unwrap()).unwrap();
            assert_eq!(described["kind"], "native");
            assert_eq!(described["name"], "Native Test");
            assert_eq!(described["url"], "https://native.test");
            assert_eq!(described["sourceType"], 2);
            assert_eq!(described["group"], "测试");
            assert_eq!(described["variables"][0]["name"], "token");
            assert_eq!(described["variables"][0]["defaultValue"], "abc");
            assert_eq!(described["functions"][0], "search");
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod imp {
    pub fn available() -> bool {
        false
    }

    pub fn open(_storage_dir: String) -> Result<(), String> {
        err()
    }

    pub fn cancel() {}

    pub async fn import(_text: String) -> Result<String, String> {
        err()
    }

    pub fn apply_replace(
        _text: String,
        _rules_json: String,
        _context_json: String,
        _target: String,
    ) -> Result<String, String> {
        err()
    }

    pub fn start_task(
        _source_json: String,
        _action: String,
        _args_json: String,
    ) -> Result<String, String> {
        err()
    }

    pub async fn next_task(_task_id: String) -> Result<String, String> {
        err()
    }

    pub fn complete_task(_request_id: String, _response_json: String) -> Result<bool, String> {
        err()
    }

    pub fn cancel_task(_task_id: String) -> Result<bool, String> {
        err()
    }

    pub fn cookie_header(_source_url: String, _url: String) -> Result<String, String> {
        err()
    }

    pub fn set_cookie(
        _source_url: String,
        _url: String,
        _cookie: String,
    ) -> Result<String, String> {
        err()
    }

    pub fn source_variable(_source_url: String) -> Result<String, String> {
        err()
    }

    pub fn set_source_variable(_source_url: String, _value: String) -> Result<String, String> {
        err()
    }

    pub async fn download(
        _source_json: String,
        _url: String,
        _dest_path: String,
    ) -> Result<String, String> {
        err()
    }

    pub fn clear_cookies(_source_url: String) -> Result<String, String> {
        err()
    }

    pub fn describe_source(_text: String) -> Result<String, String> {
        err()
    }

    pub async fn execute(
        _source_json: String,
        _action: String,
        _args_json: String,
        _timeout_ms: u64,
        _on_request: Callback<String, crate::AsyncString>,
    ) -> Result<String, String> {
        err()
    }

    pub async fn download_interactive(
        _source_json: String,
        _url: String,
        _dest_path: String,
        _on_request: Callback<String, crate::AsyncString>,
    ) -> Result<String, String> {
        err()
    }

    pub fn events() -> Result<String, String> {
        err()
    }

    fn err<T>() -> Result<T, String> {
        Err("当前平台暂不支持书源引擎".to_string())
    }
}
