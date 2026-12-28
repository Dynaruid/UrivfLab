// SPDX-License-Identifier: BSD-3-Clause
use tauri::{
    plugin::{Builder, TauriPlugin},
    webview::PageLoadEvent,
    Manager, RunEvent, Runtime, State, Url, Webview, WindowEvent,
};
use urivf_platform_core::{
    BackendError, BackendResult, ClipboardGrants, ClipboardInput, ClipboardPolicy, Description,
    Identity, Registry, Value,
};
#[path = "../android/commands.rs"]
mod android;
#[cfg(target_os = "android")]
#[path = "../android/certificates.rs"]
mod certificates;
mod desktop_windows;
mod device_store;
mod exchange;
mod fetch;
mod file_drops;
#[cfg(target_os = "ios")]
#[path = "../ios/viewport.rs"]
mod ios_viewport;
mod locale_preferences;
#[cfg(target_os = "macos")]
#[path = "../macos/appkit.rs"]
mod macos;
mod os_drag;
#[cfg(target_os = "android")]
#[path = "../android/os_version.rs"]
mod os_version;
#[cfg(target_vendor = "apple")]
#[path = "../apple/os_version.rs"]
mod os_version;
#[cfg(target_os = "linux")]
#[path = "../linux/os_version.rs"]
mod os_version;
#[cfg(windows)]
#[path = "../windows/os_version.rs"]
mod os_version;
mod picked_files;
mod restoration;
mod scroll_edge_effects;
mod system_chrome;
mod text_selection;
#[cfg(target_vendor = "apple")]
#[path = "../apple/webview_version.rs"]
mod webview_version;
#[cfg(target_os = "ios")]
#[path = "../ios/system_chrome.rs"]
mod system_chrome_ios;
#[cfg(any(target_os = "android", target_os = "linux", target_vendor = "apple"))]
mod system_fonts;
#[cfg(target_os = "macos")]
#[path = "../macos/acrylic.rs"]
mod window_acrylic;
#[cfg(windows)]
#[path = "../windows/acrylic.rs"]
mod window_acrylic;
#[cfg(windows)]
#[path = "../windows/fonts.rs"]
mod windows_fonts;

pub use desktop_windows::{DesktopWindowFeatures, MenuEntry, MenuGroup};
pub use scroll_edge_effects::{ScrollEdgeEffect, ScrollEdgeEffects};

#[derive(Clone, Copy)]
pub struct WindowFeatures {
    pub label: &'static str,
    pub clipboard: Option<ClipboardGrants>,
    pub haptics: Option<bool>,
    pub android_back: Option<bool>,
    pub system_chrome: bool,
    pub scroll_edge_effects: ScrollEdgeEffects,
    pub device_services: &'static [&'static str],
    pub safe_area: bool,
    pub window_title: bool,
    pub window_acrylic: bool,
    pub windows_fallback_font: Option<&'static str>,
    pub system_font_fallback: bool,
    pub commands: Option<&'static [&'static str]>,
    pub desktop: DesktopWindowFeatures,
}

struct Backend {
    identity: Identity,
    registry: Registry,
    windows: &'static [WindowFeatures],
    frontend_build_id: Option<&'static str>,
}

fn app_page(root: &Url, page: &Url) -> bool {
    let page_path = if page.path().is_empty() {
        "/"
    } else {
        page.path()
    };
    let root_path = if root.path().is_empty() {
        "/"
    } else {
        root.path()
    };
    let path = page_path.to_ascii_lowercase();
    root.scheme() == page.scheme()
        && root.host_str() == page.host_str()
        && root.port_or_known_default() == page.port_or_known_default()
        && page.username().is_empty()
        && page.password().is_none()
        && (page_path == root_path
            || page_path.starts_with(&format!("{}/", root_path.trim_end_matches('/'))))
        && !path.contains("%2f")
        && !path.contains("%5c")
}

fn allowed<R: Runtime>(
    backend: &Backend,
    webview: &Webview<R>,
) -> Result<WindowFeatures, BackendError> {
    let denied = || {
        BackendError::new(
            "permission-denied",
            "Backend is scoped to declared app pages and WebViews",
        )
    };
    let features = backend
        .windows
        .iter()
        .find(|window| window.label == webview.label())
        .ok_or_else(denied)?;
    let config = webview.config();
    let window = config
        .app
        .windows
        .iter()
        .find(|window| window.label == webview.label())
        .ok_or_else(denied)?;
    let root = if cfg!(any(target_os = "windows", target_os = "android")) {
        if window.use_https_scheme {
            "https://tauri.localhost/"
        } else {
            "http://tauri.localhost/"
        }
    } else {
        "tauri://localhost/"
    };
    // Android dispatches this query to the UI thread. The command handlers
    // run asynchronously so that thread can answer it.
    let page = webview.url().map_err(|_| denied())?;
    let embedded = app_page(&Url::parse(root).expect("embedded URL"), &page);
    let development = tauri::is_dev()
        && config
            .build
            .dev_url
            .as_ref()
            .is_some_and(|root| app_page(root, &page));
    if embedded || development {
        Ok(*features)
    } else {
        Err(denied())
    }
}

