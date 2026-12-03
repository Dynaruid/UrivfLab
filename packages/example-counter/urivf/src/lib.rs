// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::{json, BackendError, Registry};

pub fn register(registry: &mut Registry) {
    registry.register("example.counter.increment", |input| {
        let number = input
            .as_i64()
            .and_then(|number| number.checked_mul(2))
            .and_then(|number| number.checked_add(1))
            .filter(|number| (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(number))
            .ok_or_else(|| BackendError::new("invalid-arguments", "Expected a bounded integer"))?;
        Ok(json!(number))
    });
}
