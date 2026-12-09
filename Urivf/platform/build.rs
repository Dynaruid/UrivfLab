// SPDX-License-Identifier: BSD-3-Clause
fn main() {
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap();
    if matches!(os.as_str(), "ios" | "macos") {
        let source = format!("{os}/selection_menu.m");
        println!("cargo:rerun-if-changed=apple/selection_menu.h");
        println!("cargo:rerun-if-changed=apple/selection_menu.m");
        println!("cargo:rerun-if-changed={source}");
        cc::Build::new()
            .file("apple/selection_menu.m")
            .file(source)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("urivf_selection_menu");
    }
    let mut commands = vec![
        "describe",
        "preferred_locales",
        "invoke",
        "clipboard_policy",
        "text_selection",
        "watch_safe_area",
        "unwatch_safe_area",
        "dispatch_default_back",
        "set_android_back_handler",
        "system_chrome",
        "scroll_edge_effects",
        "set_window_acrylic",
        "read_windows_fallback_font",
        "read_system_fallback_font",
        "device_store",
        "device_file_name",
        "read_picked_file_range",
        "watch_file_drops",
        "unwatch_file_drops",
        "read_dropped_file",
        "release_dropped_file",
        "start_os_drag",
        "watch_desktop_window",
        "unwatch_desktop_window",
        "desktop_window",
        "restoration_checkpoint",
    ];
    let taffy: &[&str] = include!("tauri/taffy_permissions.rs");
    commands.extend_from_slice(taffy);
    tauri_plugin::Builder::new(&commands).android_path("android").build();
}