/// Validate the same embedded app page and window as the core backend commands.
pub fn verify_app_webview<R: Runtime>(webview: &Webview<R>) -> Result<(), BackendError> {
    allowed(&webview.state::<Backend>(), webview).map(|_| ())
}

#[tauri::command]
async fn describe<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
) -> Result<Description, BackendError> {
    let features = allowed(&backend, &webview)?;
    let mut description = backend.identity.describe(std::env::consts::OS);
    description.os_version = os_version::read();
    description.arch = Some(std::env::consts::ARCH);
    #[cfg(target_vendor = "apple")]
    {
        description.webview_version = webview_version::read();
    }
    #[cfg(not(target_vendor = "apple"))]
    {
        description.webview_version = tauri::webview_version()
            .ok()
            .filter(|version| !version.is_empty());
    }
    description.clipboard = features.clipboard;
    description.haptics = features
        .haptics
        .map(|enabled| enabled && cfg!(any(target_os = "android", target_os = "ios")));
    description.android_back = features
        .android_back
        .map(|enabled| enabled && cfg!(target_os = "android"));
    description.system_chrome =
        features.system_chrome && cfg!(any(target_os = "android", target_os = "ios"));
    description.device_services = features.device_services;
    description.safe_area = cfg!(target_os = "android") && features.safe_area;
    description.window_title = features.window_title;
    #[cfg(windows)]
    if features.window_acrylic && webview.window().label() == webview.label() {
        description.windows_acrylic = window_acrylic::enabled(&webview.window());
    }
    #[cfg(target_os = "macos")]
    if features.window_acrylic && webview.window().label() == webview.label() {
        description.macos_acrylic = window_acrylic::configure(webview.window(), None).await.ok();
    }
    #[cfg(windows)]
    {
        description.windows_fallback_font = features.windows_fallback_font;
    }
    #[cfg(any(target_os = "android", target_os = "linux", target_vendor = "apple"))]
    {
        description.system_font_fallback = features.system_font_fallback.then_some("ko");
    }
    description.title = webview
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == webview.label())
        .map(|window| window.title.clone());
    description.frontend_build_id = backend.frontend_build_id;
    Ok(description)
}

#[tauri::command]
async fn invoke<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    command: &str,
    input: Value,
) -> BackendResult {
    let features = allowed(&backend, &webview)?;
    if features
        .commands
        .is_some_and(|commands| !commands.contains(&command))
    {
        return Err(BackendError::new(
            "permission-denied",
            "This WebView cannot invoke that app command",
        ));
    }
    backend.registry.invoke(command, input)
}

#[tauri::command]
async fn clipboard_policy<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    input: ClipboardInput,
) -> Result<ClipboardPolicy, BackendError> {
    allowed(&backend, &webview)?;
    urivf_platform_core::builtins::clipboard_policy(input)
}

#[tauri::command]
async fn scroll_edge_effects<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    effects: Option<ScrollEdgeEffects>,
) -> Result<ScrollEdgeEffects, BackendError> {
    allowed(&backend, &webview)?;
    #[cfg(target_os = "ios")]
    return scroll_edge_effects::ios::configure(&webview, effects).await;
    #[cfg(not(target_os = "ios"))]
    {
        let _ = effects;
        Err(BackendError::new(
            "unsupported",
            "Scroll edge effects require iOS 26",
        ))
    }
}

#[tauri::command]
async fn set_window_acrylic<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
    enabled: bool,
) -> Result<(), BackendError> {
    let features = allowed(&backend, &webview)?;
    let window = webview.window();
    if !features.window_acrylic || window.label() != webview.label() {
        return Err(BackendError::new(
            "permission-denied",
            "Desktop Acrylic is disabled for this window",
        ));
    }
    #[cfg(windows)]
    return window_acrylic::set_enabled(&window, enabled);
    #[cfg(target_os = "macos")]
    return window_acrylic::configure(window, Some(enabled))
        .await
        .map(|_| ());
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = enabled;
        Err(BackendError::new(
            "unsupported",
            "Window Acrylic requires macOS or a supported Windows 11 window",
        ))
    }
}

