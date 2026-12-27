#!/usr/bin/env bash
# Called only by the protected deployment job. Never source files from the archive.
set -euo pipefail
umask 077
[[ $APP == animatica || $APP == mechanaria ]]
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ && $DIGEST =~ ^[0-9a-f]{64}$ ]]
for value in "$ORDER" "$ARTIFACT"; do
  [[ $value =~ ^[1-9][0-9]{0,19}$ ]]
done
[[ $HOST =~ ^100\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ $DEPLOY_KNOWN_HOSTS == "$HOST ssh-ed25519 "* && ${DEPLOY_KNOWN_HOSTS#"$HOST ssh-ed25519 "} =~ ^[A-Za-z0-9+/=]+$ ]]
[[ -n $DEPLOY_SSH_KEY ]]
tmp=$(mktemp -d)
trap 'rm -f "$tmp/key" "$tmp/host"; rmdir "$tmp"' EXIT
printf '%s\n' "$DEPLOY_SSH_KEY" > "$tmp/key"
unset DEPLOY_SSH_KEY
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$tmp/host"
# Allow 180s to receive and check the ZIP, three 60s systemctl calls,
# two 25s health checks, SSH setup and cleanup, including failed rollback.
reply=$(
  {
    printf '%s %s %s %s %s\n' "$APP" "$GITHUB_SHA" "$ORDER" "$ARTIFACT" "$DIGEST"
    cat "$RUNNER_TEMP/release/$APP.zip"
  } | timeout --kill-after=10s 540 ssh -F /dev/null -T -i "$tmp/key" -o BatchMode=yes -o IdentitiesOnly=yes \
    -o IdentityAgent=none -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/host" \
    -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519 -o UpdateHostKeys=no \
    -o ForwardAgent=no -o ClearAllForwardings=yes -o ConnectTimeout=20 \
    "slotbench-apps-deploy@$HOST" activate
)
if [[ $reply == "activated releases/$ORDER-$GITHUB_SHA-$ARTIFACT-$DIGEST" ]]; then
  result=Activated
  active_id=$ARTIFACT
  active_digest=$DIGEST
else
  pattern="^already-active releases/$ORDER-$GITHUB_SHA-([1-9][0-9]{0,19})-([0-9a-f]{64})$"
  [[ $reply =~ $pattern ]]
  result="Already active"
  active_id=${BASH_REMATCH[1]}
  active_digest=${BASH_REMATCH[2]}
  [[ $active_id != "$ARTIFACT" || $active_digest == "$DIGEST" ]]
fi
printf '%s %s (artifact %s, SHA-256 %s)\n' "$result" "$GITHUB_SHA" "$active_id" "$active_digest" \
  | tee -a "$GITHUB_STEP_SUMMARY"
