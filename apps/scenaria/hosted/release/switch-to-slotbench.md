# Switch deployments to this repository

The owner's steps for checklists A and B of [Scenaria's move](../../../../docs/plans/scenaria-move.md#owner-checklist).
Only the owner takes them. The site stays up throughout. Replace every `<...>` on your own machine, and
keep the values out of files, chats and pull requests.

Run the `gh` commands in PowerShell or a shell on your computer. The server steps are in one script,
[`switch.py`](switch.py):

- It prints before and after each step which release is linked and which one the site answers with.
- It checks first. If it stops, it says why, and then either `Nothing changed.` or what it had changed
  by then. In that case run `check` before you go on.
- You can repeat each step. Each one waits for an activation that is under way.
- It needs no backup. The two receivers differ in one word, and it knows both by their SHA-256.

A rehearsal on a disposable server runs the marked commands exactly as they are here.

## A. Before the freeze

Nothing here changes the live site. To undo it, delete the environment and the identity, and run `undo`
as described [below](#going-back).

### 1. The environment

```sh
gh api -X PUT repos/octadecimal/slotbench/environments/scenaria-dev -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"
gh api -X POST repos/octadecimal/slotbench/environments/scenaria-dev/deployment-branch-policies -f name=main -f type=branch
```

Expect one branch policy, `main`, under **Settings > Environments > scenaria-dev**. Leave Emotiona's
`dev` and `production` alone.

### 2. The Tailscale identity

1. Read the start of the subject. Expect `use_default` and `use_immutable_subject` to be `true`.
   Change nothing there.

   ```sh
   gh api repos/octadecimal/slotbench/actions/oidc/customization/sub
   ```

2. In the Tailscale console, create a federated identity for GitHub's issuer with these values:

   | Field | Value |
   | --- | --- |
   | Subject | `<sub_claim_prefix>:environment:scenaria-dev` |
   | Custom claim `ref` | `refs/heads/main` |
   | Tag | `tag:scenaria-dev-deploy`, as today |
   | Scope | The same as the old identity |

3. Save it, reopen it, and check the subject and the claim. The console has discarded a changed
   subject before.

### 3. The deploy key

1. On your computer, make a key without a passphrase in a private folder. Use Git Bash or another
   POSIX shell, because PowerShell's versions pass the empty passphrase differently:

   ```sh
   ssh-keygen -t ed25519 -N '' -C scenaria-dev-deploy -f "<private folder>/scenaria-dev-deploy"
   ssh-keygen -y -P '' -f "<private folder>/scenaria-dev-deploy"
   ```

   Expect the second command to print the public key.

2. In the same shell, get the reviewed script from the pull request's head, which the build names with
   the script's SHA-256:

   ```sh
   gh api -H "Accept: application/vnd.github.raw" "repos/octadecimal/slotbench/contents/apps/scenaria/hosted/release/switch.py?ref=<head>" > switch.py
   sha256sum switch.py
   ```

3. On the server, make a folder with `sudo install -d -m 0700 /root/scenaria-switch`. Copy `switch.py`
   and `scenaria-dev-deploy.pub` into it, the second one as `key.pub`. Never copy the private key.
   Compare the script's SHA-256 there with `sudo sha256sum /root/scenaria-switch/switch.py`.

4. Keep a second administrator session open. Look first, then add the key:

<!-- rehearsed: check -->
```sh
sudo python3 -I -B /root/scenaria-switch/switch.py check
```

<!-- rehearsed: add-key -->
```sh
sudo python3 -I -B /root/scenaria-switch/switch.py add-key /root/scenaria-switch/key.pub
```

   Expect `Keys that can deploy: old, new`.

5. Check that an administrator can still sign in, in a new session.

6. Try the new key from a computer that may reach the server's SSH port over the tailnet. An empty
   request changes nothing:

   ```sh
   ssh -n -i "<private folder>/scenaria-dev-deploy" -o IdentitiesOnly=yes "scenaria-dev-deploy@<server's Tailscale IP>" activate
   ```

   Expect `ValueError: invalid activation request`. `Permission denied` means that the key is wrong.

### 4. The variables and the key

```sh
gh variable get SCENARIA_DEV_DEPLOY_HOST --repo octadecimal/scenaria --env dev
gh variable get SCENARIA_DEV_DEPLOY_KNOWN_HOSTS --repo octadecimal/scenaria --env dev
gh variable set SCENARIA_DEV_DEPLOY_HOST --repo octadecimal/slotbench --env scenaria-dev --body "<the first value>"
gh variable set SCENARIA_DEV_DEPLOY_KNOWN_HOSTS --repo octadecimal/slotbench --env scenaria-dev --body "<the second value>"
gh variable set TS_OIDC_CLIENT_ID --repo octadecimal/slotbench --env scenaria-dev --body "<the new identity's client ID>"
gh variable set TS_OIDC_AUDIENCE --repo octadecimal/slotbench --env scenaria-dev --body "<the new identity's audience>"
```

Set the private key in a POSIX shell, such as Git Bash, so that its line endings stay as they are:

```sh
gh secret set SCENARIA_DEV_DEPLOY_SSH_KEY --repo octadecimal/slotbench --env scenaria-dev < "<private folder>/scenaria-dev-deploy"
```

Then check:

```sh
gh variable list --repo octadecimal/slotbench --env scenaria-dev
gh secret list --repo octadecimal/slotbench --env scenaria-dev
gh variable list --repo octadecimal/slotbench
```

Expect four variables and one secret in the environment. `SCENARIA_DEV_DEPLOY_ENABLED` must not be in
the last list yet.

## B. During the freeze

Start when the build says that the final import is green and every comparison passes. It names two
commits: the old one, which www.scenaria.app runs now, and the pull request's final head.

### 1. Turn off the old deploys

First run `check` on the server again, as in A.3, while everything is still on. Go on only if it ends
without `Stopped:`. If the receiver is not one that the script knows, see
[below](#the-receiver-is-not-a-known-one).

```sh
gh variable set SCENARIA_DEV_DEPLOY_ENABLED --repo octadecimal/scenaria --body false
gh api --paginate "repos/octadecimal/scenaria/actions/workflows/plans.yml/runs?branch=master&per_page=100" --jq '.workflow_runs[] | select(.conclusion == null) | .html_url'
```

The second command lists every run that has not finished, however old. A job that has started does not
read the switch again, so wait until the list is empty.

### 2. Install the receiver

If the build names another SHA-256 for `switch.py` than in A.3, copy the new one first. On the server,
with the old commit in full:

<!-- rehearsed: install -->
```sh
sudo python3 -I -B /root/scenaria-switch/switch.py install <old commit>
```

Expect `The receiver accepts releases of octadecimal/slotbench` and the old release, now recorded, to
go back to. If it stopped, fix the cause and repeat it, or [go back](#going-back).

### 3. Turn on deploys here

```sh
gh variable set SCENARIA_DEV_DEPLOY_ENABLED --repo octadecimal/slotbench --body true
```

Nothing deploys until the move merges.

### 4. After the first deploy: take out the old key

Do this as soon as www.scenaria.app reports the merged commit. Until then, the old repository's key could
still send a release. On the server, with the merged commit in full:

<!-- rehearsed: finish -->
```sh
sudo python3 -I -B /root/scenaria-switch/switch.py finish <merged commit>
```

Expect `Keys that can deploy: new`. Keep the folder on the server until you are sure that you will not go
back.

## Going back

`check` says what is live and which way applies. It changes nothing.

### The old release is still live

This applies at every point before the first deploy from here succeeds, also when `install` stopped.

1. Turn off deploys here, if you turned them on:

   ```sh
   gh variable set SCENARIA_DEV_DEPLOY_ENABLED --repo octadecimal/slotbench --body false
   ```

2. List every run on `main` that has not finished, and wait until none of them can still deploy
   Scenaria:

   ```sh
   gh api --paginate "repos/octadecimal/slotbench/actions/workflows/ci.yml/runs?branch=main&per_page=100" --jq '.workflow_runs[] | select(.conclusion == null) | .html_url'
   ```

   Cancel a run with `gh run cancel <run> --repo octadecimal/slotbench` only if you cannot wait. That
   also stops Emotiona's deploy in the same run, and the server still finishes an activation that has
   begun.

3. On the server:

<!-- rehearsed: undo -->
```sh
sudo python3 -I -B /root/scenaria-switch/switch.py undo
```

   It waits for an activation that is under way. It makes sure that the old site answers, starts it again
   if it doesn't, and only then puts the old receiver and only the old key back. Go on only after
   `undo: done.` If the old site does not start, it says so and leaves the receiver and the keys alone.

4. Turn on the old deploys:

   ```sh
   gh variable set SCENARIA_DEV_DEPLOY_ENABLED --repo octadecimal/scenaria --body true
   ```

5. If the move has merged, revert it here with a pull request: use **Revert** on the merged one. Until
   that merges, leave the switch from step 1 off.

Before you try the switch again, repeat A.3 from step 4: `undo` takes the new key out.

### A release from here is live

Normally, go back by reverting a change here, which deploys like any other. The server refuses the old
repository's releases, because their order is lower.

In an emergency, the server can go back to the release that `install` recorded. It keeps that one until
the second deploy from here. Follow steps 1 and 2 above first, or the next deploy replaces it. Then, on
the server:

<!-- rehearsed: point-back -->
```sh
sudo python3 -I -B /root/scenaria-switch/switch.py point-back
```

If the old release does not start, it links the newer one again and says so. If the step itself was cut
off, run it again: it still knows both. To deploy from the old repository again, continue with steps 3
to 5 above. That also puts the old key back.

### The receiver is not a known one

Every step stops with `the installed receiver is neither of the two reviewed ones`. Someone or something
changed a program that runs as root, so first find out what and why. Follow this section too if `check`
shows a linked release from octadecimal/slotbench, but a receiver that accepts octadecimal/scenaria.

1. On your computer, get the receiver that belongs there. Until `install` has run, that is the old one, at
   the commit that www.scenaria.app runs:

   ```sh
   gh api -H "Accept: application/vnd.github.raw" "repos/octadecimal/scenaria/contents/apps/hosted/release/activate.py?ref=<old commit>" > activate.py
   sha256sum activate.py
   ```

   Expect `29085c3a0f4669187fc6ea153fc80b020e745f66857b28fd11b58fc9021e651a`. After `install`, also while a
   release from here is live, it is the new one, from
   `repos/octadecimal/slotbench/contents/apps/scenaria/hosted/release/activate.py?ref=<head>`. Expect
   `21ea86a201be71cb04896a95d9b9c7e0623afd00d5e28137a1d7e19376f851c9`.

2. Copy it to the server as `/root/scenaria-switch/activate.py`, and look at the difference:

   ```sh
   sudo diff /usr/local/lib/scenaria-dev/activate /root/scenaria-switch/activate.py
   ```

3. **If you cannot explain the difference, stop here.** Leave the deploys of both repositories off, and
   treat the server as changed by someone else. The site itself keeps running.

4. If you can, put the right one back. The script works out itself which one belongs there. It refuses any
   other file and names the right one. It keeps an unknown receiver as `unknown-receiver-…` in the same
   folder:

<!-- rehearsed: repair -->
```sh
sudo python3 -I -B /root/scenaria-switch/switch.py repair /root/scenaria-switch/activate.py
```

   Then go on where you were, or [go back](#going-back).
