//! Messages survive the trip, and nothing that is sent can make the decoder panic.
use wallet::wire::*;
use wallet::*;

/// Enough randomness for tests (xorshift).
struct R(u64);
impl R {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn amount(&mut self) -> u64 {
        let shift = self.below(64);
        self.next() >> shift
    }
    fn assets(&mut self) -> Assets {
        let mut v: Assets = (0..self.below(6))
            .map(|_| {
                let policy = [self.below(3) as u8; 28];
                let name =
                    AssetName::new(&self.next().to_le_bytes().repeat(4)[..self.below(33) as usize]);
                let name = name.unwrap();
                (AssetId { policy, name }, 1 + self.amount() / 2)
            })
            .collect();
        v.sort();
        v
    }
    fn changes(&mut self) -> Vec<Change> {
        (0..self.below(4))
            .map(|_| Change {
                key: self.below(8) as u8,
                coin: self.amount(),
                assets: self.assets(),
            })
            .collect()
    }
    fn question(&mut self) -> (View, Vec<Output>) {
        let utxos = (0..self.below(9))
            .map(|i| Utxo {
                id: i as u32 * 7,
                key: self.below(8) as u8,
                index: self.below(300) as u16,
                coin: self.amount(),
                assets: self.assets(),
                fresh: self.below(2) == 1,
            })
            .collect();
        let view = View {
            step: self.below(1 << 32) as u32,
            keys: self.below(9) as u8,
            account: self.amount(),
            utxos,
            pending: self.changes(),
        };
        let payees = [Payee::Base, Payee::NoStake, Payee::Account];
        let payment = (0..self.below(4))
            .map(|_| Output {
                payee: payees[self.below(3) as usize],
                coin: self.amount(),
                assets: self.assets(),
            })
            .collect();
        (view, payment)
    }
    fn reply(&mut self) -> Option<Tx> {
        (self.below(9) > 0).then(|| Tx {
            inputs: (0..self.below(20)).map(|_| self.next() as u32).collect(),
            change: self.changes(),
            fee: self.amount(),
            withdraw: self.amount(),
            deposit: self.amount(),
        })
    }
}

#[test]
fn round_trips_and_no_message_can_be_cut_or_stretched() {
    let mut r = R(1);
    for _ in 0..300 {
        let (view, payment) = r.question();
        let mut m = encode_question(&view, &payment);
        assert_eq!(decode_question(&m), Some((view, payment)));
        assert!((0..m.len()).all(|n| decode_question(&m[..n]).is_none()));
        m.push(0);
        assert_eq!(decode_question(&m), None);

        let tx = r.reply();
        let mut m = encode_reply(&tx);
        assert_eq!(decode_reply(&m), Some(tx));
        assert!((0..m.len()).all(|n| decode_reply(&m[..n]).is_none()));
        m.push(0);
        assert_eq!(decode_reply(&m), None);
    }
    let odd = Settings {
        change_at_once: false,
        deposits_at_once: true,
        failed_payment: u64::MAX,
    };
    for s in [Settings::SCORED, odd] {
        assert_eq!(decode_settings(&encode_settings(&s)), Some(s));
    }
}

#[test]
fn garbage_is_refused_or_decoded_and_never_panics() {
    let mut r = R(2);
    let mut decoded = 0;
    for i in 0..100_000 {
        // Random bytes, or a good message with a few bytes changed.
        let mut m = match i % 2 {
            0 => (0..r.below(80)).map(|_| r.next() as u8 & 3).collect(),
            _ => encode_reply(&r.reply()),
        };
        for _ in 0..r.below(4) {
            if !m.is_empty() {
                let at = r.below(m.len() as u64) as usize;
                m[at] = r.next() as u8;
            }
        }
        decoded += u32::from(decode_reply(&m).is_some());
        let _ = (decode_question(&m), decode_settings(&m));
    }
    assert!(decoded > 1000);
    // A length that the message cannot hold asks for no memory.
    assert_eq!(decode_reply(&[1, 255, 255, 255, 255]), None);
}
