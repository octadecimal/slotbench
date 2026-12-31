# Emotiona instructions

The [root instructions](../../AGENTS.md) apply here too. For the Rust service in `api`, also follow the [Rust and math instructions](../../libs/emotiona/AGENTS.md).

## Studio

- [Studio](studio) is the web UI, and the [HTTP service](api) serves it.
- Follow the one-way [Studio module layers](studio/module-layers.mjs) when adding folders or cross-folder imports.
- Prefer React 19 with Tailwind CSS, shadcn/ui, Radix, Hookstate, TanStack Router, and React Joyride.
- Design and compose React components to minimize unnecessary re-renders. Keep state close to where it is used and scope subscriptions so updates only re-render the components that depend on them. Use memoization when profiling shows that it helps.

## Verification

- Before pushing Studio flow changes, run the affected browser specs with `corepack pnpm exec nx run emotiona-studio:e2e -- <spec>`. For changes under `deploy/`, run the relevant ShellCheck and shell tests listed in the [CI workflow](../../.github/workflows/ci.yml).
- Exercise the affected user paths in Studio. The [Studio design guide](../../docs/emotiona/studio-design/README.md) describes expected flows. For editing changes, check undo and redo where supported, and save and reopen if the game is persisted.

### Comparing screens

To show whether two commits of Studio look the same, run the screen comparison by hand. CI does not run it.

```sh
corepack pnpm exec nx run emotiona-studio:compare -- <base commit> <head commit>
```

- It builds both commits in temporary clones, opens every screen in [the list](studio/e2e/compare/screens.ts) in each, at 1440px and 390px wide, and compares the pictures byte for byte. Uncommitted changes are not compared.
- The pictures and `report.html` go to `.preview/compare/<run>` at the repository root, which Git ignores. Each screen that differs has one picture with the base, the head and their difference side by side.
- The command succeeds only for a full run with no difference. The script exits with 1 for a difference, 2 for a screen not reached, a missing or wrong picture or a failed build, and 3 for a partial run with no difference. Nx reports each of those as 1.
- Only what a screen shows by scrolling down is compared. Content scrolled out of view sideways, such as more section pills on a phone, is not.
- On a machine whose default Rust toolchain cannot build, set `RUSTUP_TOOLCHAIN` as for the browser tests.
- `--only=home,menu` runs only those screens. Such a run is partial and never a full pass.
- `--recheck <run folder>` judges the saved pictures of an earlier run again, without building.
- Add a screen as one entry in the list. Its server, account and data are new for every picture.
- The Rust server builds once when its inputs match and reuses the browser tests' binary cache. An uncached build takes several minutes.

## Local previews

- Start the Studio preview, and check both the UI and backend.
- Expose the frontend and its `/api` proxy, for example with `tailscale serve --bg http://127.0.0.1:<studio-port>`, or a worktree HTTPS port.
- Keep browser API requests relative to `/api` so Studio works on both local and relayed URLs. Set `EMOTIONA_ADDR` and `EMOTIONA_API_ORIGIN` to use the same worktree API port, as described in the [README](../../README.md#run-studio).

## Deployment and promotion

- Merge approval also authorizes automatic deployment through [CI on `main`](../../deploy/ci/README.md). Docs-only merges skip release and deployment.
- Before merging a PR that changes `deploy/vps/`, follow the [server setup runbook](../../deploy/vps/README.md#updating-the-server-setup) using the PR head.
- After a merge that changes Emotiona, promote it to production once dev runs that release, using the [promote skill](../../.agents/skills/promote/SKILL.md). The owner has given a standing request for this. Roll back production only when the owner asks.
