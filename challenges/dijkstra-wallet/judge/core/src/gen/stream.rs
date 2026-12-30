//! Drawn numbers, and the arithmetic on them, as `lab/gen.py` has them: what
//! Python 3.15's `random.Random` does with the numbers of `gen.Stream`, which
//! overrides `getrandbits` and `random`, and what `sum` does with floats.
//!
//! Floats are only added, multiplied, divided and compared here, which IEEE 754
//! fixes to the last bit, and `exp`, `log` and `pow` come from the crate `libm`:
//! the result is the same on every machine. Python takes those three from the
//! platform, whose last bit may differ, and with it now and then a lovelace or
//! a token.

use sha2::{Digest, Sha256};

/// Random numbers that do not give away the next ones: SHA-256 of the name and
/// a counter. Every draw starts a new block.
pub struct Stream {
    name: [u8; 32],
    count: u64,
}

impl Stream {
    pub fn new(name: &str) -> Stream {
        Stream {
            name: Sha256::digest(name).into(),
            count: 0,
        }
    }

    fn block(&mut self) -> [u8; 32] {
        let hash = Sha256::new().chain_update(self.name);
        let block = hash.chain_update(self.count.to_be_bytes()).finalize();
        self.count += 1;
        block.into()
    }

    /// `getrandbits` for 1 to 64 bits: the block's first.
    fn bits(&mut self, bits: u32) -> u64 {
        let block = self.block();
        let first = block.first_chunk().expect("8 of 32 bytes");
        u64::from_be_bytes(*first) >> (64 - bits)
    }

    /// `random`: from 0 to below 1.
    pub fn unit(&mut self) -> f64 {
        self.bits(53) as f64 / (1u64 << 53) as f64
    }

    /// `_randbelow`: from 0 to below `n`, which is above 0.
    pub fn below(&mut self, n: u64) -> u64 {
        loop {
            let x = self.bits(n.ilog2() + 1);
            if x < n {
                return x;
            }
        }
    }

    /// `randint`: both ends may come.
    pub fn between(&mut self, least: u64, most: u64) -> u64 {
        least + self.below(most - least + 1)
    }

    /// `randbytes`, up to 32: a little-endian number, so back to front.
    pub fn bytes(&mut self, n: usize) -> Vec<u8> {
        let block = self.block();
        block[..n].iter().rev().copied().collect()
    }

    /// `choice`
    pub fn choice<'a, T>(&mut self, from: &'a [T]) -> &'a T {
        &from[self.below(from.len() as u64) as usize]
    }

    /// `choices(range(len(weights)), weights)[0]`. Its running sum is a plain
    /// one, unlike [`sum`].
    pub fn weighted(&mut self, weights: impl Iterator<Item = f64>) -> usize {
        let mut total = 0.0;
        let sums = weights.map(|w| {
            total += w;
            total
        });
        let sums: Vec<f64> = sums.collect();
        let x = self.unit() * total;
        sums.partition_point(|s| *s <= x).min(sums.len() - 1)
    }

    /// `uniform`
    pub fn uniform(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.unit()
    }

    /// `lognormvariate(0, 1)`, by Kinderman and Monahan's method.
    pub fn lognormal(&mut self) -> f64 {
        // 4 exp(-1/2) / sqrt(2)
        const MAGIC: f64 = 1.715_527_769_921_413_5;
        loop {
            let u1 = self.unit();
            let u2 = 1.0 - self.unit();
            let z = MAGIC * (u1 - 0.5) / u2;
            if z * z / 4.0 <= -libm::log(u2) {
                return libm::exp(z);
            }
        }
    }

    pub fn poisson(&mut self, mean: f64) -> u64 {
        let limit = libm::exp(-mean);
        let (mut n, mut x) = (0, self.unit());
        while x > limit {
            x *= self.unit();
            n += 1;
        }
        n
    }
}

/// Python's `sum` of floats: compensated, after Neumaier.
pub fn sum(items: impl IntoIterator<Item = f64>) -> f64 {
    sum_from(0.0, items)
}

/// The same, going on from `start`.
pub fn sum_from(start: f64, items: impl IntoIterator<Item = f64>) -> f64 {
    let (mut sum, mut lost) = (start, 0.0);
    for x in items {
        let next = sum + x;
        lost += if sum.abs() >= x.abs() {
            (sum - next) + x
        } else {
            (x - next) + sum
        };
        sum = next;
    }
    sum + lost
}

/// The value at `u` (0 to 1) of a distribution given by evenly spaced
/// quantiles.
pub fn quantile(q: &[f64], u: f64) -> f64 {
    let x = u * (q.len() - 1) as f64;
    let i = (x as usize).min(q.len() - 2);
    q[i] + (q[i + 1] - q[i]) * (x - i as f64)
}

/// The chance of one more hit after `hits` in `n`, to end up at `target`.
pub fn steer(target: f64, n: u64, hits: f64) -> f64 {
    (target + (target * n as f64 - hits) / 10.0).clamp(0.0, 1.0)
}
