// SPDX-License-Identifier: BSD-3-Clause
use block2::{DynBlock, RcBlock};
use objc2::{rc::Retained, runtime::AnyObject};
use objc2_foundation::NSString;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{
    ipc::{Channel, JavaScriptChannelId},
    Runtime, Webview,
};
use urivf_platform_core::BackendError;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Request {
    Capabilities,
    Menu {
        owner: String,
        #[serde(flatten)]
        menu: Menu,
        open: bool,
    },
    CloseMenu {
        owner: String,
    },
    #[cfg(target_os = "ios")]
    HasDefinition {
        text: String,
    },
    #[cfg(target_os = "ios")]
    TextAction {
        action: Action,
        text: String,
        anchor: Point,
    },
}

#[cfg(target_os = "ios")]
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Action {
    LookUp,
    Share,
}

#[derive(Deserialize, Serialize)]
struct Point {
    x: f64,
    y: f64,
}

#[derive(Deserialize, Serialize)]
struct Item {
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    label: String,
    enabled: bool,
}

#[derive(Deserialize, Serialize)]
struct Menu {
    #[serde(rename = "selectedText", skip_serializing_if = "Option::is_none")]
    selected_text: Option<String>,
    above: Point,
    below: Point,
    revision: u32,
    items: Vec<Item>,
}

type MenuEvent = DynBlock<dyn Fn(u32, i32)>;
extern "C" {
    fn urivf_selection_supported() -> bool;
    fn urivf_selection_menu(
        view: &AnyObject,
        owner: &NSString,
        menu: &NSString,
        open: bool,
        event: Option<&MenuEvent>,
    ) -> bool;
    fn urivf_selection_close(view: &AnyObject, owner: &NSString);
    #[cfg(target_os = "ios")]
    fn urivf_dictionary_has_definition(term: &NSString) -> bool;
    #[cfg(target_os = "ios")]
    fn urivf_selection_action(
        view: &AnyObject,
        share: bool,
        text: &NSString,
        x: f64,
        y: f64,
        reply: &DynBlock<dyn Fn(i32)>,
    );
}

pub(super) async fn handle<R: Runtime>(
    webview: Webview<R>,
    features: crate::WindowFeatures,
    request: Value,
    on_event: Option<JavaScriptChannelId>,
) -> Result<Value, BackendError> {
    let request = serde_json::from_value(request)
        .map_err(|error| BackendError::new("invalid-input", error.to_string()))?;
    let channel = on_event.map(|id| id.channel_on::<R, Value>(webview.clone()));
    let (send, mut receive) = tauri::async_runtime::channel(1);
    webview
        .with_webview(move |native| {
            // Tauri supplies the live WKWebView on its UI thread. Each native menu copies its event block.
            let view = unsafe { Retained::retain(native.inner().cast::<AnyObject>()) };
            let result = view
                .ok_or_else(|| BackendError::new("unavailable", "WebView closed"))
                .and_then(|view| perform(&view, features, request, channel, &send));
            if let Some(reply) = result.transpose() {
                let _ = send.try_send(reply);
            }
        })
        .map_err(|error| BackendError::new("platform-error", error.to_string()))?;
    receive
        .recv()
        .await
        .ok_or_else(|| BackendError::new("unavailable", "WebView closed during text selection"))?
}

fn perform(
    view: &AnyObject,
    features: crate::WindowFeatures,
    request: Request,
    channel: Option<Channel<Value>>,
    _send: &tauri::async_runtime::Sender<Result<Value, BackendError>>,
) -> Result<Option<Value>, BackendError> {
    Ok(Some(match request {
        Request::Capabilities => json!({
            "menu": unsafe { urivf_selection_supported() },
            "prefersSystemMenu": cfg!(target_os = "ios"),
            "dictionary": cfg!(target_os = "ios"),
            "share": cfg!(target_os = "ios") && features.device_services.contains(&"share"),
        }),
        Request::CloseMenu { owner } => {
            unsafe { urivf_selection_close(view, &NSString::from_str(&owner)) };
            Value::Null
        }
        Request::Menu { owner, menu, open } => {
            if menu.items.is_empty() || open && channel.is_none() {
                return Err(BackendError::new(
                    "invalid-input",
                    "Missing menu items or event channel",
                ));
            }
            let callback = channel.map(|channel| {
                RcBlock::new(move |revision: u32, index: i32| {
                    let _ = channel.send(json!({ "revision": revision, "index": index }));
                })
            });
            let data = serde_json::to_string(&menu)
                .map_err(|error| BackendError::new("invalid-input", error.to_string()))?;
            json!(unsafe {
                urivf_selection_menu(
                    view,
                    &NSString::from_str(&owner),
                    &NSString::from_str(&data),
                    open,
                    callback.as_deref(),
                )
            })
        }
        #[cfg(target_os = "ios")]
        Request::HasDefinition { text } => json!(
            !text.trim().is_empty()
                && unsafe { urivf_dictionary_has_definition(&NSString::from_str(&text)) }
        ),
        #[cfg(target_os = "ios")]
        Request::TextAction {
            action,
            text,
            anchor,
        } => {
            let share = action == Action::Share;
            if share && !features.device_services.contains(&"share") {
                return Err(BackendError::new(
                    "permission-denied",
                    "Sharing is unavailable for this WebView",
                ));
            }
            if text.trim().is_empty() {
                return Ok(Some(json!(false)));
            }
            let send = _send.clone();
            let reply = RcBlock::new(move |presented: i32| {
                let _ = send.try_send(Ok(json!(presented != 0)));
            });
            unsafe {
                urivf_selection_action(
                    view,
                    share,
                    &NSString::from_str(&text),
                    anchor.x,
                    anchor.y,
                    &reply,
                )
            };
            return Ok(None);
        }
    }))
}
