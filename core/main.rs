use std::cell::RefCell;

use anki::backend::{init_backend, Backend};

#[derive(Default)]
struct State {
    backend: Option<Backend>,
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn main() {}

#[no_mangle]
pub extern "C" fn core_input(len: usize) -> *mut u8 {
    STATE.with_borrow_mut(|state| {
        state.input.resize(len, 0);
        state.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn core_init() -> i32 {
    STATE.with_borrow_mut(|state| match init_backend(&state.input) {
        Ok(backend) => {
            state.backend = Some(backend);
            0
        }
        Err(error) => {
            state.output = error.into_bytes();
            1
        }
    })
}

#[no_mangle]
pub extern "C" fn core_call(service: u32, method: u32) -> i32 {
    STATE.with_borrow_mut(|state| {
        let backend = state.backend.as_ref().expect("core_init must run first");
        match backend.run_service_method(service, method, &state.input) {
            Ok(output) => {
                state.output = output;
                0
            }
            Err(error) => {
                state.output = error;
                1
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn core_output() -> *const u8 {
    STATE.with_borrow(|state| state.output.as_ptr())
}

#[no_mangle]
pub extern "C" fn core_output_len() -> usize {
    STATE.with_borrow(|state| state.output.len())
}
