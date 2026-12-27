# Hosting Animatica and Mechanaria

These public pages sign nobody in. Each process reads its own page and assets once.
The [hosting plan](../../../docs/plans/animatica-mechanaria-hosting.md#the-login-pages-online)
defines what ships. A non-document change to `apps/login-pages/` or
`libs/shared/hosted-app/src/` ships both apps. A push with no usable base also
ships both. CI, installer and unit edits alone only rehearse a release.
The receiver and units never update themselves.

## Local checks

From the repository root, use Node 24.19.0. The preview listens on loopback and
reports a zero SHA when given a build folder. Run the two previews in separate
terminals and stop each with Ctrl+C.

```sh
corepack pnpm check --projects=hosted-app,login-pages
corepack pnpm exec nx run login-pages:build
node libs/shared/hosted-app/src/server.ts 4400 apps/login-pages/dist/animatica
node libs/shared/hosted-app/src/server.ts 4401 apps/login-pages/dist/mechanaria
```

The Linux checks use synthetic data and no credentials.

```sh
python3 -B libs/shared/hosted-app/release/test_release.py
bash libs/shared/hosted-app/release/test-deploy.sh
shellcheck libs/shared/hosted-app/{release,server}/*.sh
```

Only the disposable GitHub runner runs `test-install.sh`. It installs from a
reviewed tree with a trusted Node folder, checks both apps under systemd,
breaks one release and checks the rollback, then uses the removal lines below.

## Release contract

`hosted_release` runs the browser tests and packages the builds in two ZIPs.
Each ZIP holds one app, the TypeScript server, `REVISION` and `PROVENANCE.json`.
The latter binds the app, repository, commit, reachable commit count and Node
version. Fixed file order, timestamps and modes keep the ZIP independent of
the workflow attempt. CI stores both in one artifact only on a qualifying
push to main. Each `deploy_hosted` job uses that artifact ID and its own digest
and queue. The job checks the public commit for a newer release before joining
the tailnet. Missing DNS is expected before gate 6.

The dedicated key can only send `activate`. The first line contains the app,
commit, order, artifact ID and ZIP SHA-256, separated by spaces. A newline and
the ZIP follow. The authenticated publisher is trusted to supply the tested
build. The receiver checks the digest and provenance and stages ordinary
files under a per-app lock. It rejects older or conflicting releases.
Retrying the active commit leaves the installed bytes alone. It restarts an
unhealthy service, verifies the commit, then ensures the service is enabled.
If the receiver stops after moving a release into place but before switching,
it safely rejects a retry with `release already exists`. Re-run all jobs with
`gh run rerun <run ID>` to get a new artifact ID. Re-running only the failed
jobs reuses the old ID and fails again.

The receiver switches `/opt/slotbench-apps/<app>/current` atomically and checks
the exact commit at the loopback health endpoint for up to 25 seconds. A
successful first activation enables the service at boot. Failure restores
and checks the previous release or stops the first one. Only the current and
previous managed releases remain. For a failed rollback, stop deployments,
inspect the link and `journalctl -u <app>`. Revert a healthy but unwanted change
on main. There is no application data to restore.

## Runbook

Replace every `<...>` on your own machine, and keep the values out of files, chats and pull requests. `<server>` is the server's SSH name for an administrator. Use Git Bash. Each gate needs the owner's separate approval.

**Proof that the others are untouched.** Run this before and after gates 1, 2 and 5. `MainPID` and `NRestarts` must be the same both times. Hold merges meanwhile, because a normal deployment changes them too.

```sh
ssh <server> 'free -m; df -h /opt; systemctl show emotiona emotiona-dev scenaria-dev-api scenaria-dev-worker scenaria-tunnel cloudflared folkstead -p Id -p ActiveState -p MainPID -p NRestarts'
```

### Gate 1: The server

1. Make the deploy key on your computer. If the file exists, stop. Do not overwrite it:

   ```sh
   ssh-keygen -t ed25519 -N '' -C slotbench-apps-deploy -f "<private folder>/slotbench-apps-deploy"
   ```

2. Keep a second administrator session open. From a checkout, copy the reviewed files and install:

   ```sh
   d=$(ssh <server> 'mktemp -d') &&
     git archive <reviewed commit> .nvmrc libs/shared/hosted-app/server | ssh <server> "tar -x -C '$d'" &&
     scp "<private folder>/slotbench-apps-deploy.pub" "<server>:$d/deploy.pub" &&
     ssh -t <server> "cd '$d/libs/shared/hosted-app/server' && sudo bash ./install.sh '$d/deploy.pub'; rc=\$?; rm -rf '$d'; exit \$rc"
   ```

- **Check:** a new administrator session still opens. The first command must show passwords off and no `AllowUsers` or `AllowGroups`. The second must show one command without arguments. The third must answer `invalid activation request`:

  ```sh
  ssh -t <server> "sudo sshd -T -C user=slotbench-apps-deploy,host=localhost,addr=<server's Tailscale IP> | grep -Ei '^(allow|deny|authorizedkeysfile|passwordauth|kbdinteractive)'"
  ssh -t <server> 'sudo -l -U slotbench-apps-deploy'
  ssh -n -i "<private folder>/slotbench-apps-deploy" -o IdentitiesOnly=yes "slotbench-apps-deploy@<server's Tailscale IP>" activate
  ```

- **Way back:** [the removal lines](#take-an-app-offline-or-remove-everything).

### Gate 2: The tunnel

1. On your computer. The sign-in asks for a domain, and either one will do. If it says that a certificate exists already, go on:

   ```sh
   cloudflared tunnel login
   cloudflared tunnel create slotbench-apps
   ```

   The second command prints the tunnel's ID and the path of its credentials file.

2. Send only that file, never `cert.pem`. It goes straight to a file that only root reads:

   ```sh
   ssh <server> 'sudo install -m 0600 /dev/stdin /etc/slotbench-apps/tunnel.json' < "<credentials file>" &&
     ssh <server> "sudo sed -i 's/TUNNEL_ID/<tunnel ID>/' /etc/slotbench-apps/tunnel.yml && sudo systemctl enable --now slotbench-apps-tunnel.service"
   ```

   This step is for a first installation. To use another tunnel later, delete `/etc/slotbench-apps/tunnel.json` before you send the new file, put the new ID in place of the old one in `tunnel.yml`, and restart `slotbench-apps-tunnel.service`.

- **Check:** `ssh <server> 'curl -fsS http://127.0.0.1:3202/ready'` answers with status 200.
- **Way back:** `sudo systemctl disable --now slotbench-apps-tunnel.service` on the server, then `cloudflared tunnel delete slotbench-apps` on your computer.

### Gate 3: Tailscale

The access policy stays as it is. `tag:ci` already [reaches only the server's SSH port](../../../deploy/ci/README.md#2-add-the-ci-rule), and this job has its own SSH key and user.

1. Read `sub_claim_prefix`, and change nothing there:

   ```sh
   gh api repos/octadecimal/slotbench/actions/oidc/customization/sub
   ```

2. In the admin console, open **Access controls** and look only: `tag:ci` appears in one grant, to the server on `tcp:22`, and no wider rule covers it. If that is not so, stop.
3. Under **Settings > Trust credentials**, create a federated identity for GitHub's issuer. Subject: `<sub_claim_prefix>:environment:slotbench-apps`. Custom claim `ref`: `refs/heads/main`. Scope: `auth_keys`, write. Tag: `tag:ci`.
4. Save it, open it again, and check the subject and the claim. The console has dropped a changed subject before.

- **Way back:** delete the identity.

### Gate 4: GitHub

```sh
repo=octadecimal/slotbench
gh api -X PUT repos/$repo/environments/slotbench-apps -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"
gh api -X POST repos/$repo/environments/slotbench-apps/deployment-branch-policies -f name=main -f type=branch
gh variable set TS_OIDC_CLIENT_ID --repo $repo --env slotbench-apps --body "<the identity's client ID>"
gh variable set TS_OIDC_AUDIENCE --repo $repo --env slotbench-apps --body "<the identity's audience>"
gh variable set DEPLOY_HOST --repo $repo --env slotbench-apps --body "<server's Tailscale IP>"
gh variable set DEPLOY_KNOWN_HOSTS --repo $repo --env slotbench-apps --body "<server's Tailscale IP> ssh-ed25519 <the server's public host key>"
gh secret set DEPLOY_SSH_KEY --repo $repo --env slotbench-apps < "<private folder>/slotbench-apps-deploy"
```

- The host key is the one that Scenaria's environment has: `gh variable get SCENARIA_DEV_DEPLOY_KNOWN_HOSTS --repo octadecimal/slotbench --env scenaria-dev`.
- **Check:** `gh variable list` and `gh secret list` with `--env slotbench-apps` show four variables and one secret. **Settings > Environments** shows `main` as the only branch, and the other environments are as before.
- **Way back:** `gh api -X DELETE repos/octadecimal/slotbench/environments/slotbench-apps`.

### Gate 5: Switch deployment on

```sh
gh variable set SLOTBENCH_APPS_DEPLOY_ENABLED --repo octadecimal/slotbench --body true
```

Then merge Slice 2. That run sends the first release. If it was merged before, run all jobs of its `main` run again, with `gh run rerun <run ID>`.

- **Check:** both deploy jobs are green, and both apps answer with the commit on the server:

  ```sh
  ssh <server> 'curl -fsS http://127.0.0.1:3200/healthz; curl -fsS http://127.0.0.1:3201/healthz'
  ```

- **Way back:** [take the apps offline](#take-an-app-offline-or-remove-everything).

### Gate 6: The domains

Do this for `mechanaria.app` and then for `animatica.app`, here called `<name>`. Read the name twice. Do not use `cloudflared tunnel route dns`. Its sign-in belongs to one domain, and could write one app's record into the other's domain. Steps 1 and 2 can come early. The records come last, so that nobody sees an error page.

1. In the Cloudflare dashboard, **Rules > Redirect Rules**, template **Redirect from WWW to root**, status 301, keep the query string.
2. **SSL/TLS > Edge Certificates**: turn on **Always Use HTTPS**.
3. **DNS > Records**: expect no record for `@` or `www`. If there is one, stop.
4. Add two `CNAME` records, both **Proxied**: `@` to `<tunnel ID>.cfargotunnel.com`, and `www` to `<name>`.

- **Check:** the page opens on a computer and a phone. `https://<name>/healthz` shows the commit. Each of the last two answers with 301 and `https://<name>/x?y=1`. A new certificate can take a while:

  ```sh
  curl -fsS 'https://<name>/healthz'
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'https://www.<name>/x?y=1'
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' 'http://<name>/x?y=1'
  ```

- **Then read the memory in use:**

  ```sh
  ssh <server> 'systemctl show mechanaria animatica slotbench-apps-tunnel -p Id -p MemoryCurrent -p MemoryPeak'
  ```

- **Way back:** delete the two records and the rule. **Always Use HTTPS** can stay on.

### Take an app offline, or remove everything

- **Send nothing new:** `gh variable delete SLOTBENCH_APPS_DEPLOY_ENABLED --repo octadecimal/slotbench`
- **One app offline:** `ssh -t <server> 'sudo systemctl stop mechanaria.socket mechanaria.service'`. The way back is `start` with the same names.
- **Both offline:** `ssh -t <server> 'sudo systemctl stop slotbench-apps-tunnel.service'`
- **Remove everything.** Delete the switch and the domains' records first. Then, on the server:

  ```sh
  sudo systemctl disable --now slotbench-apps-tunnel.service mechanaria.socket mechanaria.service animatica.socket animatica.service
  sudo rm -f /etc/sudoers.d/slotbench-apps-deploy /etc/systemd/system/{slotbench-apps-tunnel.service,mechanaria.socket,mechanaria.service,animatica.socket,animatica.service}
  sudo systemctl daemon-reload
  sudo userdel slotbench-apps-deploy
  sudo rm -rf /opt/slotbench-apps /etc/slotbench-apps /usr/local/lib/slotbench-apps
  ```

  Afterwards undo gates 2, 3 and 4.
