#!/usr/bin/env bash
set -euo pipefail

# The runner image has Chromium's libraries, and the Ubuntu package mirror once took 13 minutes.
install_browser() {
  timeout --kill-after=5s 90s corepack pnpm exec playwright install "$@"
}

if ! install_browser "$@"; then
  echo "Playwright browser installation failed. Retrying once."
  install_browser "$@"
fi
