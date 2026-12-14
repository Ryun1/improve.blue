//// Plain Falcon-512 verifier (Falcon round 3, specification v1.2), the challenge's baseline, written
//// for clarity, not speed. verify(pk, msg, sig) -> Bool: Algorithm 16 (Verify) on the 897-byte
//// public key and the 666-byte padded signature, one step at a time.
//// Polynomials are lists of 512 coefficients.

use encode.{bytes_to_bits, decompress, pk_decode}
use keccak.{Xof, shake256_absorb, squeeze}
use ntt.{mod_q, multiply_ntt, ntt, ntt_inv, q}
use util.{byte, cat, length, slice}

/// n = 512
const n = 512

/// floor(beta^2) for Falcon-512 (Table 3.3)
const bound = 34034726

/// k * q with k = floor(2^16 / q) = 5
const kq = 61445

/// Algorithm 3: HashToPoint(str, q, n).
fn hash_to_point(str: ByteArray) -> List<Int> {
  hash_to_point_loop(shake256_absorb(str), 0)
}

/// while i < n: t <- SHAKE-256-Extract(ctx, 16); if t < kq then c_i <- t mod q; i <- i + 1
fn hash_to_point_loop(ctx: Xof, i: Int) -> List<Int> {
  if i == n {
    []
  } else {
    let (ctx2, s) = squeeze(ctx, 2)
    let t = 256 * byte(s, 0) + byte(s, 1)
    if t < kq {
      [mod_q(t), ..hash_to_point_loop(ctx2, i + 1)]
    } else {
      hash_to_point_loop(ctx2, i)
    }
  }
}

/// x mod q, normalised to the range -(q - 1) / 2 .. (q - 1) / 2
fn centred(x: Int) -> Int {
  let r = mod_q(x)
  if r > q / 2 {
    r - q
  } else {
    r
  }
}

/// sum of the squares of the coefficients
fn sq_norm(p: List<Int>) -> Int {
  when p is {
    [] -> 0
    [x, ..rest] -> x * x + sq_norm(rest)
  }
}

/// s1 <- c - s2 h, centred
fn sub_centred(c: List<Int>, p: List<Int>) -> List<Int> {
  when c is {
    [] -> []
    [x, ..c_rest] -> {
      expect [y, ..p_rest] = p
      [centred(x - y), ..sub_centred(c_rest, p_rest)]
    }
  }
}

/// Algorithm 16: Verify(m, sig, pk, floor(beta^2)).
pub fn verify_internal(h: List<Int>, msg: ByteArray, sig: ByteArray) -> Bool {
  let r = slice(sig, 1, 40)
  // 2-4: s2 <- Decompress(s, 8 * sbytelen - 328); reject invalid encodings
  when decompress(bytes_to_bits(slice(sig, 41, 625))) is {
    None -> False
    Some(s2) -> {
      // 1: c <- HashToPoint(r || m, q, n)
      let c = hash_to_point(cat(r, msg))
      // 5: s1 <- c - s2 h mod q, normalised to -q/2 .. q/2
      let s2h = ntt_inv(multiply_ntt(ntt(s2), ntt(h)))
      let s1 = sub_centred(c, s2h)
      // 6: accept if ||(s1, s2)||^2 <= floor(beta^2)
      sq_norm(s1) + sq_norm(s2) <= bound
    }
  }
}

/// The 897-byte public key (header 0x09 = 0000 nnnn with n = 2^9) and the 666-byte padded
/// signature (header 0x39 = 0 01 1 nnnn: compressed s2), section 3.11. Anything else is False.
pub fn verify(pk: ByteArray, msg: ByteArray, sig: ByteArray) -> Bool {
  if length(pk) != 897 || length(sig) != 666 {
    False
  } else if byte(pk, 0) != 9 || byte(sig, 0) != 57 {
    False
  } else {
    when pk_decode(slice(pk, 1, 896)) is {
      None -> False
      Some(h) -> verify_internal(h, msg, sig)
    }
  }
}
