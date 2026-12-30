//! A minimal canonical CBOR encoder: definite lengths, shortest integers.
//! Only the four major types that a transaction needs. Each `*_len` function
//! gives the length of what its encoder writes.

/// Length of an unsigned integer. The same for the head of an array, a map or
/// a byte string of that length.
pub const fn uint_len(n: u64) -> usize {
    match n {
        0..=23 => 1,
        24..=0xff => 2,
        0x100..=0xffff => 3,
        0x1_0000..=0xffff_ffff => 5,
        _ => 9,
    }
}

/// Length of a byte string holding `len` bytes, its head included.
pub const fn bytes_len(len: usize) -> usize {
    uint_len(len as u64) + len
}

fn head(out: &mut Vec<u8>, major: u8, n: u64) {
    let m = major << 5;
    match n {
        0..=23 => out.push(m | n as u8),
        24..=0xff => out.extend([m | 24, n as u8]),
        0x100..=0xffff => {
            out.push(m | 25);
            out.extend((n as u16).to_be_bytes());
        }
        0x1_0000..=0xffff_ffff => {
            out.push(m | 26);
            out.extend((n as u32).to_be_bytes());
        }
        _ => {
            out.push(m | 27);
            out.extend(n.to_be_bytes());
        }
    }
}

pub fn uint(out: &mut Vec<u8>, n: u64) {
    head(out, 0, n);
}

pub fn bytes(out: &mut Vec<u8>, b: &[u8]) {
    head(out, 2, b.len() as u64);
    out.extend_from_slice(b);
}

/// The head of an array of `n` items; the caller writes the items.
pub fn array(out: &mut Vec<u8>, n: usize) {
    head(out, 4, n as u64);
}

/// The head of a map of `n` pairs; the caller writes them in canonical order.
pub fn map(out: &mut Vec<u8>, n: usize) {
    head(out, 5, n as u64);
}

pub fn null(out: &mut Vec<u8>) {
    out.push(0xf6);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integers_take_the_shortest_form() {
        let cases: [(u64, &[u8]); 9] = [
            (0, &[0x00]),
            (23, &[0x17]),
            (24, &[0x18, 24]),
            (255, &[0x18, 255]),
            (256, &[0x19, 1, 0]),
            (65535, &[0x19, 255, 255]),
            (65536, &[0x1a, 0, 1, 0, 0]),
            (1 << 32, &[0x1b, 0, 0, 0, 1, 0, 0, 0, 0]),
            (u64::MAX, &[0x1b, 255, 255, 255, 255, 255, 255, 255, 255]),
        ];
        for (n, want) in cases {
            let mut out = vec![];
            uint(&mut out, n);
            assert_eq!(out, want, "{n}");
            assert_eq!(uint_len(n), want.len(), "{n}");
        }
        assert_eq!(uint_len(u32::MAX as u64), 5);
    }

    #[test]
    fn byte_strings_carry_their_head() {
        for len in [0, 23, 24, 32, 255, 256, 70000] {
            let mut out = vec![];
            bytes(&mut out, &vec![7; len]);
            assert_eq!(out.len(), bytes_len(len));
        }
    }
}
