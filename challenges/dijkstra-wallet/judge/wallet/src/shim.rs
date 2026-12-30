//! What the judge calls in the WebAssembly module:
//!
//! - `buffer(len)`: where to write a message of `len` bytes;
//! - `start(len)`: the message is the settings. Called once, first;
//! - `pay(len)`: the message is a question. The answer is where the reply is:
//!   its address in the upper 32 bits, its length in the lower.
//!
//! The judge trusts none of it: a module may answer anything.

use crate::{wire, Strategy};

pub struct Shim<S> {
    message: Vec<u8>,
    reply: Vec<u8>,
    strategy: Option<S>,
}

impl<S: Strategy> Shim<S> {
    #[allow(clippy::new_without_default)]
    pub const fn new() -> Shim<S> {
        Shim {
            message: vec![],
            reply: vec![],
            strategy: None,
        }
    }

    pub fn buffer(&mut self, len: u32) -> u32 {
        self.message.clear();
        self.message.resize(len as usize, 0);
        self.message.as_ptr() as usize as u32
    }

    pub fn start(&mut self, len: u32) {
        let settings = wire::decode_settings(&self.message[..len as usize]);
        self.strategy = Some(S::new(&settings.expect("the judge's settings")));
    }

    pub fn pay(&mut self, len: u32) -> u64 {
        let question = wire::decode_question(&self.message[..len as usize]);
        let (view, payment) = question.expect("the judge's question");
        let strategy = self.strategy.as_mut().expect("start comes first");
        self.reply = wire::encode_reply(&strategy.pay(&view, &payment));
        (self.reply.as_ptr() as usize as u64) << 32 | self.reply.len() as u64
    }
}

/// Makes `$strategy` a module that the judge can run. Used by `judge/shim`.
#[macro_export]
macro_rules! entry {
    ($strategy:ty) => {
        std::thread_local! {
            static SHIM: std::cell::RefCell<$crate::shim::Shim<$strategy>> =
                const { std::cell::RefCell::new($crate::shim::Shim::new()) };
        }
        #[no_mangle]
        pub extern "C" fn buffer(len: u32) -> u32 {
            SHIM.with_borrow_mut(|s| s.buffer(len))
        }
        #[no_mangle]
        pub extern "C" fn start(len: u32) {
            SHIM.with_borrow_mut(|s| s.start(len))
        }
        #[no_mangle]
        pub extern "C" fn pay(len: u32) -> u64 {
            SHIM.with_borrow_mut(|s| s.pay(len))
        }
    };
}
