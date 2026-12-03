// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;

pub const NAMESPACE: &str = "example.counter";

pub fn increment(input: i64) -> Result<i64, BackendError> {
    input
        .checked_mul(2)
        .and_then(|number| number.checked_add(1))
        .filter(|number| (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(number))
        .ok_or_else(|| BackendError::new("invalid-arguments", "Expected a bounded integer"))
}
