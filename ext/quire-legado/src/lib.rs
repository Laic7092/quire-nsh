use nsh_core::prelude::*;

#[native_module("quire-legado")]
fn native(registry: &mut Registry) {
    registry.module::<Legado>();
}

#[module]
pub struct Legado;

#[module]
impl Legado {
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

    pub fn sources(json: String) -> Result<String, String> {
        imp::sources(json)
    }

    pub fn rss_sources(json: String) -> Result<String, String> {
        imp::rss_sources(json)
    }

    pub fn apply_replace(
        text: String,
        rules_json: String,
        context_json: String,
        target: String,
    ) -> Result<String, String> {
        imp::apply_replace(text, rules_json, context_json, target)
    }

    pub async fn search(source_json: String, key: String, page: i32) -> Result<String, String> {
        imp::search(source_json, key, page).await
    }

    pub async fn explore(source_json: String, url: String) -> Result<String, String> {
        imp::explore(source_json, url).await
    }

    pub async fn explore_page(
        source_json: String,
        url: String,
        key: String,
        page: i32,
    ) -> Result<String, String> {
        imp::explore_page(source_json, url, key, page).await
    }

    pub async fn rss_articles(source_json: String, sort_url: String) -> Result<String, String> {
        imp::rss_articles(source_json, sort_url).await
    }

    pub async fn rss_content(source_json: String, article_json: String) -> Result<String, String> {
        imp::rss_content(source_json, article_json).await
    }

    pub async fn cookie_header(source_json: String, url: String) -> Result<String, String> {
        imp::cookie_header(source_json, url).await
    }

    pub async fn set_cookie(
        source_json: String,
        url: String,
        cookie: String,
    ) -> Result<String, String> {
        imp::set_cookie(source_json, url, cookie).await
    }

    pub async fn source_variable(source_json: String) -> Result<String, String> {
        imp::source_variable(source_json).await
    }

    pub async fn set_source_variable(
        source_json: String,
        value: String,
    ) -> Result<String, String> {
        imp::set_source_variable(source_json, value).await
    }

    pub async fn info(source_json: String, book_url: String) -> Result<String, String> {
        imp::info(source_json, book_url).await
    }

    pub async fn toc(source_json: String, book_json: String) -> Result<String, String> {
        imp::toc(source_json, book_json).await
    }

    pub async fn content(
        source_json: String,
        book_json: String,
        chapter_json: String,
    ) -> Result<String, String> {
        imp::content(source_json, book_json, chapter_json).await
    }

    pub async fn media_content(
        source_json: String,
        book_json: String,
        chapter_json: String,
    ) -> Result<String, String> {
        imp::media_content(source_json, book_json, chapter_json).await
    }

    pub async fn download(
        source_json: String,
        url: String,
        dest_path: String,
    ) -> Result<String, String> {
        imp::download(source_json, url, dest_path).await
    }

    pub async fn webview_result(
        source_json: String,
        result_json: String,
    ) -> Result<String, String> {
        imp::webview_result(source_json, result_json).await
    }

    pub async fn cookies(source_json: String) -> Result<String, String> {
        imp::cookies(source_json).await
    }

    pub async fn clear_cookies(source_json: String) -> Result<String, String> {
        imp::clear_cookies(source_json).await
    }
}

mod stores;

#[cfg(not(target_arch = "wasm32"))]
mod imp {
    use std::collections::{BTreeMap, HashMap};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::Duration;

    use nsh_core::prelude::blocking;
    use reqwest::blocking::Client;
    use reqwest::header::{HeaderName, HeaderValue};
    use reqwest::redirect::Policy;
    use rule_rt::{
        BookSource, BrowserCapability, BrowserRequest, BrowserResponse, CancelToken, CompiledRssSource,
        CompiledSource, Config, Engine, Error, HostBridge, HttpRequest, HttpResponse, HttpTransport,
        MemoryCacheStore, RssArticle, RssSource, VariableStore,
    };
    use serde::Deserialize;
    use serde::Serialize;
    use serde_json::{json, Value};

    use crate::stores::{CookieBank, PersistentVariables, ScopedCookies};

    #[derive(Clone)]
    struct StagedResponse {
        final_url: String,
        html: String,
        status: u16,
        headers: HashMap<String, String>,
    }

    struct Clients {
        follow: Client,
        no_follow: Client,
    }

    struct State {
        variables: Arc<PersistentVariables>,
        cookies: Arc<CookieBank>,
        cache: Arc<MemoryCacheStore>,
        cancel: Mutex<CancelToken>,
        staged: Arc<Mutex<HashMap<String, StagedResponse>>>,
        clients: Arc<Clients>,
    }

