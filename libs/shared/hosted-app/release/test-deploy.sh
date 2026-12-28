#!/usr/bin/env bash
# Synthetic key and SSH stub only.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export PATH="$tmp:$PATH" RUNNER_TEMP="$tmp" GITHUB_STEP_SUMMARY="$tmp/summary"
export APP=animatica
mkdir "$tmp/release"
printf 'fixture' > "$tmp/release/$APP.zip"
export ORDER=5 ARTIFACT=72 HOST=100.64.0.5
export GITHUB_SHA=0123456789abcdef0123456789abcdef01234567
export DIGEST=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
export DEPLOY_KNOWN_HOSTS="$HOST ssh-ed25519 fixture" DEPLOY_SSH_KEY=fixture
cat > "$tmp/ssh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
[[ $* == *"StrictHostKeyChecking=yes"* && $* == *"GlobalKnownHostsFile=/dev/null"* ]]
[[ $* == *"slotbench-apps-deploy@$HOST activate" ]]
[[ -z ${DEPLOY_SSH_KEY-} ]]
read -r header
[[ $header == "$APP $GITHUB_SHA $ORDER $ARTIFACT $DIGEST" ]]
[[ $(cat) == fixture ]]
echo "${STATUS:-activated} releases/${REPLY_ORDER:-$ORDER}-$GITHUB_SHA-${REPLY_ID:-$ARTIFACT}-${REPLY_DIGEST:-$DIGEST}"
STUB
chmod 755 "$tmp/ssh"
bash deploy.sh
grep -Fq "$GITHUB_SHA" "$tmp/summary"
if REPLY_ID=77 bash deploy.sh; then exit 1; fi
old_digest=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
STATUS=already-active REPLY_ID=77 REPLY_DIGEST="$old_digest" bash deploy.sh
tail -1 "$tmp/summary" | grep -Fq "Already active $GITHUB_SHA (artifact 77, SHA-256 $old_digest)"
if STATUS=already-active REPLY_ORDER=6 bash deploy.sh; then exit 1; fi
if STATUS=already-active REPLY_DIGEST="$old_digest" bash deploy.sh; then exit 1; fi
if STATUS=already-active REPLY_ID=bad bash deploy.sh; then exit 1; fi
if APP='../animatica' bash deploy.sh; then exit 1; fi
if ARTIFACT='' bash deploy.sh; then exit 1; fi
if DEPLOY_KNOWN_HOSTS='* ssh-ed25519 fixture' bash deploy.sh; then exit 1; fi

# The live release decides whether a commit is superseded.
(
  mkdir "$tmp/repo"
  release=$PWD
  cd "$tmp/repo"
  git init -q -b main
  for subject in one two; do
    git -c user.name=test -c user.email=test@invalid commit -q --allow-empty -m "$subject"
  done
  one=$(git rev-parse HEAD^)
  two=$(git rev-parse HEAD)
  cat > "$tmp/curl" <<'STUB'
#!/usr/bin/env bash
[[ $* == *' https://dev.example/healthz' ]] || exit 2
[[ -n $LIVE ]] || exit 22
printf '%s' "$LIVE"
STUB
  chmod 755 "$tmp/curl"
  export PUBLIC_URL=https://dev.example GITHUB_OUTPUT="$tmp/output"
  decide() {
    : > "$GITHUB_OUTPUT"
    GITHUB_SHA=$1 LIVE=$2 bash "$release/superseded.sh" > "$tmp/log"
    [[ $(<"$GITHUB_OUTPUT") == "$3" ]]
  }
  decide "$two" "{\"sha\":\"$one\"}" deploy=true
  decide "$two" "{\"sha\":\"$two\"}" deploy=true
  decide "$one" "{\"sha\":\"$two\"}" ''
  grep -Fq "the live commit $two is later" "$tmp/log"
  # An unknown commit, an answer without a commit, and no answer.
  decide "$one" '{"sha":"0123456789abcdef0123456789abcdef01234567"}' deploy=true
  for answer in '{}' '{"sha":"--help"}' '<html>' ''; do
    decide "$one" "$answer" deploy=true
    grep -Fq '::warning::Cannot read the live commit' "$tmp/log"
  done
  # A shallow checkout could not tell, so it fails instead.
  git clone -q --depth 1 "file://$PWD" "$tmp/shallow"
  cd "$tmp/shallow"
  if GITHUB_SHA=$two LIVE='{}' bash "$release/superseded.sh" > /dev/null; then exit 1; fi
)

status=0
SSH_ORIGINAL_COMMAND='activate force' sh ../server/forced-command.sh || status=$?
[[ $status == 126 ]]
if env -u GITHUB_ACTIONS -u RUNNER_ENVIRONMENT bash test-install.sh 2>"$tmp/install-err"; then exit 1; fi
grep -Fq 'Refusing to run installer test' "$tmp/install-err"
if GITHUB_ACTIONS=true RUNNER_ENVIRONMENT=self-hosted bash test-install.sh 2>"$tmp/install-err"; then exit 1; fi
grep -Fq 'Refusing to run installer test' "$tmp/install-err"
