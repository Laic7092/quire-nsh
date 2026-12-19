//! Legado (阅读 3.0) book-source engine, as an nshm for Quire.
//!
//! Links the prebuilt legado-engine release static library. The C ABI owns the
//! rules, JavaScript, HTTP, cookies and variables; this crate forwards JSON
//! strings and runs calls off the engine thread.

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

    pub async fn eval(
        source_json: String,
        script: String,
        input: String,
        base_url: String,
    ) -> Result<String, String> {
        imp::eval(source_json, script, input, base_url).await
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

#[cfg(legado_prebuilt)]
mod imp {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_int};
    use std::sync::{Mutex, OnceLock};

    use nsh_core::prelude::blocking;

    #[repr(C)]
    struct LegadoEngine {
        _private: [u8; 0],
    }

    #[link(name = "legado_engine", kind = "static")]
    unsafe extern "C" {
        fn legado_open(config_json: *const c_char) -> *mut LegadoEngine;
        fn legado_cancel(engine: *mut LegadoEngine);
        fn legado_free(text: *mut c_char);
        fn legado_last_error(engine: *const LegadoEngine) -> *mut c_char;
        fn legado_import(engine: *mut LegadoEngine, text: *const c_char) -> *mut c_char;
        fn legado_sources(json: *const c_char) -> *mut c_char;
        fn legado_rss_sources(json: *const c_char) -> *mut c_char;
        fn legado_search(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            key: *const c_char,
            page: c_int,
        ) -> *mut c_char;
        fn legado_explore(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            url: *const c_char,
        ) -> *mut c_char;
        fn legado_explore_page(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            url: *const c_char,
            key: *const c_char,
            page: c_int,
        ) -> *mut c_char;
        fn legado_rss_articles(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            sort_url: *const c_char,
        ) -> *mut c_char;
        fn legado_rss_content(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            article_json: *const c_char,
        ) -> *mut c_char;
        fn legado_cookie_header(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            url: *const c_char,
        ) -> *mut c_char;
        fn legado_set_cookie(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            url: *const c_char,
            cookie: *const c_char,
        ) -> *mut c_char;
        fn legado_eval(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            script: *const c_char,
            input: *const c_char,
            base_url: *const c_char,
        ) -> *mut c_char;
        fn legado_info(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            book_url: *const c_char,
        ) -> *mut c_char;
        fn legado_toc(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            book_json: *const c_char,
        ) -> *mut c_char;
        fn legado_content(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            book_json: *const c_char,
            chapter_json: *const c_char,
        ) -> *mut c_char;
        fn legado_download(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            url: *const c_char,
            dest_path: *const c_char,
        ) -> *mut c_char;
        fn legado_webview_result(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            result_json: *const c_char,
        ) -> *mut c_char;
        fn legado_cookies(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
        ) -> *mut c_char;
        fn legado_clear_cookies(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
        ) -> *mut c_char;
        fn legado_last_error_code(engine: *const LegadoEngine) -> *mut c_char;
        fn legado_take_browser_requests() -> *mut c_char;
    }

    #[derive(Clone, Copy)]
    struct Handle(*mut LegadoEngine);
    unsafe impl Send for Handle {}
    unsafe impl Sync for Handle {}

    static ENGINE: OnceLock<Mutex<Option<Handle>>> = OnceLock::new();

    fn slot() -> &'static Mutex<Option<Handle>> {
        ENGINE.get_or_init(|| Mutex::new(None))
    }

    pub fn available() -> bool {
        true
    }

    pub fn open(storage_dir: String) -> Result<(), String> {
        let mut guard = slot().lock().map_err(|_| "engine lock poisoned".to_string())?;
        if guard.is_some() {
            return Ok(());
        }
        let mut config = serde_json::Map::new();
        if !storage_dir.trim().is_empty() {
            config.insert("storageDir".into(), serde_json::Value::String(storage_dir));
        }
        config.insert("userNs".into(), serde_json::Value::String("quire".into()));
        config.insert("timeoutSecs".into(), serde_json::Value::from(30));
        // Books sources talk to sites directly, like Legado on Android. Following
        // a stale desktop HTTP_PROXY env var made source requests hang forever.
        config.insert("direct".into(), serde_json::Value::Bool(true));
        let config = CString::new(serde_json::Value::Object(config).to_string())
            .map_err(|_| "bad config".to_string())?;
        let engine = unsafe { legado_open(config.as_ptr()) };
        if engine.is_null() {
            return Err("书源引擎启动失败".to_string());
        }
        *guard = Some(Handle(engine));
        Ok(())
    }

    fn handle() -> Result<Handle, String> {
        let guard = slot().lock().map_err(|_| "engine lock poisoned".to_string())?;
        if let Some(handle) = *guard {
            return Ok(handle);
        }
        drop(guard);
        open(String::new())?;
        let guard = slot().lock().map_err(|_| "engine lock poisoned".to_string())?;
        guard.ok_or_else(|| "书源引擎未启动".to_string())
    }

    pub fn cancel() {
        if let Ok(guard) = slot().lock() {
            if let Some(handle) = *guard {
                unsafe { legado_cancel(handle.0) };
            }
        }
    }

    unsafe fn take_owned(text: *mut c_char) -> String {
        if text.is_null() {
            return String::new();
        }
        let value = unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .into_owned();
        unsafe { legado_free(text) };
        value
    }

    unsafe fn take_answer(engine: *mut LegadoEngine, answer: *mut c_char) -> Result<String, String> {
        // Browser requests are thread-local: drain them while still on the
        // worker thread that ran the engine call.
        let browser_json = unsafe { take_owned(legado_take_browser_requests()) };
        let browser_requests: serde_json::Value =
            serde_json::from_str(&browser_json).unwrap_or_else(|_| serde_json::Value::Array(Vec::new()));
        let has_browser = browser_requests
            .as_array()
            .is_some_and(|items| !items.is_empty());
        if answer.is_null() {
            let code = unsafe { take_owned(legado_last_error_code(engine)) };
            let message = {
                let text = unsafe { take_owned(legado_last_error(engine)) };
                if text.is_empty() {
                    "书源请求失败".to_string()
                } else {
                    text
                }
            };
            if code == "browser_required" || code == "login" || has_browser {
                let effective = if (code.is_empty() || code == "internal") && has_browser {
                    "browser_required"
                } else {
                    code.as_str()
                };
                let envelope = serde_json::json!({
                    "code": effective,
                    "message": message,
                    "browserRequests": browser_requests,
                });
                return Err(format!("LEGADO_JSON_ERROR:{envelope}"));
            }
            return Err(message);
        }
        let text = unsafe { take_owned(answer) };
        if has_browser {
            let envelope = serde_json::json!({
                "code": "browser_required",
                "message": "这个书源需要打开网页继续",
                "browserRequests": browser_requests,
            });
            return Err(format!("LEGADO_JSON_ERROR:{envelope}"));
        }
        Ok(text)
    }

    async fn run<T: Send + 'static>(
        f: impl FnOnce() -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        blocking(f)
            .await
            .map_err(|e| format!("engine task failed: {e}"))?
    }

    fn cstring(text: &str, name: &str) -> Result<CString, String> {
        CString::new(text).map_err(|_| format!("{name} contains a NUL"))
    }

    pub async fn import(text: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let text = cstring(&text, "text")?;
            let answer = unsafe { legado_import(handle.0, text.as_ptr()) };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub fn sources(json: String) -> Result<String, String> {
        let json = cstring(&json, "json")?;
        let answer = unsafe { legado_sources(json.as_ptr()) };
        unsafe { take_answer(std::ptr::null_mut(), answer) }
    }

    pub fn rss_sources(json: String) -> Result<String, String> {
        let json = cstring(&json, "json")?;
        let answer = unsafe { legado_rss_sources(json.as_ptr()) };
        unsafe { take_answer(std::ptr::null_mut(), answer) }
    }

    pub async fn search(source_json: String, key: String, page: i32) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let key = cstring(&key, "key")?;
            let answer = unsafe { legado_search(handle.0, source.as_ptr(), key.as_ptr(), page) };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn explore(source_json: String, url: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let url = cstring(&url, "url")?;
            let answer = unsafe { legado_explore(handle.0, source.as_ptr(), url.as_ptr()) };
            unsafe { take_answer(handle.0, answer) }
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
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let url = cstring(&url, "url")?;
            let key = cstring(&key, "key")?;
            let answer = unsafe {
                legado_explore_page(handle.0, source.as_ptr(), url.as_ptr(), key.as_ptr(), page)
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn rss_articles(source_json: String, sort_url: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let sort_url = cstring(&sort_url, "sort_url")?;
            let answer = unsafe {
                legado_rss_articles(handle.0, source.as_ptr(), sort_url.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn rss_content(source_json: String, article_json: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let article = cstring(&article_json, "article")?;
            let answer = unsafe {
                legado_rss_content(handle.0, source.as_ptr(), article.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn cookie_header(source_json: String, url: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let url = cstring(&url, "url")?;
            let answer = unsafe {
                legado_cookie_header(handle.0, source.as_ptr(), url.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn set_cookie(
        source_json: String,
        url: String,
        cookie: String,
    ) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let url = cstring(&url, "url")?;
            let cookie = cstring(&cookie, "cookie")?;
            let answer = unsafe {
                legado_set_cookie(handle.0, source.as_ptr(), url.as_ptr(), cookie.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn eval(
        source_json: String,
        script: String,
        input: String,
        base_url: String,
    ) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let script = cstring(&script, "script")?;
            let input = cstring(&input, "input")?;
            let base_url = cstring(&base_url, "base_url")?;
            let answer = unsafe {
                legado_eval(handle.0, source.as_ptr(), script.as_ptr(), input.as_ptr(), base_url.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn info(source_json: String, book_url: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let url = cstring(&book_url, "book_url")?;
            let answer = unsafe { legado_info(handle.0, source.as_ptr(), url.as_ptr()) };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn toc(source_json: String, book_json: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let book = cstring(&book_json, "book")?;
            let answer = unsafe { legado_toc(handle.0, source.as_ptr(), book.as_ptr()) };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn content(
        source_json: String,
        book_json: String,
        chapter_json: String,
    ) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let book = cstring(&book_json, "book")?;
            let chapter = cstring(&chapter_json, "chapter")?;
            let answer = unsafe {
                legado_content(handle.0, source.as_ptr(), book.as_ptr(), chapter.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn download(
        source_json: String,
        url: String,
        dest_path: String,
    ) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let url = cstring(&url, "url")?;
            let dest = cstring(&dest_path, "dest_path")?;
            let answer = unsafe {
                legado_download(handle.0, source.as_ptr(), url.as_ptr(), dest.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn webview_result(
        source_json: String,
        result_json: String,
    ) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let result = cstring(&result_json, "result")?;
            let answer = unsafe {
                legado_webview_result(handle.0, source.as_ptr(), result.as_ptr())
            };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn cookies(source_json: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let answer = unsafe { legado_cookies(handle.0, source.as_ptr()) };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }

    pub async fn clear_cookies(source_json: String) -> Result<String, String> {
        run(move || {
            let handle = handle()?;
            let source = cstring(&source_json, "source")?;
            let answer = unsafe { legado_clear_cookies(handle.0, source.as_ptr()) };
            unsafe { take_answer(handle.0, answer) }
        })
        .await
    }
}

#[cfg(not(legado_prebuilt))]
mod imp {
    pub fn available() -> bool {
        false
    }

    pub fn open(_storage_dir: String) -> Result<(), String> {
        Err("当前平台暂不支持书源引擎".to_string())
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

    pub async fn eval(
        _source_json: String,
        _script: String,
        _input: String,
        _base_url: String,
    ) -> Result<String, String> {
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
