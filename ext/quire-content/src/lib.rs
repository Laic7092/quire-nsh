use nsh_core::prelude::*;

#[native_module("quire-content")]
fn native(registry: &mut Registry) {
    registry.module::<QuireContent>();
}

#[module]
pub struct QuireContent;

#[module]
impl QuireContent {
    pub fn available() -> bool {
        imp::available()
    }

    pub fn take_metrics() -> String {
        crate::metrics::take_json()
    }

    pub async fn import_book(
        book_dir: String,
        source_path: String,
        name: String,
        title: Option<String>,
        author: Option<String>,
        thumb_base: String,
    ) -> Result<String, String> {
        imp::import_book(book_dir, source_path, name, title, author, thumb_base).await
    }

    pub async fn import_book_bytes(
        book_dir: String,
        data: Vec<u8>,
        name: String,
        title: Option<String>,
        author: Option<String>,
        thumb_base: String,
    ) -> Result<String, String> {
        imp::import_book_bytes(book_dir, data, name, title, author, thumb_base).await
    }

    pub fn read_chapter(book_dir: String, index: i32) -> Result<String, String> {
        imp::read_chapter(book_dir, index)
    }

    pub fn prefetch(book_dir: String, index: i32, total: i32) {
        imp::prefetch(book_dir, index, total);
    }

    pub fn search_chapter(book_dir: String, index: i32) -> String {
        imp::search_chapter(book_dir, index)
    }

    pub fn extract_search_text(html: String, format: String, title: String) -> String {
        imp::extract_search_text(html, format, title)
    }

    pub fn read_font(book_dir: String, key: String) -> Result<Vec<u8>, String> {
        imp::read_font(book_dir, key)
    }

    pub fn save_cover_thumb(base: String, mime: String, bytes: Vec<u8>) -> Result<String, String> {
        imp::save_cover_thumb(base, mime, bytes)
    }

    pub fn refresh_cover_thumb(book_dir: String, thumb_base: String) -> Result<String, String> {
        imp::refresh_cover_thumb(book_dir, thumb_base)
    }

    pub fn read_cover(book_dir: String, thumb_base: String) -> Result<String, String> {
        imp::read_cover(book_dir, thumb_base)
    }

    pub fn normalize_chapter_html(
        html: String,
        chapter_src: String,
        meta_json: String,
    ) -> Result<String, String> {
        imp::normalize_search_html(html, chapter_src, meta_json)
    }

    pub fn pack_book(meta_json: String, source: Vec<u8>) -> Vec<u8> {
        imp::pack_book_js(meta_json, source)
    }

    pub fn unpack_meta(blob: Vec<u8>) -> Result<String, String> {
        imp::unpack_meta_js(blob)
    }

    pub fn unpack_source(blob: Vec<u8>) -> Result<Vec<u8>, String> {
        imp::unpack_source_js(blob)
    }

    pub fn export_book(book_dir: String) -> Result<Vec<u8>, String> {
        imp::export_book(book_dir)
    }

    pub fn restore_book(book_dir: String, blob: Vec<u8>) -> Result<String, String> {
        imp::restore_book(book_dir, blob)
    }

    pub fn clear_book_cache(book_dir: String) {
        imp::clear_book_cache(&book_dir);
    }

    pub fn sha256_file(path: String) -> Result<String, String> {
        imp::sha256_file(path)
    }

    pub fn write_text(path: String, text: String) -> Result<(), String> {
        imp::write_text(path, text)
    }

