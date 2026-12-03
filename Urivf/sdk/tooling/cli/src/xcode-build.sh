#!/bin/sh
# SPDX-License-Identifier: BSD-3-Clause
set -eu
cd "$SRCROOT/.."
# Xcode launched from Finder does not inherit the shell that installed the SDK.
if [ -f .urivf/mobile/ios/tool-path ]; then
  export PATH="$(cat .urivf/mobile/ios/tool-path):$PATH"
fi
exec node node_modules/@urivf/cli/src/mobile-ide.mjs ios "$1" "$CONFIGURATION" "$PLATFORM_NAME" $ARCHS
