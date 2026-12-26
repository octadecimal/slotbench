# Slotbench

Slotbench is a family of products for slot games. This repository holds:

| Product | What it is | Where |
| --- | --- | --- |
| [Emotiona](#emotiona) | A studio for exploring slot math. | [`apps/emotiona`](apps/emotiona), [`libs/emotiona`](libs/emotiona) |
| [Scenaria](#scenaria) | Prompt-driven scene creation and art direction for slot games. | [`apps/scenaria`](apps/scenaria), [`libs/scenaria`](libs/scenaria) |
| [Slotbench landing page](#slotbench-landing-page) | One page with an early-access signup. | [`apps/site`](apps/site) |
| [Shared interface library](#shared-interface-library) | Interface parts for the products, with a Storybook. | [`libs/shared/ui`](libs/shared/ui) |

[Animatica](apps/animatica), the animation tool, is in development.
Mechanaria, a slot game engine, is in development under its
[plan](docs/plans/mechanaria-engine.md).

Contributors and agents start with the [contributor instructions](AGENTS.md).

## Setup

### Prerequisites

Clone the repository and work from its root:

```sh
git clone https://github.com/octadecimal/slotbench.git
cd slotbench
```

Install Node.js 24.19.0 (see `.nvmrc`). Emotiona also needs
[rustup](https://rustup.rs/). On Windows with the default MSVC Rust toolchain,
install Visual Studio Build Tools with the Desktop development with C++ workload
and a Windows SDK. The first Cargo command selects the toolchain, rustfmt, and
Clippy from `rust-toolchain.toml`.

```sh
npm install --global corepack@0.35.0
corepack pnpm install --frozen-lockfile
```

Corepack selects the pinned pnpm version from `package.json`. Commit both
lockfiles when dependencies change.

### Workspace checks

Run `corepack pnpm check` for full-workspace checks. For faster local iteration
when working on frontend or targeted changes:

- `corepack pnpm check:studio` runs only Studio checks (`format`, `lint`,
  `typecheck`, `test`, `build`).
- `corepack pnpm check:emotiona` and `corepack pnpm check:site` run the checks of
  one product. CI runs them in separate jobs. The first also checks the package
  reader in `libs/shared/emotiona-consumer`, which ships in Studio.
- `corepack pnpm check:affected` runs checks for projects affected relative to
  `main` (`apps/emotiona/studio/` edits affect only `emotiona-studio`, while Rust
  or shared fixture edits affect their crate, the crates that use it and
  `emotiona-studio`).

Each crate is its own Nx project, so `corepack pnpm exec nx run emotiona-core:test`
tests one of them. Its `project.json` lists the crates it uses and the files it
reads outside its folder, and CI compares that with Cargo.

Nx reuses successful Rust (`format`, `lint`, `typecheck`) and Studio (`format`,
`lint`, `typecheck`, `test`) verdicts locally with the standard toolchain and
native compiler, including both Windows MSVC (`vswhere.exe`) and Windows GNU
(`gcc`, `ar`, `ld`) toolchains. Lint, typecheck, and Studio tests include the
shared JSON and text fixtures under `docs/` and
`libs/emotiona/contract/tests/fixtures/` in their inputs. Rust tests run each
time because they exercise host networking, filesystem permissions, and timing.
Builds (such as `emotiona-api:build` and `emotiona-studio:build`) produce artifacts
and also run each time.

Cargo configuration, local dotenv files, and custom Rust or native build
overrides can reference inputs outside the workspace. The cache gives those
invocations fresh keys. Use `--skip-nx-cache` when forwarding custom Cargo
arguments or verifying changes to local tools or dependencies. Run
`node --test scripts/ci/cargo-cache.test.mjs scripts/ci/studio-cache.test.mjs`
to check reuse and invalidation in isolated workspaces.

Local Studio browser E2E runs (`corepack pnpm exec nx run emotiona-studio:e2e`)
automatically reuse content-addressed `emotiona-api` and `inspect` release
binaries across worktrees when Rust inputs and the active toolchain match,
bypassing the cache whenever build-affecting environment overrides or custom
Cargo configuration files are present. Set `EMOTIONA_E2E_BIN_CACHE_DIR` to
override the cache directory, or disable reuse for a run with
`EMOTIONA_E2E_BIN_CACHE=false` or `--no-bin-cache`.

## Shared interface library

`@slotbench/ui` holds the colors, sizes, text styles and parts that the
products share. To see them in Storybook, at <http://localhost:6006>:

```sh
corepack pnpm exec nx run shared-ui:dev
```

Its [instructions](libs/shared/ui/AGENTS.md) say how to add a part or a theme.

## Emotiona

<img src="docs/emotiona/brand/wordmark.svg" alt="Emotiona" width="280">

A studio for exploring slot math.

### Run Studio

Studio needs a signed-in account, and accounts live in a data directory. Create
one once for local use, with the password `test`. In PowerShell:

```powershell
$env:EMOTIONA_DATA_DIR = (New-Item -ItemType Directory -Force target/local-data).FullName
"test" | cargo run --locked --release -p emotiona-api -- create-member me
```

Use `create-root` instead of `create-member` for the first, root account. The
directory holds `accounts.sqlite3`. It sits under `target`, which Git ignores and
`cargo clean` removes. Start the Rust service in the same terminal so it uses
the same `EMOTIONA_DATA_DIR`.

```sh
cargo run --locked --release -p emotiona-api
```

To chat with the owner's subscription as the root account, start the service with
the [chat worker](apps/emotiona/chat-worker/README.md) instead.

Once the service is listening, start Studio in the second.

```sh
corepack pnpm exec nx run emotiona-studio:dev --host 127.0.0.1 --port 5173
```

The service listens on `127.0.0.1:8080` by default. Vite forwards `/api`
requests to `http://127.0.0.1:8080`. For a separate worktree, choose unused
ports for both processes. For example, in PowerShell set
`$env:EMOTIONA_ADDR = "127.0.0.1:43132"` before starting Cargo and
`$env:EMOTIONA_API_ORIGIN = "http://127.0.0.1:43132"` before starting Vite.
Use the same API port in both settings and a different port for Studio.

On Windows, a running `emotiona-api.exe` locks its file, so the next
`cargo build` in that worktree fails while the service is up. For a preview you
rebuild, run a copy instead of using `cargo run` or a separate `--target-dir`.
Each new target directory holds another full build. In PowerShell:

```powershell
cargo build --locked --release -p emotiona-api
New-Item -ItemType Directory -Force target/preview | Out-Null
Copy-Item target/release/emotiona-api.exe target/preview/emotiona-api.exe
target/preview/emotiona-api.exe
```

Stop the copy before you remove the worktree. Windows cannot delete a running
executable, so removing the worktree fails partway.

Generation, optimization, export checks, and sampling share one pool of compute
threads. Set `EMOTIONA_COMPUTE_THREADS` to a number from 1 to 64 to size it. The
default is 1 thread on one core, 2 on two cores, and one fewer than the core count,
up to 16, on larger machines. Results are identical at every setting.

Open the local URL printed by Vite and sign in with the account you created.
Chromium and Firefox accept the secure session cookie on `http://127.0.0.1` and
`localhost`. For Safari, use an HTTPS URL.
Studio opens the Lines workspace. An old `/games/<id>` link opens that game's
Studio draft. A game saved only in the original Studio has none: it stays under
**Saved games**, where you can rename, duplicate, archive, restore or delete it.
Its stored data is kept and stays readable through the API.

To try the editable game-to-package workflow in Studio 1.x, choose **Start
Pocket Lines** or **Start Pocket Free Spins**. These are synthetic games. Save
the draft to reopen it after refresh. **Tour** starts the
live tour or a tour of the section on screen.
Review the game and its exact allocations in **Targets**, optionally compare a
candidate in **Optimize**, then continue to **Generate**. For Pocket Lines,
select **Standard**. For Pocket Free Spins, select **Custom** and set both seed
limits to 192 to keep the archive small. Start the
search to freeze the game and its payout plan. Pause and resume the same job from
its checkpoint. The signed-in account can reopen retained job results for 24
hours.

Select the run in **Generate → Saved results** and choose **Analyze selected
result** to inspect its Overview. For Pocket Free Spins, open **Features** and
select an entry to inspect the recorded event. To experiment on a separate
draft, name and fork a revision in **Saved history → Revisions**, then open **Parameter Sweep**
in Analyze. Pocket Free Spins has an independent **Cherry · 3 matches** award for
the sweep. The selected run keeps its original game and payout plan. Choose
**Review selected run for export** to carry that selection into Export.
Start with **Readiness** to review the checks, inspect files in **Package**, or
step through a retained round in **Round replay**. Choose Verified or Development
when eligible, then select **Verify and download**. The optional reports can be
omitted. The [consumer example](libs/emotiona/export/README.md) reopens the
downloaded archive.

## Scenaria

An artist turns a prompt into a slot game scene and arranges and repaints its
parts. The hosted instance is at [www.scenaria.app](https://www.scenaria.app).

To try it with sample data, sign in as `artist` with the password `test`:

```sh
corepack pnpm exec nx run scenaria:build
cd apps/scenaria
node --import tsx tests/home-preview.ts 4315
```

The [app's README](apps/scenaria/README.md) has its checks and other previews.

## Slotbench landing page

The page for https://slotbench.com. Its [README](apps/site/README.md) covers
running, checking and deploying it.

## Existing clones

For a clone made before this repository was renamed and reorganized:

1. Run `git remote set-url origin https://github.com/octadecimal/slotbench.git`.
   Linked worktrees share the setting. Old links redirect.
2. Bring a branch from before the move up to date with `git merge origin/main`,
   which follows renamed files. Then check for new files left in an old folder.
3. After pulling the move, run `corepack pnpm install`. Then delete what is left
   of `apps/studio`, `crates` and `packages`. Only ignored files, such as
   `node_modules` and `dist`, should remain there.
4. Use one clone per product. Folder names are free to choose.
5. Remove a leftover remote branch only after checking that its work has merged.

## License

Copyright © 2026 Dylan Heyes. The code in this repository is licensed under the
PolyForm Noncommercial License 1.0.0. See [LICENSE](LICENSE). The product names,
logos and brand artwork are reserved. See [NOTICE.md](NOTICE.md). Third-party
dependencies retain their own licenses. Commercial licensing is available
separately. For inquiries, contact the project maintainer through
[GitHub repository issues](https://github.com/octadecimal/slotbench/issues).
