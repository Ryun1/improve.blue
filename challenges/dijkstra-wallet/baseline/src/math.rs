//! `exp` and `pow` that give the same bits everywhere.
//!
//! Those of the standard library come from the system, and differ in the last digit between macOS,
//! Linux and WebAssembly. That is enough to make another choice between two transactions of nearly
//! the same price. Additions, multiplications, divisions and `sqrt` are exact and safe to use.

/// e to the power `x`, to about 16 digits: the method of fdlibm, which most libraries use.
pub fn exp(x: f64) -> f64 {
    // The first is short enough that its product with a whole number is exact.
    const LN_2: (f64, f64) = (6.931_471_803_691_238e-1, 1.908_214_929_270_587_7e-10);
    const P: [f64; 5] = [
        1.666_666_666_666_660_2e-1,
        -2.777_777_777_701_559_3e-3,
        6.613_756_321_437_934e-5,
        -1.653_390_220_546_525_2e-6,
        4.138_136_797_057_238_5e-8,
    ];
    // Beyond this the result is 0 for every purpose here, and below 2^-1022 its bits are special.
    if x < -700.0 {
        return 0.0;
    }
    // x = twos ln 2 + r, with r in -0.35 to 0.35.
    let twos = (x * std::f64::consts::LOG2_E + 0.5).floor();
    let low = twos * LN_2.1;
    let high = x - twos * LN_2.0;
    let r = high - low;
    // e^r by a fraction that is close to it there.
    let s = r * r;
    let c = r - s * (P[0] + s * (P[1] + s * (P[2] + s * (P[3] + s * P[4]))));
    let power = 1.0 - (low - r * c / (2.0 - c) - high);
    power * f64::from_bits(((1023 + twos as i64) as u64) << 52)
}

/// `x` to the power `n`.
pub fn power(mut x: f64, mut n: usize) -> f64 {
    let mut result = 1.0;
    while n > 0 {
        if n % 2 == 1 {
            result *= x;
        }
        x *= x;
        n /= 2;
    }
    result
}