    pub fn write_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
        imp::write_bytes(path, data)
    }

    pub fn append_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
        imp::append_bytes(path, data)
    }

    pub fn read_text_file(path: String) -> Result<String, String> {
        imp::read_text_file(path)
    }

    pub fn read_bytes_file(path: String) -> Result<Vec<u8>, String> {
        imp::read_bytes_file(path)
    }

    pub fn copy_file(src: String, dest: String) -> Result<(), String> {
        imp::copy_file(src, dest)
    }

    pub fn remove_dir(path: String) {
        imp::remove_dir(path);
    }

    pub fn remove_file(path: String) {
        imp::remove_file(path);
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[path = "native.rs"]
mod imp;

#[cfg(target_arch = "wasm32")]
mod imp {
    pub fn available() -> bool {
        false
    }
    pub async fn import_book(
        _book_dir: String,
        _source_path: String,
        _name: String,
        _title: Option<String>,
        _author: Option<String>,
        _thumb_base: String,
    ) -> Result<String, String> {
        Err("当前平台不支持导入书籍".to_string())
    }
    pub async fn import_book_bytes(
        _book_dir: String,
        _data: Vec<u8>,
        _name: String,
        _title: Option<String>,
        _author: Option<String>,
        _thumb_base: String,
    ) -> Result<String, String> {
        Err("当前平台不支持导入书籍".to_string())
    }
    pub fn read_chapter(_book_dir: String, _index: i32) -> Result<String, String> {
        Err("当前平台不支持阅读本机文件".to_string())
    }
    pub fn read_chapter_plain(_book_dir: &str, _index: u32) -> Result<(String, Option<String>), String> {
        Err("当前平台不支持阅读本机文件".to_string())
    }
    pub fn prefetch(_book_dir: String, _index: i32, _total: i32) {}
    pub fn search_chapter(_book_dir: String, _index: i32) -> String {
        "null".to_string()
    }
    pub fn extract_search_text(html: String, format: String, title: String) -> String {
        quire_layout::api::extract_search_text(&html, &format, &title)
    }
    pub fn read_font(_book_dir: String, _key: String) -> Result<Vec<u8>, String> {
        Err("当前平台不支持阅读本机文件".to_string())
    }
    pub fn save_cover_thumb(_base: String, _mime: String, _bytes: Vec<u8>) -> Result<String, String> {
        Err("当前平台不支持封面缓存".to_string())
    }
    pub fn refresh_cover_thumb(_book_dir: String, _thumb_base: String) -> Result<String, String> {
        Err("当前平台不支持封面缓存".to_string())
    }
    pub fn read_cover(_book_dir: String, _thumb_base: String) -> Result<String, String> {
        Err("当前平台不支持封面缓存".to_string())
    }
    pub fn normalize_search_html(
        html: String,
        _chapter_src: String,
        _meta_json: String,
    ) -> Result<String, String> {
        Ok(crate::epub::normalize_chapter_html(&html))
    }
    pub fn pack_book_js(meta_json: String, source: Vec<u8>) -> Vec<u8> {
        crate::pack::pack_book(&meta_json, &source)
    }
    pub fn unpack_meta_js(blob: Vec<u8>) -> Result<String, String> {
        crate::pack::unpack_book(&blob).map(|(meta, _)| meta)
    }
    pub fn unpack_source_js(blob: Vec<u8>) -> Result<Vec<u8>, String> {
        crate::pack::unpack_book(&blob).map(|(_, source)| source)
    }
    pub fn export_book(_book_dir: String) -> Result<Vec<u8>, String> {
        Err("当前平台不支持导出书籍".to_string())
    }
    pub fn restore_book(_book_dir: String, _blob: Vec<u8>) -> Result<String, String> {
        Err("当前平台不支持恢复书籍".to_string())
    }
    pub fn clear_book_cache(_book_dir: String) {}
    pub fn sha256_file(_path: String) -> Result<String, String> {
        Err("当前平台不支持文件哈希".to_string())
    }
    pub fn write_text(_path: String, _text: String) -> Result<(), String> {
        Err("当前平台不支持本地文件".to_string())
    }
    pub fn write_bytes(_path: String, _data: Vec<u8>) -> Result<(), String> {
        Err("当前平台不支持本地文件".to_string())
    }
    pub fn append_bytes(_path: String, _data: Vec<u8>) -> Result<(), String> {
        Err("当前平台不支持本地文件".to_string())
    }
    pub fn read_text_file(_path: String) -> Result<String, String> {
        Err("当前平台不支持本地文件".to_string())
    }
    pub fn read_bytes_file(_path: String) -> Result<Vec<u8>, String> {
        Err("当前平台不支持本地文件".to_string())
    }
    pub fn copy_file(_src: String, _dest: String) -> Result<(), String> {
        Err("当前平台不支持本地文件".to_string())
    }
    pub fn remove_dir(_path: String) {}
    pub fn remove_file(_path: String) {}
}

pub fn read_chapter_plain(book_dir: &str, index: u32) -> Result<(String, Option<String>), String> {
    imp::read_chapter_plain(book_dir, index)
}

pub fn prefetch(book_dir: String, index: i32, total: i32) {
    imp::prefetch(book_dir, index, total);
}

pub mod epub;
pub mod html;
pub mod meta;
pub mod metrics;
pub mod pack;
pub mod txt;
