//// The Falcon-512 public key and signature encodings (Falcon round 3, specification v1.2,
//// sections 3.11.2 to 3.11.4), written for clarity: bytes are turned into a list of bits,
//// most significant bit first, and read back as the spec's algorithms read them.


use util.{append, byte, length}

/// n = 512
const n = 512

/// q = 12289
const q = 12289

/// The bits of one byte, most significant first.
fn byte_to_bits(x: Int) -> List<Int> {
  [
    x / 128 % 2, x / 64 % 2, x / 32 % 2, x / 16 % 2, x / 8 % 2, x / 4 % 2,
    x / 2 % 2, x % 2,
  ]
}

/// The bits of a bytestring, most significant bit of the first byte first.
pub fn bytes_to_bits(z: ByteArray) -> List<Int> {
  bytes_to_bits_from(z, 0)
}

fn bytes_to_bits_from(z: ByteArray, i: Int) -> List<Int> {
  if i == length(z) {
    []
  } else {
    append(byte_to_bits(byte(z, i)), bytes_to_bits_from(z, i + 1))
  }
}

/// The first c bits of y as a big-endian integer, and the rest of y; None if y is too short.
fn read_bits(y: List<Int>, c: Int, acc: Int) -> Option<(Int, List<Int>)> {
  if c == 0 {
    Some((acc, y))
  } else {
    when y is {
      [] -> None
      [bit, ..rest] -> read_bits(rest, c - 1, 2 * acc + bit)
    }
  }
}

/// Public key (section 3.11.4): after the header byte, 512 values of 14 bits each, big-endian,
/// each in the range 0 to q - 1. None if a value is q or more.
pub fn pk_decode(h_bytes: ByteArray) -> Option<List<Int>> {
  pk_values(bytes_to_bits(h_bytes), 0)
}

fn pk_values(y: List<Int>, i: Int) -> Option<List<Int>> {
  if i == n {
    Some([])
  } else {
    expect Some((x, rest)) = read_bits(y, 14, 0)
    if x >= q {
      None
    } else {
      when pk_values(rest, i + 1) is {
        None -> None
        Some(xs) -> Some([x, ..xs])
      }
    }
  }
}

/// Algorithm 18: Decompress(str, slen), on the bits after the header and the nonce.
/// Per coefficient: the sign bit, the 7 low bits of |s_i| (most significant first), then the
/// high bits k = |s_i| >> 7 in unary (k zeros, then a one). None for ⊥:
///  - the bits run out before 512 coefficients;
///  - |s_i| > 2047 (the reference decoder's bound; with it, k is at most 15);
///  - s_i = 0 with the sign bit set (lines 9-10);
///  - a non-zero bit after the last coefficient (lines 12-13).
pub fn decompress(str: List<Int>) -> Option<List<Int>> {
  decompress_from(str, 0)
}

fn decompress_from(str: List<Int>, i: Int) -> Option<List<Int>> {
  if i == n {
    if all_zero(str) {
      Some([])
    } else {
      None
    }
  } else {
    when read_bits(str, 8, 0) is {
      None -> None
      Some((first8, rest)) -> {
        let sign = first8 / 128
        let low = first8 % 128
        when read_unary(rest, low) is {
          None -> None
          Some((magnitude, after)) ->
            if sign == 1 && magnitude == 0 {
              None
            } else {
              let s =
                if sign == 1 {
                  0 - magnitude
                } else {
                  magnitude
                }
              when decompress_from(after, i + 1) is {
                None -> None
                Some(ss) -> Some([s, ..ss])
              }
            }
        }
      }
    }
  }
}

/// while str[0] = 0: m <- m + 128 (reject past 2047); then drop the terminating 1.
fn read_unary(str: List<Int>, m: Int) -> Option<(Int, List<Int>)> {
  when str is {
    [] -> None
    [bit, ..rest] ->
      if bit == 1 {
        Some((m, rest))
      } else if m + 128 > 2047 {
        None
      } else {
        read_unary(rest, m + 128)
      }
  }
}

fn all_zero(bits: List<Int>) -> Bool {
  when bits is {
    [] -> True
    [bit, ..rest] -> bit == 0 && all_zero(rest)
  }
}
