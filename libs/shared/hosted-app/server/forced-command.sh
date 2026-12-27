#!/bin/sh
set -eu
[ "${SSH_ORIGINAL_COMMAND-}" = activate ] || exit 126
exec /usr/bin/sudo -n -- /usr/local/lib/slotbench-apps/activate
