// SPDX-License-Identifier: BSD-3-Clause
/// An owned command value that can make a round trip through JavaScript JSON.
pub trait BindingValue {
    fn fits_json(&self) -> bool;
}

macro_rules! lossless {
    ($($ty:ty),+) => { $(impl BindingValue for $ty {
        fn fits_json(&self) -> bool { true }
    })+ };
}
lossless!((), bool, String, u8, i8, u16, i16, u32, i32);

impl BindingValue for f64 {
    fn fits_json(&self) -> bool {
        self.is_finite()
    }
}

impl BindingValue for u64 {
    fn fits_json(&self) -> bool {
        *self <= (1 << 53) - 1
    }
}

impl BindingValue for i64 {
    fn fits_json(&self) -> bool {
        self.unsigned_abs().fits_json()
    }
}

impl<T: BindingValue> BindingValue for Option<T> {
    fn fits_json(&self) -> bool {
        self.iter().all(BindingValue::fits_json)
    }
}

impl<T: BindingValue> BindingValue for Vec<T> {
    fn fits_json(&self) -> bool {
        self.iter().all(BindingValue::fits_json)
    }
}
