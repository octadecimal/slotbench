#!/usr/bin/env bash
# One-time root bootstrap from a separately reviewed, root-owned copy.
# The runtime account, Node, units, secrets and state are provisioned separately.
set -euo pipefail
umask 022
[[ $EUID == 0 && $# == 1 ]] || { echo "usage: sudo bash install.sh key.pub" >&2; exit 64; }
account=scenaria-dev-deploy
helpers=/usr/local/lib/scenaria-dev
root=/opt/scenaria-dev
policy=/etc/sudoers.d/scenaria-dev-deploy
src=$(dirname "$(realpath "$0")")
public=$(cat -- "$1")
[[ $public =~ ^ssh-ed25519\ ([A-Za-z0-9+/=]+)(\ [^[:cntrl:]]*)?$ ]]
key="ssh-ed25519 ${BASH_REMATCH[1]}"
ssh-keygen -lf "$1"
if getent passwd "$account" >/dev/null || getent group "$account" >/dev/null; then
  echo 'Refusing to reuse an existing deploy identity' >&2
  exit 1
fi
for path in "$helpers" "$policy" "$root/current" "$root/releases"; do
  if [[ -e $path || -L $path ]]; then
    echo "Refusing to overwrite $path" >&2
    exit 1
  fi
done
if [[ -e $root || -L $root ]]; then
  [[ -d $root && ! -L $root && $(stat -c '%u:%a' "$root") == 0:755 ]]
else
  install -d -m 0755 "$root"
fi
install -d -m 0755 "$root/releases" "$helpers" "$helpers/.ssh"
install -m 0755 "$src/activate.py" "$helpers/activate"
install -m 0755 "$src/forced-command.sh" "$helpers/forced-command"
printf 'from="100.64.0.0/10",restrict,command="%s/forced-command" %s\n' "$helpers" "$key" \
  | install -m 0644 /dev/stdin "$helpers/.ssh/authorized_keys"
printf '%s ALL=(root) NOPASSWD: %s/activate ""\n' "$account" "$helpers" \
  | install -m 0440 /dev/stdin "$helpers/sudoers"
visudo -cf "$helpers/sudoers"
useradd --system --user-group --no-create-home --home-dir "$helpers" --shell /bin/sh "$account"
install -m 0440 "$helpers/sudoers" "$policy"
