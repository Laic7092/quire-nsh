use nsh_core::prelude::*;

mod chapter;
mod host;
mod measure;
mod render;
mod view;

pub use view::ReaderView;

#[native_module("quire-reader")]
fn native(registry: &mut Registry) {
    registry.register::<ReaderView>();
}
