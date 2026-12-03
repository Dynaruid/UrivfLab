// SPDX-License-Identifier: BSD-3-Clause
#[cfg(any(all(windows, target_arch = "x86_64"), target_os = "linux", target_vendor = "apple"))]
mod desktop_platform_view_wire;
#[cfg(all(windows, target_arch = "x86_64"))]
#[path = "../windows/platform_views.rs"]
pub mod windows_platform_views;
#[cfg(all(windows, target_arch = "x86_64"))]
#[path = "../windows/windows_webview.rs"]
mod windows_webview;
#[cfg(target_os = "android")]
#[path = "../android/platform_views.rs"]
pub mod android_platform_views;
#[cfg(target_os = "android")]
pub use jni;
#[cfg(target_os = "linux")]
#[path = "../linux/platform_views.rs"]
pub mod linux_platform_views;
#[cfg(target_vendor = "apple")]
#[path = "../apple/platform_views.rs"]
pub mod apple_platform_views;
