#!/usr/bin/env bash
# SPDX-License-Identifier: BSD-3-Clause
set -e
has_node() {
  node -e 'const major = Number.parseInt(process.versions.node, 10); process.exit(process.platform === "linux" && major >= 26 ? 0 : 1)' 2>/dev/null
}
if ! has_node && [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
fi
if [[ -s "$HOME/.cargo/env" ]]; then . "$HOME/.cargo/env"; fi
if ! has_node || ! command -v npm >/dev/null; then
  echo "Install Linux Node.js 26+ and npm in this WSL distribution." >&2
  exit 1
fi
exec node helpers/deploy-helper/wsl-linux.mjs "$@"
