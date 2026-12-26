#!/usr/bin/env bash
# Runs only on the disposable GitHub-hosted Linux runner.
set -euo pipefail

if [[ ${GITHUB_ACTIONS-} != true || ${RUNNER_ENVIRONMENT-} != github-hosted || $(uname -s) != Linux ]]; then
  echo 'Refusing to run installer test outside the disposable GitHub-hosted runner' >&2
  exit 1
fi

if [[ $EUID != 0 ]]; then
  exec sudo -n --preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT bash "$(realpath "$0")" "$@"
fi

account=scenaria-dev-deploy
helpers=/usr/local/lib/scenaria-dev
root=/opt/scenaria-dev
policy=/etc/sudoers.d/scenaria-dev-deploy
src=$(dirname "$(realpath "$0")")

# Refuse to touch a machine that already has any target identity or path.
if getent passwd "$account" >/dev/null || getent group "$account" >/dev/null; then
  echo "Refusing to run installer test: $account already exists" >&2
  exit 1
fi
for existing in "$helpers" "$policy" "$root"; do
  if [[ -e $existing || -L $existing ]]; then
    echo "Refusing to run installer test: $existing already exists" >&2
    exit 1
  fi
done

tmp=$(mktemp -d)
cleanup_install() {
  rm -rf "$policy" "$helpers" "$root"
  if getent passwd "$account" >/dev/null; then
    userdel "$account"
  fi
  if getent group "$account" >/dev/null; then
    groupdel "$account"
  fi
}
cleanup_all() {
  cleanup_install
  rm -rf "$tmp"
}
trap cleanup_all EXIT

ssh-keygen -q -t ed25519 -N '' -C 'synthetic-deploy-test' -f "$tmp/key"
ssh-keygen -q -t ed25519 -N '' -C 'second-synthetic-key' -f "$tmp/key2"
key_body=$(awk '{print $1 " " $2}' "$tmp/key.pub")

snapshot_state() {
  printf 'passwd:%s\n' "$(getent passwd "$account" || true)"
  printf 'group:%s\n' "$(getent group "$account" || true)"
  for target in "$helpers" "$policy" "$root"; do
    if [[ -L $target ]]; then
      printf 'link:%s->%s\n' "$target" "$(readlink "$target")"
    elif [[ -e $target ]]; then
      find "$target" -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' entry; do
        if [[ -L $entry ]]; then
          printf 'entry:%s:%s->%s\n' "$entry" "$(stat -c '%u:%g:%a:%F' "$entry")" "$(readlink "$entry")"
        elif [[ -f $entry ]]; then
          printf 'entry:%s:%s:%s\n' "$entry" "$(stat -c '%u:%g:%a:%F' "$entry")" "$(sha256sum "$entry" | awk '{print $1}')"
        else
          printf 'entry:%s:%s\n' "$entry" "$(stat -c '%u:%g:%a:%F' "$entry")"
        fi
      done
    else
      printf 'absent:%s\n' "$target"
    fi
  done
}

expect_refusal_unchanged() {
  local label=$1
  local key_file=${2:-$tmp/key.pub}
  local before after err
  before=$(snapshot_state)
  err=$tmp/err
  if bash "$src/install.sh" "$key_file" 2>"$err"; then
    echo "Expected install.sh to refuse ($label)" >&2
    exit 1
  fi
  grep -Fq 'Refusing' "$err" || {
    echo "Expected refusal message ($label), got:" >&2
    cat "$err" >&2
    exit 1
  }
  after=$(snapshot_state)
  if [[ $before != "$after" ]]; then
    echo "State changed on refused install ($label)" >&2
    diff -u <(printf '%s\n' "$before") <(printf '%s\n' "$after") >&2 || true
    exit 1
  fi
}

# 1. Clean install from scratch.
bash "$src/install.sh" "$tmp/key.pub"
[[ $(stat -c '%u:%a' "$root") == 0:755 ]]
[[ $(stat -c '%u:%a' "$root/releases") == 0:755 ]]
[[ $(stat -c '%u:%a' "$helpers") == 0:755 ]]
[[ $(stat -c '%u:%a' "$helpers/.ssh") == 0:755 ]]
[[ $(stat -c '%u:%a' "$helpers/activate") == 0:755 ]]
[[ $(stat -c '%u:%a' "$helpers/forced-command") == 0:755 ]]
[[ $(stat -c '%u:%a' "$helpers/.ssh/authorized_keys") == 0:644 ]]
[[ $(stat -c '%u:%a' "$helpers/sudoers") == 0:440 ]]
[[ $(stat -c '%u:%a' "$policy") == 0:440 ]]
cmp -s "$src/activate.py" "$helpers/activate"
cmp -s "$src/forced-command.sh" "$helpers/forced-command"
expected_auth=$(printf 'from="100.64.0.0/10",restrict,command="%s/forced-command" %s' "$helpers" "$key_body")
[[ $(<"$helpers/.ssh/authorized_keys") == "$expected_auth" ]]
expected_sudoers=$(printf '%s ALL=(root) NOPASSWD: %s/activate ""' "$account" "$helpers")
[[ $(<"$policy") == "$expected_sudoers" ]]
cmp -s "$helpers/sudoers" "$policy"
visudo -cf "$policy" >/dev/null
passwd_entry=$(getent passwd "$account")
[[ $passwd_entry == *":$helpers:/bin/sh" ]]
getent group "$account" >/dev/null
sudo_list=$(sudo -l -U "$account")
[[ $sudo_list == *"(root) NOPASSWD: $helpers/activate \"\""* ]]

# Re-running against a completed install refuses with nothing changed.
expect_refusal_unchanged 'already installed' "$tmp/key2.pub"

# Clean install also succeeds when /opt/scenaria-dev already exists as 0:755.
cleanup_install
install -d -m 0755 "$root"
install -d -m 0755 "$root/node/bin"
printf 'pinned-node\n' > "$root/node/bin/node"
bash "$src/install.sh" "$tmp/key.pub"
[[ $(<"$root/node/bin/node") == 'pinned-node' ]]
[[ -d $root/releases && -f $policy ]]

# 2. Refusal for existing account (without matching group).
cleanup_install
useradd --system --no-user-group --gid nogroup --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$account"
expect_refusal_unchanged 'existing account'

# 3. Refusal for existing group (without matching account).
cleanup_install
groupadd --system "$account"
expect_refusal_unchanged 'existing group'

# 4. Refusal for existing helper directory.
cleanup_install
install -d -m 0755 "$helpers"
printf 'keep-helper\n' > "$helpers/sentinel"
expect_refusal_unchanged 'existing helper directory'

# 5. Refusal for existing sudo policy.
cleanup_install
printf '# keep-policy\n' | install -m 0440 /dev/stdin "$policy"
expect_refusal_unchanged 'existing sudo policy'

# 6. Refusal for existing release tree.
cleanup_install
install -d -m 0755 "$root" "$root/releases"
printf 'keep-release\n' > "$root/releases/sentinel"
expect_refusal_unchanged 'existing release tree'

# 7. Refusal for existing current link (including a dangling symlink).
cleanup_install
install -d -m 0755 "$root"
ln -s releases/existing "$root/current"
expect_refusal_unchanged 'existing current link'

echo 'Installer clean install and refusal checks passed.'
