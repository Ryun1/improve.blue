//! What tells this challenge's judge from its sibling's: the only file of
//! `judge/harness/src/` that differs between `slhdsa128s-verify` and
//! `slhdsa-shake128s-verify` (scripts/test/kit-siblings.test.sh holds them
//! together).

use crate::slh::Hash;
use ckit::runner::CodePath;

/// The hash family of the signatures this challenge verifies.
pub const HASH: Hash = Hash::Sha2;
/// The challenge, and its interface symbol.
pub const SLUG: &str = "slhdsa128s-verify";
pub const SYMBOL: &str = "slhdsa_sha2_128s_verify";
/// The path Callgrind counts (reported, never ranked). It cannot execute the
/// SHA extensions, which this challenge's native path is made of.
pub const INSTR_PATH: CodePath = CodePath::Portable;
