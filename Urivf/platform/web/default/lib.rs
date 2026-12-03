// SPDX-License-Identifier: BSD-3-Clause
use urivf_platform_core::{BackendKind, Identity, Registry};

fn register(_: &mut Registry) {}

urivf_platform_web::export_backend!(
    Identity {
        backend_version: env!("CARGO_PKG_VERSION"),
        source_id: match option_env!("URIVF_BACKEND_SOURCE_ID") {
            Some(id) => id,
            None => "",
        },
        kind: BackendKind::Wasm,
    },
    register
);
