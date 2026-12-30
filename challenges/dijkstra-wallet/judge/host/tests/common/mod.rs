//! Builds entries from source text and plays a stand-in for the game.
#![allow(dead_code)]

use host::compile::{self, Budget, Error, Kit, Scratch};
use host::entry::{Entry, Game, Stop, Used};
use host::run::play_all;
use std::path::{Path, PathBuf};
use wallet::{AssetId, AssetName, Output, Payee, Settings, Tx, Utxo, View};

pub fn compile(lib: &str) -> Result<Vec<u8>, Error> {
    compile_within(lib, compile::COMPILE)
}

pub fn compile_within(lib: &str, budget: Budget) -> Result<Vec<u8>, Error> {
    let judge = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let kit = Kit {
        wallet: &judge.join("wallet/src"),
        shim: &judge.join("shim/src"),
        budget,
    };
    let scratch = Scratch::new().unwrap();
    compile::compile(
        &vec![(PathBuf::from("lib.rs"), lib.into())],
        &kit,
        scratch.path(),
    )
}

pub fn build(lib: &str) -> Vec<u8> {
    compile(lib).unwrap_or_else(|e| panic!("{e:?}"))
}

/// Asks questions and takes every reply.
pub struct Quiz {
    questions: usize,
    utxos: usize,
    replies: Vec<Option<Tx>>,
}

impl Quiz {
    pub fn new(questions: usize, utxos: usize) -> Quiz {
        Quiz {
            questions,
            utxos,
            replies: vec![],
        }
    }
}

impl Game for Quiz {
    type Costs = Vec<Option<Tx>>;
    fn next(&mut self) -> Option<(View, Vec<Output>)> {
        let n = self.replies.len();
        (n < self.questions).then(|| question(n, self.utxos))
    }
    fn reply(&mut self, tx: Option<Tx>) -> Result<(), String> {
        self.replies.push(tx);
        Ok(())
    }
    fn finish(self) -> Self::Costs {
        self.replies
    }
}

/// A wallet of `utxos` UTxOs, each with 0 to 19 kinds of token.
pub fn question(n: usize, utxos: usize) -> (View, Vec<Output>) {
    let id = |i: usize| AssetId {
        policy: [i as u8; 28],
        name: AssetName::new(&vec![b'a'; i % 33]).unwrap(),
    };
    let view = View {
        step: n as u32 + 1,
        keys: 4,
        account: 1_000_000,
        utxos: (0..utxos)
            .map(|i| Utxo {
                id: (n + i) as u32,
                key: (i % 4) as u8,
                index: (i % 2) as u16,
                coin: 2_000_000 + 7919 * i as u64,
                assets: (0..i % 20).map(|k| (id(k), 1 + (i * k) as u64)).collect(),
                fresh: i % 3 == 0,
            })
            .collect(),
        pending: vec![],
    };
    let payment = vec![Output {
        payee: Payee::Base,
        coin: 3_000_000 + n as u64,
        assets: vec![(id(1), 1)],
    }];
    (view, payment)
}

pub fn play(entry: &Entry, questions: usize) -> Result<(Vec<Option<Tx>>, Used), Stop> {
    let mut all = play_all(1, 1, |_| {
        entry.play("small 7", &Settings::SCORED, Quiz::new(questions, 10))
    })?;
    Ok(all.remove(0))
}
