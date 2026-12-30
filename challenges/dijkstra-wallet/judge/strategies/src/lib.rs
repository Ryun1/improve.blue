//! Strategies that the judge plays itself.
//!
//! [`one_big`] is the reference: `cost_ratio` is its cost / the entry's. The others are reference
//! lines, to show where ordinary rules stand, and test the judge.

#![forbid(unsafe_code)]

pub mod cip2;
pub mod half_and_half;
pub mod one_big;

pub use cip2::{LargestFirst, RandomImprove};
pub use half_and_half::HalfAndHalf;
pub use one_big::OneBig;
