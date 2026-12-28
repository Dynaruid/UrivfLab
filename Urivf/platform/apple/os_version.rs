// SPDX-License-Identifier: BSD-3-Clause
use objc2_foundation::NSProcessInfo;

pub(super) fn read() -> Option<String> {
    let version = NSProcessInfo::processInfo().operatingSystemVersion();
    let mut text = format!("{}.{}", version.majorVersion, version.minorVersion);
    if version.patchVersion != 0 {
        text += &format!(".{}", version.patchVersion);
    }
    Some(text)
}
