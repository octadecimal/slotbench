#!/usr/bin/env bash
# One-time installation beside the other apps. No SSH changes or service starts.
set -euo pipefail
umask 022
[[ $EUID == 0 && ( $# == 1 || $# == 2 ) ]] || { echo 'usage: sudo bash install.sh key.pub [node-folder]' >&2; exit 64; }
src=$(dirname "$(realpath "$0")")
node=${2:-/opt/scenaria-dev/node}/bin/node
account=slotbench-apps-deploy
root=/opt/slotbench-apps
config=/etc/slotbench-apps
helpers=/usr/local/lib/slotbench-apps
policy=/etc/sudoers.d/$account
system=/etc/systemd/system
units=(animatica.socket animatica.service mechanaria.socket mechanaria.service slotbench-apps-tunnel.service)

refuse() { echo "Refusing installation: $1" >&2; exit 1; }
unused() { if [[ -e $1 || -L $1 ]]; then refuse "$1 exists"; fi; }
exec 9</opt
flock -n 9 || refuse 'installation in progress'
for name in "$account" animatica mechanaria slotbench-apps-tunnel; do
  if getent passwd "$name" >/dev/null || getent group "$name" >/dev/null; then refuse "$name exists"; fi
done
for path in "$helpers" "$policy" "$root" "$config"; do unused "$path"; done
paths=$(systemd-analyze unit-paths)
for unit in "${units[@]}"; do
  [[ $(systemctl show "$unit" -p LoadState --value) == not-found ]] || refuse "$unit exists"
  while read -r dir; do
    unused "$dir/$unit"
    unused "$dir/$unit.d"
    for link in "$dir"/*.{wants,requires}/"$unit"; do unused "$link"; done
  done <<< "$paths"
done
listeners=$(ss -H -ltn 'sport = :3200 or sport = :3201 or sport = :3202')
[[ -z $listeners ]] || refuse 'port in use'
version=$(tr -d '\r' < "$src/../../../../.nvmrc")
[[ $version == 24.19.0 && $("$node" --version) == "v$version" ]] || refuse 'wrong Node version'
for file in activate.py forced-command.sh app.service animatica.socket mechanaria.socket slotbench-apps-tunnel.service tunnel.yml; do
  [[ -s $src/$file && -f $src/$file && ! -L $src/$file ]] || refuse "missing or invalid $file"
done
public=$(cat -- "$1")
[[ $public =~ ^ssh-ed25519\ ([A-Za-z0-9+/=]+)(\ [^[:cntrl:]]*)?$ ]] || refuse 'invalid public key'
key="ssh-ed25519 ${BASH_REMATCH[1]}"
ssh-keygen -lf /dev/stdin <<< "$key" >/dev/null || refuse 'invalid public key'
rule="$account ALL=(root) NOPASSWD: $helpers/activate \"\""
visudo -cf - <<< "$rule"

created=()
rollback() {
  set +e
  rm -rf -- "${created[@]}"
  systemctl daemon-reload
}
trap rollback EXIT
trap '' HUP INT TERM
for dir in "$root" "$config" "$helpers"; do
  mkdir -m 0700 "$dir"
  created+=("$dir")
done
# A parent's default ACL overrides umask and would also reach future releases.
python3 -I - "$root" "$config" "$helpers" <<'PY'
import os, sys
for path in sys.argv[1:]:
    for acl in ("system.posix_acl_default", "system.posix_acl_access"):
        if acl in os.listxattr(path):
            os.removexattr(path, acl)
    os.chown(path, 0, 0)
    os.chmod(path, 0o755)
PY
install -d -o root -g root -m 0755 "$root"/{animatica,mechanaria}{,/releases} "$root"/node{,/bin} "$helpers/.ssh"
install -o root -g root -m 0755 "$node" "$root/node/bin/node"
[[ $("$root/node/bin/node" --version) == "v$version" ]] || refuse 'wrong Node copy'
install -o root -g root -m 0755 "$src/activate.py" "$helpers/activate"
install -o root -g root -m 0755 "$src/forced-command.sh" "$helpers/forced-command"
printf 'from="100.64.0.0/10",restrict,command="%s/forced-command" %s\n' "$helpers" "$key" \
  | install -o root -g root -m 0644 /dev/stdin "$helpers/.ssh/authorized_keys"
install -o root -g root -m 0644 "$src/tunnel.yml" "$config/tunnel.yml"
for unit in "${units[@]}"; do
  file=$unit
  if [[ $unit == animatica.service || $unit == mechanaria.service ]]; then file=app.service; fi
  install -o root -g root -m 0644 "$src/$file" "$config/$unit"
  ln -T "$config/$unit" "$system/$unit"
  created+=("$system/$unit")
  unlink "$config/$unit"
done
install -o root -g root -m 0440 /dev/stdin "$config/policy" <<< "$rule"
ln -T "$config/policy" "$policy"
created+=("$policy")
unlink "$config/policy"
systemctl daemon-reload
# Create the login last. No later command can fail and leave a usable account.
useradd --system --user-group --no-create-home --home-dir "$helpers" --shell /bin/sh "$account"
trap - EXIT HUP INT TERM
