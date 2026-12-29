// SPDX-License-Identifier: BSD-3-Clause
mod carousel;
mod chip;
mod controls;
mod decoration;
mod flex;
mod grid;
mod leaf;
mod menu;
mod scroll_frame;
mod sections;
mod sizing;
mod sliver;
mod stack;
mod table;
mod tile;
mod toolbar;
pub mod tree;
mod tree_rows;
pub mod urivf_commands;
mod viewport;
mod wire;
mod wrap;
pub type BackendError = &'static str;

pub mod packet {
    include!("../bindings/packet.rs");
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::cell::RefCell;
    thread_local! {
        static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[no_mangle]
    pub extern "C" fn taffy_version() -> u32 {
        super::packet::VERSION
    }

    #[no_mangle]
    pub extern "C" fn taffy_reserve(length: u32) -> usize {
        BUFFER.with_borrow_mut(|buf| {
            if length as usize > super::wire::MAX_PACKET {
                return 0;
            }
            buf.resize(length as usize, 0);
            buf.as_mut_ptr() as usize
        })
    }

    #[no_mangle]
    pub extern "C" fn taffy_result() -> usize {
        BUFFER.with_borrow(|buf| buf.as_ptr() as usize)
    }

    pub(crate) fn dispatch(handle: fn(&[u8]) -> Result<Vec<u8>, super::BackendError>) -> usize {
        BUFFER.with_borrow_mut(|buf| match handle(buf) {
            Ok(output) => {
                *buf = output;
                buf.len()
            }
            Err(error) => {
                *buf = error.as_bytes().to_vec();
                0
            }
        })
    }
    #[no_mangle]
    pub extern "C" fn taffy_error_length() -> usize {
        BUFFER.with_borrow(Vec::len)
    }

    #[no_mangle]
    pub extern "C" fn taffy_failed_node() -> u32 {
        super::tree::take_failed_node()
    }
}
