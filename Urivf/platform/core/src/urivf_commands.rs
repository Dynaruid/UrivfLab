// SPDX-License-Identifier: BSD-3-Clause
use crate::{BackendError, ClipboardInput, ClipboardPolicy};

pub const NAMESPACE: &str = "sdk";

pub fn clipboard_policy(input: ClipboardInput) -> Result<ClipboardPolicy, BackendError> {
    Ok(crate::clipboard_policy(input))
}
