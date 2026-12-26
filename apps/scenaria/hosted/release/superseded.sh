#!/usr/bin/env bash
# Says whether the live release is a later commit of this repository than the one to deploy. The
# newest commit on main may belong to another product, so it cannot answer that. A live commit that
# is unknown here, as before the first deploy from this repository, or cannot be read is no reason to
# skip: the receiver still refuses an older release. Needs the full history of main.
set -euo pipefail
[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ && $(git rev-parse --is-shallow-repository) == false ]]
answer=$(curl -fsS --max-time 10 --retry 3 -H 'Cache-Control: no-cache' "$PUBLIC_URL/healthz") || answer=
live=
[[ ! $answer =~ \"sha\":\"([0-9a-f]{40})\" ]] || live=${BASH_REMATCH[1]}
if [[ -z $live ]]; then
  echo "::warning::Cannot read the live commit from $PUBLIC_URL/healthz. The receiver decides."
elif [[ $live != "$GITHUB_SHA" ]] && git cat-file -e "$live^{commit}" 2>/dev/null &&
  git merge-base --is-ancestor "$GITHUB_SHA" "$live"; then
  echo "Skipping $GITHUB_SHA: the live commit $live is later."
  exit 0
fi
echo 'deploy=true' >> "$GITHUB_OUTPUT"