#[tauri::command]
async fn read_windows_fallback_font<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
) -> Result<tauri::ipc::Response, BackendError> {
    let family = allowed(&backend, &webview)?
        .windows_fallback_font
        .ok_or_else(|| {
            BackendError::new(
                "permission-denied",
                "No system fallback font is configured for this WebView",
            )
        })?;
    #[cfg(windows)]
    {
        let error = |message: String| BackendError::new("platform-error", message);
        let bytes = tauri::async_runtime::spawn_blocking(move || windows_fonts::read(family))
            .await
            .map_err(|failure| error(failure.to_string()))?
            .map_err(|failure| error(failure.to_string()))?;
        Ok(tauri::ipc::Response::new(bytes))
    }
    #[cfg(not(windows))]
    {
        let _ = family;
        Err(BackendError::new(
            "unsupported",
            "Windows system fonts are unavailable",
        ))
    }
}

#[tauri::command]
async fn read_system_fallback_font<R: Runtime>(
    webview: Webview<R>,
    backend: State<'_, Backend>,
) -> Result<tauri::ipc::Response, BackendError> {
    if !allowed(&backend, &webview)?.system_font_fallback {
        return Err(BackendError::new(
            "permission-denied",
            "No system fallback font is configured for this WebView",
        ));
    }
    #[cfg(any(target_os = "android", target_os = "linux", target_vendor = "apple"))]
    {
        let bytes = tauri::async_runtime::spawn_blocking(system_fonts::read_korean)
            .await
            .map_err(|error| BackendError::new("platform-error", error.to_string()))?;
        Ok(tauri::ipc::Response::new(bytes))
    }
    #[cfg(not(any(target_os = "android", target_os = "linux", target_vendor = "apple")))]
    Err(BackendError::new(
        "unsupported",
        "System font matching is unavailable",
    ))
}

pub fn init<R: Runtime>(
    identity: Identity,
    register: fn(&mut Registry),
    windows: &'static [WindowFeatures],
    frontend_build_id: Option<&'static str>,
) -> TauriPlugin<R, serde_json::Value> {
    exchange::install_tls();
    let builder = Builder::new("urivf-platform");
    #[cfg(target_os = "ios")]
    let builder = builder.on_webview_ready(move |webview| {
        if let Some(window) = windows
            .iter()
            .find(|window| window.label == webview.label())
        {
            ios_viewport::initialize(&webview);
            scroll_edge_effects::ios::initialize(&webview, window.scroll_edge_effects);
        }
    });
    builder
        .setup(move |app, _api| {
            let mut registry = Registry::default();
            register(&mut registry);
            app.manage(Backend {
                identity,
                registry,
                windows,
                frontend_build_id,
            });
            app.manage(fetch::Fetches::default());
            app.manage(file_drops::DropSessions::default());
            app.manage(desktop_windows::DesktopWindows::default());
            app.manage(restoration::RestorationLock::default());
            #[cfg(target_os = "android")]
            app.manage(_api.register_android_plugin("dev.urivf.platform", "SafeAreaPlugin")?);
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                webview.state::<fetch::Fetches>().retire(webview.label());
            }
        })
        .on_event(|app, event| {
            if let RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } = event
            {
                app.state::<fetch::Fetches>().retire(label);
            }
            file_drops::on_event(app, event);
            desktop_windows::on_event(app, event);
            #[cfg(target_os = "macos")]
            os_drag::on_event(app, event);
        })
        .invoke_handler(tauri::generate_handler![
            describe,
            locale_preferences::preferred_locales,
            invoke,
            clipboard_policy,
            text_selection::text_selection,
            android::watch_safe_area,
            android::unwatch_safe_area,
            android::dispatch_default_back,
            android::set_android_back_handler,
            system_chrome::system_chrome,
            scroll_edge_effects,
            set_window_acrylic,
            read_windows_fallback_font,
            read_system_fallback_font,
            device_store::device_store,
            picked_files::device_file_name,
            picked_files::read_picked_file_range,
            fetch::fetch_send,
            fetch::fetch_read,
            fetch::fetch_cancel,
            file_drops::watch_file_drops,
            file_drops::unwatch_file_drops,
            file_drops::read_dropped_file,
            file_drops::release_dropped_file,
            os_drag::start_os_drag,
            desktop_windows::watch_desktop_window,
            desktop_windows::unwatch_desktop_window,
            desktop_windows::desktop_window,
            restoration::restoration_checkpoint
        ])
        .build()
}

#[cfg(feature = "generate-bindings")]
pub fn export_bindings(
    path: impl AsRef<std::path::Path>,
) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::test::MockRuntime;
    use tauri_specta::{collect_commands, Builder, ErrorHandlingMode};

    Builder::<MockRuntime>::new()
        .plugin_name("urivf-platform")
        .commands(collect_commands![
            describe::<MockRuntime>,
            set_window_acrylic::<MockRuntime>
        ])
        .error_handling(ErrorHandlingMode::Throw)
        .export(specta_typescript::Typescript::default(), path)?;
    Ok(())
}

#[cfg(all(windows, feature = "retained-viewport"))]
#[path = "../windows/windows_viewport.rs"]
pub mod windows_viewport;
