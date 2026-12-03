// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::BackendError;

pub const NAMESPACE: &str = "app";

pub fn example(input: i64) -> Result<i64, BackendError> {
    input
        .checked_mul(2)
        .and_then(|number| number.checked_add(1))
        .ok_or_else(|| BackendError::new("invalid-arguments", "Expected a bounded integer"))
}
