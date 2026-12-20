//! Quire's pure-Rust reading views.

use nsh_core::prelude::*;

mod chapter;
mod measure;
mod paged;
mod render;
mod scroll;

pub use paged::PagedView;
pub use scroll::ScrollView;

#[native_module("quire-reader")]
fn native(registry: &mut Registry) {
    registry.register::<PagedView>();
    registry.register::<ScrollView>();
}
