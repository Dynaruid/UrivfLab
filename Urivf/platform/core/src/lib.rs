// SPDX-License-Identifier: BSD-3-Clause
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
pub use serde_json::{json, Value};
mod binding_value;
mod urivf_commands;
pub mod builtins {
    include!("../bindings/builtins.rs");
}
pub use binding_value::BindingValue;

pub const PROTOCOL_VERSION: u32 = 3;

#[derive(Clone, Copy, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum BackendKind {
    Wasm,
    Native,
}

#[derive(Clone, Copy, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub backend_version: &'static str,
    pub source_id: &'static str,
    pub kind: BackendKind,
}

#[derive(Clone, Copy, Default, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ClipboardGrants {
    pub read: bool,
    pub write: bool,
}

#[derive(Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Description {
    #[serde(flatten)]
    pub identity: Identity,
    pub protocol_version: u32,
    pub os: &'static str,
    /// The version of the system. On Linux, the name and version of the distribution.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_version: Option<String>,
    /// The architecture the native host was compiled for, as Rust names it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arch: Option<&'static str>,
    /// The version of the web engine the native host draws with. On macOS and iOS, the bundle
    /// version of WebKit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webview_version: Option<String>,
    pub clipboard: Option<ClipboardGrants>,
    pub haptics: Option<bool>,
    pub android_back: Option<bool>,
    pub system_chrome: bool,
    pub device_services: &'static [&'static str],
    pub safe_area: bool,
    pub window_title: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_acrylic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub macos_acrylic: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_fallback_font: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_font_fallback: Option<&'static str>,
    pub title: Option<String>,
    pub frontend_build_id: Option<&'static str>,
}

impl Identity {
    pub fn describe(self, os: &'static str) -> Description {
        Description {
            identity: self,
            protocol_version: PROTOCOL_VERSION,
            os,
            os_version: None,
            arch: None,
            webview_version: None,
            clipboard: None,
            haptics: None,
            android_back: None,
            system_chrome: false,
            device_services: &[],
            safe_area: false,
            window_title: false,
            windows_acrylic: None,
            macos_acrylic: None,
            windows_fallback_font: None,
            system_font_fallback: None,
            title: None,
            frontend_build_id: None,
        }
    }
}

#[derive(Debug, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BackendError {
    pub code: &'static str,
    pub message: String,
}

impl BackendError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

pub type BackendResult = Result<Value, BackendError>;
type Handler = Box<dyn Fn(Value) -> BackendResult + Send + Sync>;

fn checked_call<I: BindingValue, O: BindingValue>(
    input: I,
    handler: impl FnOnce(I) -> Result<O, BackendError>,
) -> Result<O, BackendError> {
    if !input.fits_json() {
        return Err(BackendError::new(
            "invalid-arguments",
            "Input exceeds the JSON binding range",
        ));
    }
    let result = handler(input)?;
    if !result.fits_json() {
        return Err(BackendError::new(
            "invalid-result",
            "Result exceeds the JSON binding range",
        ));
    }
    Ok(result)
}

#[derive(Default)]
pub struct Registry(BTreeMap<&'static str, Handler>);

impl Registry {
    /// Register a command with JSON input and output inferred from its Rust signature.
    pub fn register_typed<I, O>(
        &mut self,
        name: &'static str,
        handler: impl Fn(I) -> Result<O, BackendError> + Send + Sync + 'static,
    ) where
        I: serde::de::DeserializeOwned + BindingValue,
        O: Serialize + BindingValue,
    {
        self.register(name, move |value| {
            let input: I = serde_json::from_value(value)
                .map_err(|err| BackendError::new("invalid-arguments", err.to_string()))?;
            let result = checked_call(input, &handler)?;
            serde_json::to_value(result)
                .map_err(|err| BackendError::new("invalid-result", err.to_string()))
        });
    }

    pub fn register(
        &mut self,
        name: &'static str,
        handler: impl Fn(Value) -> BackendResult + Send + Sync + 'static,
    ) {
        assert!(
            !name.is_empty() && !self.0.contains_key(name),
            "Invalid or duplicate backend command: {name}"
        );
        self.0.insert(name, Box::new(handler));
    }

    pub fn invoke(&self, name: &str, input: Value) -> BackendResult {
        let handler = self.0.get(name).ok_or_else(|| {
            BackendError::new(
                "unknown-command",
                format!("Unknown backend command: {name}"),
            )
        })?;
        handler(input)
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClipboardHost {
    Browser,
    BrowserMobile,
    NativeDesktop,
    NativeMobile,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Permission {
    Granted,
    Prompt,
    Denied,
    Unavailable,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardInput {
    pub host: ClipboardHost,
    pub read_api: bool,
    pub write_api: bool,
    pub read_permission: Permission,
    pub write_permission: Permission,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Preflight {
    Read,
    PermissionRequired,
    PermissionDenied,
    Unsupported,
}

#[derive(Serialize)]
pub struct ClipboardPolicy {
    pub read: bool,
    pub write: bool,
    pub preflight: Preflight,
}

pub fn clipboard_policy(input: ClipboardInput) -> ClipboardPolicy {
    let preflight = match (input.read_api, input.host, input.read_permission) {
        (false, _, _) => Preflight::Unsupported,
        (_, _, Permission::Denied) => Preflight::PermissionDenied,
        (_, ClipboardHost::NativeDesktop, _) | (_, ClipboardHost::Browser, Permission::Granted) => {
            Preflight::Read
        }
        _ => Preflight::PermissionRequired,
    };
    ClipboardPolicy {
        read: input.read_api && !matches!(input.read_permission, Permission::Denied),
        write: input.write_api && !matches!(input.write_permission, Permission::Denied),
        preflight,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_commands_reject_lossy_nested_values_before_serializing() {
        let mut registry = Registry::default();
        registry.register_typed("echo", |input: Vec<Option<u64>>| Ok(input));
        registry.register_typed("nonfinite", |()| Ok(Some(f64::NAN)));
        assert_eq!(
            registry.invoke("echo", json!([null, 42])).unwrap(),
            json!([null, 42])
        );
        assert_eq!(
            registry
                .invoke("echo", json!([1u64 << 53]))
                .unwrap_err()
                .code,
            "invalid-arguments"
        );
        assert_eq!(
            registry.invoke("nonfinite", Value::Null).unwrap_err().code,
            "invalid-result"
        );
    }

    #[test]
    fn clipboard_preflight_preserves_permissions_and_mobile_activation() {
        use ClipboardHost::*;
        use Permission::*;
        use Preflight::*;
        for (host, grant, api, preflight) in [
            (Browser, Granted, true, Read),
            (Browser, Prompt, true, PermissionRequired),
            (Browser, Denied, true, PermissionDenied),
            (BrowserMobile, Granted, true, PermissionRequired),
            (Browser, Unavailable, false, Unsupported),
            (NativeDesktop, Granted, true, Read),
            (NativeMobile, Granted, true, PermissionRequired),
            (NativeMobile, Granted, false, Unsupported),
        ] {
            let result = clipboard_policy(ClipboardInput {
                host,
                read_api: api,
                write_api: true,
                read_permission: grant,
                write_permission: Denied,
            });
            assert_eq!(result.preflight, preflight);
            assert_eq!(result.read, api && !matches!(grant, Denied));
            assert!(!result.write);
        }
    }
}