    static STATE: OnceLock<Mutex<Option<Arc<State>>>> = OnceLock::new();

    fn state_slot() -> &'static Mutex<Option<Arc<State>>> {
        STATE.get_or_init(|| Mutex::new(None))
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
            cache: Arc::new(MemoryCacheStore::new(1024)),
            cancel: Mutex::new(CancelToken::new()),
            staged: Arc::new(Mutex::new(HashMap::new())),
            clients: Arc::new(build_clients()?),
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

    pub fn cancel() {
        if let Ok(guard) = state_slot().lock() {
            if let Some(state) = guard.as_ref() {
                if let Ok(mut slot) = state.cancel.lock() {
                    let old = std::mem::replace(&mut *slot, CancelToken::new());
                    old.cancel();
                }
            }
        }
    }

    async fn run<T: Send + 'static>(
        f: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        blocking(f)
            .await
            .map_err(|error| format!("engine task failed: {error}"))?
    }

    fn staged_key(source_url: &str, request_url: &str) -> String {
        format!("{}\n{}", source_url.trim(), request_url.trim())
    }

    fn parse_book_source(raw: &str) -> Result<BookSource, String> {
        serde_json::from_str(raw).map_err(|error| format!("source JSON: {error}"))
    }

    fn parse_rss_source(raw: &str) -> Result<RssSource, String> {
        serde_json::from_str(raw).map_err(|error| format!("source JSON: {error}"))
    }

    fn push_pending(pending: &Arc<Mutex<Vec<Value>>>, value: Value) {
        if let Ok(mut list) = pending.lock() {
            list.push(value);
        }
    }

    fn take_pending(pending: &Arc<Mutex<Vec<Value>>>) -> Vec<Value> {
        pending
            .lock()
            .map(|mut list| std::mem::take(&mut *list))
            .unwrap_or_default()
    }

    fn map_error(error: Error, pending: &Arc<Mutex<Vec<Value>>>) -> String {
        let requests = take_pending(pending);
        let text = error.to_string();
        if !requests.is_empty() {
            let payload = json!({
                "code": "browser_required",
                "message": text,
                "browserRequests": requests,
            });
            return format!("LEGADO_JSON_ERROR:{payload}");
        }
        if text.to_ascii_lowercase().contains("login required") {
            let payload = json!({
                "code": "login",
                "message": text,
                "browserRequests": [],
            });
            return format!("LEGADO_JSON_ERROR:{payload}");
        }
        text
    }

    fn browser_request_json(source_url: &str, request: &BrowserRequest, reason: &str) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("url".to_string(), json!(request.url));
        obj.insert(
            "method".to_string(),
            json!(request.method.clone().unwrap_or_else(|| "GET".to_string())),
        );
        if !request.headers.is_empty() {
            obj.insert("headers".to_string(), json!(request.headers));
        }
        if let Some(body) = &request.body {
            obj.insert("body".to_string(), json!(body));
        }
        if let Some(title) = &request.title {
            obj.insert("title".to_string(), json!(title));
        }
        if let Some(html) = &request.html {
            obj.insert("html".to_string(), json!(html));
        }
        if let Some(script) = &request.script {
            obj.insert("webJs".to_string(), json!(script));
        }
        obj.insert("awaitResult".to_string(), json!(true));
        obj.insert("reason".to_string(), json!(reason));
        if !source_url.trim().is_empty() {
            obj.insert("bookSourceUrl".to_string(), json!(source_url));
        }
        Value::Object(obj)
    }

    fn transport_request_json(source_url: &str, request: &HttpRequest, reason: &str) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("url".to_string(), json!(request.url));
        obj.insert("method".to_string(), json!(request.method));
        if !request.headers.is_empty() {
            obj.insert("headers".to_string(), json!(request.headers));
        }
        if let Some(body) = &request.body {
            if let Ok(text) = std::str::from_utf8(body) {
                obj.insert("body".to_string(), json!(text));
            }
        }
        obj.insert("awaitResult".to_string(), json!(true));
        obj.insert("reason".to_string(), json!(reason));
        if !source_url.trim().is_empty() {
            obj.insert("bookSourceUrl".to_string(), json!(source_url));
        }
        Value::Object(obj)
    }

    struct WrapperBrowser {
        source_url: String,
        pending: Arc<Mutex<Vec<Value>>>,
        staged: Arc<Mutex<HashMap<String, StagedResponse>>>,
    }

    impl BrowserCapability for WrapperBrowser {
        fn render(&self, request: BrowserRequest) -> rule_rt::Result<BrowserResponse> {
            let key = staged_key(&self.source_url, &request.url);
            let staged = self
                .staged
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&key));
            if let Some(staged) = staged {
                return Ok(BrowserResponse {
                    final_url: staged.final_url,
                    html: staged.html,
                    status: staged.status,
                    headers: staged.headers,
                    cookies: Vec::new(),
                });
            }
            let reason = if request.wait_for_user { "browser" } else { "webView" };
            push_pending(&self.pending, browser_request_json(&self.source_url, &request, reason));
            Err(Error::Http("browser_required".to_string()))
        }
    }

    fn looks_like_challenge(status: u16, headers: &HashMap<String, String>, body: &[u8]) -> bool {
        let cf_header = headers.iter().any(|(name, value)| {
            name.eq_ignore_ascii_case("cf-mitigated") && value.to_ascii_lowercase().contains("challenge")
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

    struct ScopedTransport {
        source_url: String,
        login_url: Option<String>,
        has_login_check: bool,
        pending: Arc<Mutex<Vec<Value>>>,
        staged: Arc<Mutex<HashMap<String, StagedResponse>>>,
        clients: Arc<Clients>,
    }

    impl HttpTransport for ScopedTransport {
        fn send(&self, request: HttpRequest) -> rule_rt::Result<HttpResponse> {
            if let Some(cancel) = &request.cancel {
                cancel.check()?;
            }
            let key = staged_key(&self.source_url, &request.url);
            let staged = self
                .staged
                .lock()
                .ok()
                .and_then(|mut map| map.remove(&key));
            if let Some(staged) = staged {
                return Ok(HttpResponse {
                    status: staged.status,
                    final_url: staged.final_url,
                    headers: staged.headers,
                    body: staged.html.into_bytes(),
                });
            }
            let method = reqwest::Method::from_bytes(request.method.as_bytes())
                .map_err(|error| Error::Http(format!("invalid method `{}`: {error}", request.method)))?;
            let client = if request.follow_redirects {
                &self.clients.follow
            } else {
                &self.clients.no_follow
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
            let response = builder
                .send()
                .map_err(|error| Error::Http(format!("{} {} failed: {error}", request.method, request.url)))?;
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
            let bytes = response
                .bytes()
                .map_err(|error| Error::Http(format!("read body from {}: {error}", request.url)))?;
            if let Some(cancel) = &request.cancel {
                cancel.check()?;
            }
            let body = bytes.to_vec();
            if !self.has_login_check {
                if looks_like_challenge(status, &headers, &body) {
                    push_pending(
                        &self.pending,
                        transport_request_json(&self.source_url, &request, "challenge"),
                    );
                    return Err(Error::Http("browser_required".to_string()));
                }
                if looks_like_login_page(status, &body) {
                    if let Some(login_url) = self
                        .login_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                    {
                        let target = resolve_login_url(login_url, &self.source_url, &final_url);
                        push_pending(
                            &self.pending,
                            json!({
                                "url": target,
                                "method": "GET",
                                "headers": request.headers,
                                "awaitResult": true,
                                "reason": "login",
                                "bookSourceUrl": self.source_url,
                            }),
                        );
                        return Err(Error::Http("browser_required".to_string()));
                    }
                }
                if status == 401 {
                    return Err(Error::Http(format!(
                        "login required: the source answered 401 for {final_url}"
                    )));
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

    fn build_compiled(
        state: &Arc<State>,
        raw: &str,
        pending: Arc<Mutex<Vec<Value>>>,
    ) -> Result<CompiledSource, String> {
        let source = parse_book_source(raw)?;
        let source_url = source.book_source_url.trim().to_string();
        let browser = Arc::new(WrapperBrowser {
            source_url: source_url.clone(),
            pending: pending.clone(),
            staged: state.staged.clone(),
        });
        let transport = Arc::new(ScopedTransport {
            source_url,
            login_url: source.login_url.clone(),
            has_login_check: source
                .login_check_js
                .as_deref()
                .map(str::trim)
                .is_some_and(|value| !value.is_empty()),
            pending,
            staged: state.staged.clone(),
            clients: state.clients.clone(),
        });
        let host = HostBridge::new()
            .with_transport(transport)
            .with_browser(browser)
            .with_variable_store(state.variables.clone() as Arc<dyn VariableStore>)
            .with_cache_store(state.cache.clone() as Arc<dyn rule_rt::CacheStore>)
            .with_cookie_store(Arc::new(ScopedCookies {
                source: source.book_source_url.clone(),
                bank: state.cookies.clone(),
            }));
        let config = Config {
            timeout: Duration::from_secs(30),
            ..Config::default()
        }
        .with_host(host);
        let engine = Engine::new(config).map_err(|error| error.to_string())?;
        engine.compile(source).map_err(|error| error.to_string())
    }

    fn build_rss_compiled(
        state: &Arc<State>,
        raw: &str,
        pending: Arc<Mutex<Vec<Value>>>,
    ) -> Result<CompiledRssSource, String> {
        let source = parse_rss_source(raw)?;
        let source_url = source.source_url.trim().to_string();
        let browser = Arc::new(WrapperBrowser {
            source_url: source_url.clone(),
            pending: pending.clone(),
            staged: state.staged.clone(),
        });
        let transport = Arc::new(ScopedTransport {
            source_url,
            login_url: source.login_url.clone(),
            has_login_check: source
                .login_check_js
                .as_deref()
                .map(str::trim)
                .is_some_and(|value| !value.is_empty()),
            pending,
            staged: state.staged.clone(),
            clients: state.clients.clone(),
        });
        let host = HostBridge::new()
            .with_transport(transport)
            .with_browser(browser)
            .with_variable_store(state.variables.clone() as Arc<dyn VariableStore>)
            .with_cache_store(state.cache.clone() as Arc<dyn rule_rt::CacheStore>)
            .with_cookie_store(Arc::new(ScopedCookies {
                source: source.source_url.clone(),
                bank: state.cookies.clone(),
            }));
        let config = Config {
            timeout: Duration::from_secs(30),
            ..Config::default()
        }
        .with_host(host);
        let engine = Engine::new(config).map_err(|error| error.to_string())?;
        engine.compile_rss(source).map_err(|error| error.to_string())
    }

    fn cancel_token(state: &Arc<State>) -> Result<CancelToken, String> {
        state
            .cancel
            .lock()
            .map(|token| token.clone())
            .map_err(|_| "engine lock poisoned".to_string())
    }

    fn execute_source_json<T, F>(state: &Arc<State>, raw: &str, action: F) -> Result<String, String>
    where
        T: Serialize,
        F: FnOnce(&CompiledSource) -> rule_rt::Result<T>,
    {
        let pending = Arc::new(Mutex::new(Vec::new()));
        let compiled = build_compiled(state, raw, pending.clone())?;
        let cancel = cancel_token(state)?;
        let result = compiled.with_cancel(&cancel, |source| action(source));
        match result {
            Ok(value) => serde_json::to_string(&value).map_err(|error| error.to_string()),
            Err(error) => Err(map_error(error, &pending)),
        }
    }

    fn execute_source_text<F>(state: &Arc<State>, raw: &str, action: F) -> Result<String, String>
    where
        F: FnOnce(&CompiledSource) -> rule_rt::Result<String>,
    {
        let pending = Arc::new(Mutex::new(Vec::new()));
        let compiled = build_compiled(state, raw, pending.clone())?;
        let cancel = cancel_token(state)?;
        let result = compiled.with_cancel(&cancel, |source| action(source));
        match result {
            Ok(value) => Ok(value),
            Err(error) => Err(map_error(error, &pending)),
        }
    }

    fn execute_rss_json<T, F>(state: &Arc<State>, raw: &str, action: F) -> Result<String, String>
    where
        T: Serialize,
        F: FnOnce(&CompiledRssSource) -> rule_rt::Result<T>,
    {
        let pending = Arc::new(Mutex::new(Vec::new()));
        let compiled = build_rss_compiled(state, raw, pending.clone())?;
        let cancel = cancel_token(state)?;
        let result = compiled.with_cancel(&cancel, |source| action(source));
        match result {
            Ok(value) => serde_json::to_string(&value).map_err(|error| error.to_string()),
            Err(error) => Err(map_error(error, &pending)),
        }
    }

    fn execute_rss_text<F>(state: &Arc<State>, raw: &str, action: F) -> Result<String, String>
    where
        F: FnOnce(&CompiledRssSource) -> rule_rt::Result<String>,
    {
        let pending = Arc::new(Mutex::new(Vec::new()));
        let compiled = build_rss_compiled(state, raw, pending.clone())?;
        let cancel = cancel_token(state)?;
        let result = compiled.with_cancel(&cancel, |source| action(source));
        match result {
            Ok(value) => Ok(value),
            Err(error) => Err(map_error(error, &pending)),
        }
    }

    fn import_sync(state: &Arc<State>, text: String) -> Result<String, String> {
        let trimmed = text.trim();
        if let Some(link) = rule_rt::parse_share_text(trimmed) {
            if rule_rt::is_remote(&link.src) {
                let response = state
                    .clients
                    .follow
                    .get(&link.src)
                    .timeout(Duration::from_secs(30))
                    .send()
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
                    .map_err(|error| format!("import {}: {error}", link.src))?;
                let decoded = rule_rt::decode_bytes(&bytes, content_type.as_deref())
                    .map_err(|error| error.to_string())?;
                let mut imported = rule_rt::split_sources(&decoded).map_err(|error| error.to_string())?;
                imported.declared_kind = link.kind;
                return serde_json::to_string(&imported).map_err(|error| error.to_string());
            }
        }
        let imported = rule_rt::import_text(trimmed).map_err(|error| error.to_string())?;
        serde_json::to_string(&imported).map_err(|error| error.to_string())
    }

    fn sources_sync(json_text: String) -> Result<String, String> {
        let value: Value = serde_json::from_str(&json_text).map_err(|error| format!("source JSON: {error}"))?;
        let values = match value {
            Value::Array(values) => values,
            other => vec![other],
        };
        let mut out = Vec::new();
        for value in values {
            let raw = value.to_string();
            let source = parse_book_source(&raw)?;
            let url = source.book_source_url.trim().to_string();
            if url.is_empty() {
                continue;
            }
            let has_js = source
                .js_lib
                .as_deref()
                .is_some_and(|value| !value.trim().is_empty())
                || raw.to_lowercase().contains("@js:")
                || raw.to_lowercase().contains("<js>");
            let explore_screen = source
                .explore_screen
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|screen| serde_json::from_str::<Value>(screen).unwrap_or_else(|_| json!(screen)));
            out.push(json!({
                "name": if source.book_source_name.trim().is_empty() { url.clone() } else { source.book_source_name.clone() },
                "url": url,
                "group": source.book_source_group.clone().unwrap_or_default(),
                "kind": source.book_source_type.unwrap_or(0),
                "enabled": source.enabled != Some(false),
                "comment": source.book_source_comment.clone().unwrap_or_default(),
                "searchUrl": source.search_url.clone().unwrap_or_default(),
                "exploreUrl": source.explore_url.clone().unwrap_or_default(),
                "exploreScreen": explore_screen,
                "hasJs": has_js,
            }));
        }
        if out.is_empty() {
            return Err("this JSON has no book sources".to_string());
        }
        serde_json::to_string(&out).map_err(|error| error.to_string())
    }

    fn rss_sources_sync(json_text: String) -> Result<String, String> {
        let value: Value = serde_json::from_str(&json_text).map_err(|error| format!("source JSON: {error}"))?;
        let values = match value {
            Value::Array(values) => values,
            other => vec![other],
        };
        let mut out = Vec::new();
        for value in values {
            let raw = value.to_string();
            let Ok(source) = parse_rss_source(&raw) else {
                continue;
            };
            let url = source.source_url.trim().to_string();
            if url.is_empty() {
                continue;
            }
            let lower = raw.to_lowercase();
            let has_js = lower.contains("@js:") || lower.contains("<js>");
            out.push(json!({
                "name": if source.source_name.trim().is_empty() { url.clone() } else { source.source_name.clone() },
                "url": url,
                "group": source.source_group.clone().unwrap_or_default(),
                "enabled": source.enabled != Some(false),
                "comment": source.source_comment.clone().unwrap_or_default(),
                "sortUrl": source.sort_url.clone().unwrap_or_default(),
                "singleUrl": source.single_url.unwrap_or(false),
                "hasJs": has_js,
            }));
        }
        if out.is_empty() {
            return Err("this JSON has no RSS sources".to_string());
        }
        serde_json::to_string(&out).map_err(|error| error.to_string())
    }

    fn apply_replace_sync(
        text: String,
        rules_json: String,
        context_json: String,
        target: String,
    ) -> Result<String, String> {
        let rules: Vec<rule_rt::ReplaceRule> =
            serde_json::from_str(&rules_json).map_err(|error| format!("replace rules JSON: {error}"))?;
        let context: rule_rt::ReplaceContext = serde_json::from_str(&context_json)
            .map_err(|error| format!("replace context JSON: {error}"))?;
        let target = match target.as_str() {
            "title" => rule_rt::ReplaceTarget::Title,
            _ => rule_rt::ReplaceTarget::Content,
        };
        let outcome = rule_rt::apply_replace_rules(&text, &rules, &context, target);
        Ok(outcome.text)
    }

    fn explore_sync(
        state: &Arc<State>,
        source_json: String,
        url: String,
        key: String,
        page: i32,
    ) -> Result<String, String> {
        let encoded_key = if key.is_empty() {
            String::new()
        } else {
            url::form_urlencoded::byte_serialize(key.as_bytes()).collect::<String>()
        };
        let url = if encoded_key.is_empty() {
            url
        } else {
            url.replace("{{key}}", &encoded_key)
                .replace("{{searchKey}}", &encoded_key)
        };
        execute_source_json(state, &source_json, move |source| {
            let entry = rule_rt::ExploreEntry {
                title: key,
                url: Some(url),
                ..Default::default()
            };
            source.explore(&entry, page.max(1))
        })
    }

    fn info_sync(state: &Arc<State>, source_json: String, book_url: String) -> Result<String, String> {
        execute_source_json(state, &source_json, move |source| {
            let book = source.info(&book_url)?;
            let mut value = serde_json::to_value(book)?;
            if let Some(obj) = value.as_object_mut() {
                let spec = source.source();
                obj.insert(
                    "sourceType".to_string(),
                    json!(spec.book_source_type.unwrap_or(0)),
                );
                obj.insert(
                    "origin".to_string(),
                    json!(spec.book_source_url.trim()),
                );
                if !spec.book_source_name.trim().is_empty() {
                    obj.insert(
                        "originName".to_string(),
                        json!(spec.book_source_name.trim()),
                    );
                }
            }
            Ok(value)
        })
    }

    fn toc_sync(state: &Arc<State>, source_json: String, book_json: String) -> Result<String, String> {
        execute_source_json(state, &source_json, move |source| {
            let book: rule_rt::Book = serde_json::from_str(&book_json)?;
            let chapters = source.toc(&book)?;
            let mut value = serde_json::to_value(chapters)?;
            if let Some(items) = value.as_array_mut() {
                for (index, item) in items.iter_mut().enumerate() {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("index".to_string(), json!(index as i32));
                    }
                }
            }
            Ok(value)
        })
    }

    fn content_sync(
        state: &Arc<State>,
        source_json: String,
        book_json: String,
        chapter_json: String,
    ) -> Result<String, String> {
        execute_source_text(state, &source_json, move |source| {
            let book: rule_rt::Book = serde_json::from_str(&book_json)?;
            let chapter: rule_rt::Chapter = serde_json::from_str(&chapter_json)?;
            let outcome = source.content_outcome(&book, &chapter)?;
            let mut text = outcome.text;
            if text.trim().is_empty() && !outcome.media.is_empty() && source.source().source_type() != 0 {
                text = outcome
                    .media
                    .into_iter()
                    .map(|item| item.url)
                    .collect::<Vec<_>>()
                    .join("\n");
            }
            Ok(text)
        })
    }

    fn media_content_sync(
        state: &Arc<State>,
        source_json: String,
        book_json: String,
        chapter_json: String,
    ) -> Result<String, String> {
        execute_source_json(state, &source_json, move |source| {
            let book: rule_rt::Book = serde_json::from_str(&book_json)?;
            let chapter: rule_rt::Chapter = serde_json::from_str(&chapter_json)?;
            source.content_outcome(&book, &chapter)
        })
    }

    fn rss_articles_sync(
        state: &Arc<State>,
        source_json: String,
        sort_url: String,
    ) -> Result<String, String> {
        execute_rss_json(state, &source_json, move |source| {
            let trimmed = sort_url.trim().to_string();
            let target = if trimmed.is_empty() {
                source.source().source_url.trim().to_string()
            } else {
                trimmed.clone()
            };
            let feed = source.articles(&sort_url.trim(), &target, 1, None)?;
            let mut value = serde_json::to_value(feed)?;
            if let Some(obj) = value.as_object_mut() {
                if obj.get("nextUrl").is_none_or(Value::is_null) {
                    obj.insert("nextUrl".to_string(), json!(""));
                }
            }
            Ok(value)
        })
    }

    fn rss_content_sync(
        state: &Arc<State>,
        source_json: String,
        article_json: String,
    ) -> Result<String, String> {
        execute_rss_text(state, &source_json, move |source| {
            let article: RssArticle = serde_json::from_str(&article_json)?;
            source.content(&article)
        })
    }

    fn cookie_header_sync(
        state: &Arc<State>,
        source_json: String,
        url: String,
    ) -> Result<String, String> {
        let source = parse_book_source(&source_json)?;
        url::Url::parse(&url).map_err(|error| format!("parse the cookie url {url}: {error}"))?;
        Ok(state.cookies.header(source.book_source_url.trim(), &url))
    }

    fn set_cookie_sync(
        state: &Arc<State>,
        source_json: String,
        url: String,
        cookie: String,
    ) -> Result<String, String> {
        let source = parse_book_source(&source_json)?;
        url::Url::parse(&url).map_err(|error| format!("parse the cookie url {url}: {error}"))?;
        state
            .cookies
            .set(source.book_source_url.trim(), &url, &cookie);
        Ok(String::new())
    }

    fn clear_cookies_sync(state: &Arc<State>, source_json: String) -> Result<String, String> {
        let source = parse_book_source(&source_json)?;
        state.cookies.clear_source(source.book_source_url.trim());
        Ok(String::new())
    }

    fn cookies_sync(state: &Arc<State>, source_json: String) -> Result<String, String> {
        let source = parse_book_source(&source_json)?;
        let records = state.cookies.records(source.book_source_url.trim());
        serde_json::to_string(&records).map_err(|error| error.to_string())
    }

    fn variable_namespace(source_url: &str) -> String {
        format!("source:{}", source_url.trim())
    }

    fn source_variable_sync(
        state: &Arc<State>,
        source_json: String,
        value: Option<String>,
    ) -> Result<String, String> {
        let source = parse_book_source(&source_json)?;
        let namespace = variable_namespace(&source.book_source_url);
        match value {
            Some(value) => {
                state
                    .variables
                    .set(&namespace, "__source_variable", &value);
                Ok(String::new())
            }
            None => Ok(state
                .variables
                .get(&namespace, "__source_variable")
                .unwrap_or_default()),
        }
    }

    #[derive(Deserialize, Default)]
    #[serde(default, rename_all = "camelCase")]
    struct WebviewCookieInput {
        name: String,
        value: String,
        domain: Option<String>,
    }

    #[derive(Deserialize, Default)]
    #[serde(default, rename_all = "camelCase")]
    struct WebviewResultInput {
        request_url: String,
        final_url: Option<String>,
        body: String,
        status: Option<u16>,
        headers: BTreeMap<String, String>,
        cookies: Vec<WebviewCookieInput>,
    }

    fn webview_result_sync(
        state: &Arc<State>,
        source_json: String,
        result_json: String,
    ) -> Result<String, String> {
        let source = parse_book_source(&source_json)?;
        let result: WebviewResultInput =
            serde_json::from_str(&result_json).map_err(|error| format!("webView result JSON: {error}"))?;
        let request_url = result.request_url.trim().to_string();
        if request_url.is_empty() {
            return Err("webView result has no requestUrl".to_string());
        }
        let final_url = result
            .final_url
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(&request_url)
            .to_string();
        let source_url = source.book_source_url.trim();
        for cookie in &result.cookies {
            let name = cookie.name.trim();
            if name.is_empty() {
                continue;
            }
            let domain = cookie
                .domain
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let cookie_url = domain
                .map(|value| format!("https://{}/", value.trim_start_matches('.')))
                .unwrap_or_else(|| final_url.clone());
            state
                .cookies
                .set(source_url, &cookie_url, &format!("{name}={}", cookie.value.trim()));
        }
        if !result.body.trim().is_empty() {
            let mut headers: HashMap<String, String> = result.headers.into_iter().collect();
            if !headers
                .keys()
                .any(|key| key.eq_ignore_ascii_case("content-type"))
            {
                headers.insert(
                    "content-type".to_string(),
                    "text/html; charset=utf-8".to_string(),
                );
            }
            let staged = StagedResponse {
                final_url: final_url.clone(),
                html: result.body,
                status: result.status.unwrap_or(200),
                headers,
            };
            if let Ok(mut map) = state.staged.lock() {
                map.insert(staged_key(source_url, &request_url), staged.clone());
                if final_url != request_url {
                    map.insert(staged_key(source_url, &final_url), staged);
                }
            }
        }
        Ok(String::new())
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

    fn download_sync(
        state: &Arc<State>,
        source_json: String,
        url: String,
        dest_path: String,
    ) -> Result<String, String> {
        let dest = PathBuf::from(&dest_path);
        if dest_path.trim().is_empty() {
            return Err("dest_path is empty".to_string());
        }
        execute_source_json(state, &source_json, move |source| {
            let fetched = source.fetch_bytes(&url)?;
            if fetched.body.is_empty() {
                return Err(Error::Http(format!("the source sent an empty file for {url}")));
            }
            if let Some(parent) = dest.parent().filter(|parent| !parent.as_os_str().is_empty()) {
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
            }))
        })
    }

    pub async fn import(text: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            import_sync(&state, text)
        })
        .await
    }

    pub fn sources(json: String) -> Result<String, String> {
        sources_sync(json)
    }

    pub fn rss_sources(json: String) -> Result<String, String> {
        rss_sources_sync(json)
    }

    pub fn apply_replace(
        text: String,
        rules_json: String,
        context_json: String,
        target: String,
    ) -> Result<String, String> {
        apply_replace_sync(text, rules_json, context_json, target)
    }

    pub async fn search(source_json: String, key: String, page: i32) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            execute_source_json(&state, &source_json, move |source| source.search(&key, page.max(1)))
        })
        .await
    }

    pub async fn explore(source_json: String, url: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            explore_sync(&state, source_json, url, String::new(), 1)
        })
        .await
    }

    pub async fn explore_page(
        source_json: String,
        url: String,
        key: String,
        page: i32,
    ) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            explore_sync(&state, source_json, url, key, page)
        })
        .await
    }

    pub async fn rss_articles(source_json: String, sort_url: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            rss_articles_sync(&state, source_json, sort_url)
        })
        .await
    }

    pub async fn rss_content(source_json: String, article_json: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            rss_content_sync(&state, source_json, article_json)
        })
        .await
    }

    pub async fn cookie_header(source_json: String, url: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            cookie_header_sync(&state, source_json, url)
        })
        .await
    }

    pub async fn set_cookie(
        source_json: String,
        url: String,
        cookie: String,
    ) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            set_cookie_sync(&state, source_json, url, cookie)
        })
        .await
    }

    pub async fn source_variable(source_json: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            source_variable_sync(&state, source_json, None)
        })
        .await
    }

    pub async fn set_source_variable(source_json: String, value: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            source_variable_sync(&state, source_json, Some(value))
        })
        .await
    }

    pub async fn info(source_json: String, book_url: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            info_sync(&state, source_json, book_url)
        })
        .await
    }

    pub async fn toc(source_json: String, book_json: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            toc_sync(&state, source_json, book_json)
        })
        .await
    }

    pub async fn content(
        source_json: String,
        book_json: String,
        chapter_json: String,
    ) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            content_sync(&state, source_json, book_json, chapter_json)
        })
        .await
    }

    pub async fn media_content(
        source_json: String,
        book_json: String,
        chapter_json: String,
    ) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            media_content_sync(&state, source_json, book_json, chapter_json)
        })
        .await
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

    pub async fn webview_result(source_json: String, result_json: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            webview_result_sync(&state, source_json, result_json)
        })
        .await
    }

    pub async fn cookies(source_json: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            cookies_sync(&state, source_json)
        })
        .await
    }

    pub async fn clear_cookies(source_json: String) -> Result<String, String> {
        run(move || {
            let state = current_state()?;
            clear_cookies_sync(&state, source_json)
        })
        .await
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

    pub fn sources(_json: String) -> Result<String, String> {
        err()
    }

    pub fn rss_sources(_json: String) -> Result<String, String> {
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

    pub async fn search(_source_json: String, _key: String, _page: i32) -> Result<String, String> {
        err()
    }

    pub async fn explore(_source_json: String, _url: String) -> Result<String, String> {
        err()
    }

    pub async fn explore_page(
        _source_json: String,
        _url: String,
        _key: String,
        _page: i32,
    ) -> Result<String, String> {
        err()
    }

    pub async fn rss_articles(_source_json: String, _sort_url: String) -> Result<String, String> {
        err()
    }

    pub async fn rss_content(_source_json: String, _article_json: String) -> Result<String, String> {
        err()
    }

    pub async fn cookie_header(_source_json: String, _url: String) -> Result<String, String> {
        err()
    }

    pub async fn set_cookie(
        _source_json: String,
        _url: String,
        _cookie: String,
    ) -> Result<String, String> {
        err()
    }

    pub async fn source_variable(_source_json: String) -> Result<String, String> {
        err()
    }

    pub async fn set_source_variable(_source_json: String, _value: String) -> Result<String, String> {
        err()
    }

    pub async fn info(_source_json: String, _book_url: String) -> Result<String, String> {
        err()
    }

    pub async fn toc(_source_json: String, _book_json: String) -> Result<String, String> {
        err()
    }

    pub async fn content(
        _source_json: String,
        _book_json: String,
        _chapter_json: String,
    ) -> Result<String, String> {
        err()
    }

    pub async fn media_content(
        _source_json: String,
        _book_json: String,
        _chapter_json: String,
    ) -> Result<String, String> {
        err()
    }

    pub async fn download(
        _source_json: String,
        _url: String,
        _dest_path: String,
    ) -> Result<String, String> {
        err()
    }

    pub async fn webview_result(
        _source_json: String,
        _result_json: String,
    ) -> Result<String, String> {
        err()
    }

    pub async fn cookies(_source_json: String) -> Result<String, String> {
        err()
    }

    pub async fn clear_cookies(_source_json: String) -> Result<String, String> {
        err()
    }

    fn err<T>() -> Result<T, String> {
        Err("当前平台暂不支持书源引擎".to_string())
    }
}
