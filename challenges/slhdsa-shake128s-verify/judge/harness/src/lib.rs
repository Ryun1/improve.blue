//! The judge of the SLH-DSA-128s verify challenges: the cases (`cases`, over
//! the FIPS 205 generator `slh`) and the binaries `cbuild`, `verify`, `bench`
//! and `cases`, which drive the C verify kit (`ckit`). `family` says which
//! hash family this challenge is about.
pub mod cases;
pub mod family;
pub mod judge;
pub mod slh;
