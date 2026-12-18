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

    pub async fn search(source_json: String, key: String, page: i32) -> Result<String, String> {
        imp::search(source_json, key, page).await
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
        fn legado_search(
            engine: *mut LegadoEngine,
            source_json: *const c_char,
            key: *const c_char,
            page: c_int,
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

    unsafe fn take_answer(engine: *mut LegadoEngine, answer: *mut c_char) -> Result<String, String> {
        if answer.is_null() {
            let reason = unsafe { legado_last_error(engine) };
            let message = if reason.is_null() {
                "书源请求失败".to_string()
            } else {
                let text = unsafe { CStr::from_ptr(reason) }
                    .to_string_lossy()
                    .into_owned();
                unsafe { legado_free(reason) };
                if text.is_empty() {
                    "书源请求失败".to_string()
                } else {
                    text
                }
            };
            return Err(message);
        }
        let text = unsafe { CStr::from_ptr(answer) }
            .to_string_lossy()
            .into_owned();
        unsafe { legado_free(answer) };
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

    pub async fn search(_source_json: String, _key: String, _page: i32) -> Result<String, String> {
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

    fn err<T>() -> Result<T, String> {
        Err("当前平台暂不支持书源引擎".to_string())
    }
}
