# Slotbench contributor instructions

These rules apply to every product. Before changing a product, also read its instructions in the [repository map](#repository-map).

## Workflow

- Start development work with `upshot:upshot-start` and follow the workflow it selects.
- The root `package.json` `scripts.upshot` entry is the sole Upshot pin and must use a full 40-character commit SHA.
- Use the [planning index](docs/plans.md) to find active Upshot plans and build slices. To validate the plans, run `npm run upshot -- plans check` from the repository root.
- The [README](README.md) covers setup, workspace checks, and local startup.

## Repository map

| Product | Folders | Instructions |
| --- | --- | --- |
| Emotiona | `apps/emotiona`, `deploy`, `scripts/release`, `scripts/chat` | [Studio, deployment and promotion](apps/emotiona/AGENTS.md) |
| Emotiona | `libs/emotiona` and the Rust service in `apps/emotiona/api` | [Rust and math](libs/emotiona/AGENTS.md) |
| Mechanaria | `apps/mechanaria`, `libs/mechanaria` | [Engine, modules and games](libs/mechanaria/AGENTS.md) |
| Animatica and Mechanaria login pages | `libs/shared/hosted-app` | [Hosting, checks and deployment gates](libs/shared/hosted-app/README.md) |
| Shared interface library | `libs/shared/ui` | [Parts and themes](libs/shared/ui/AGENTS.md). A code change to `src/` or its `package.json` deploys Scenaria |
| Scenaria and Animatica | `libs/shared/image-host` | [Image host connection and background removal](libs/shared/image-host/README.md). A code change to it deploys Scenaria |
| Scenaria and Mechanaria | `libs/shared/scene` | [Shared scene format and rest drawing](libs/shared/scene/README.md). A code change to it deploys Scenaria |
| Scenaria | `apps/scenaria`, `libs/scenaria`, `docs/scenaria` | [App, checks and deployment](apps/scenaria/AGENTS.md), [libraries](libs/scenaria/AGENTS.md) |
| Animatica | `apps/animatica`, `libs/animatica` | [Animation tool and its approved mockups](apps/animatica/AGENTS.md) |
| Slotbench landing page | `apps/site` | [Landing page](apps/site/AGENTS.md) |
| Every product | `libs/shared/emotiona-consumer` | [Package reader](libs/shared/emotiona-consumer/README.md). It ships in Studio, so a change to it is an Emotiona version |
| Shared sign-in pages | `apps/login-pages` | [Animatica and Mechanaria sign-in pages](apps/login-pages/AGENTS.md) |
| Every product | `libs/shared/lint` | The lint rule for product boundaries |

`scripts/ci` serves the whole workspace. `docs/plans` holds the plans for every product.

## Product boundaries

- A product uses its own libraries and shared ones in `libs/shared`, never another product's.
- Every Nx project carries one `product:` tag. A test over Nx's project graph fails on a forbidden dependency.
- Outside Mechanaria, a project that ESLint checks adds `productBoundaries("<product>")` from `@slotbench/lint/product-boundaries` to its settings, and `libs/shared/lint` to its lint inputs. Mechanaria's libraries have their own table.

## Implementation

- Use Nx and pnpm through Corepack for the workspace. Use Cargo for Rust.
- Run project tasks through Nx, as in `corepack pnpm exec nx run <project>:<target>`, so they use the declared inputs and cache.
- Write frontend code and tests in TypeScript with `strict`, `noUncheckedIndexedAccess`, and `exactOptionalPropertyTypes`. Use type-aware linting and validate external inputs at trust boundaries before using them as application types.
- Do not use `any` or double assertions such as `as unknown as T`. Do not silence errors with suppression comments, disabled lint rules or `catch` blocks that hide a failure. A documented `@ts-expect-error` may test that a wrong type is rejected.
- Choose the smallest complete solution. Identify the constraints the change must satisfy and use the simplest design that makes the required behavior easy to predict. Within the scope of the change, keep or add complexity only when you can explain which constraint it serves.
- Clean as you go. When you touch a file and spot a small improvement to readability, correctness, or maintainability, make it if it fits the scope of the task and you can verify it alongside the main change.

## Approved mockups

An approved mockup is the visual specification for the change it covers.

- Match the approved revision's layout, spacing, sizes, colors, typography, icons, copy and interaction states at every width it shows. Copy its CSS values rather than reinterpreting them. Only its sample data and math are illustrative.
- Commit the approved revision with its plan as `docs/plans/mockups/<plan>/<slice-id>.html` and link it from the slice. It stays until the slice's own pull request, which the owner tests, replaces the slice with its summary.
- Before opening the pull request, capture the implementation and the mockup at the same widths and states, and include the pairs in the pull request. Fix every difference, or list each remaining one with its reason. Any visible deviation needs the owner's approval before merge.
- When a mockup conflicts with existing code or another plan, ask the owner instead of choosing silently.

## Referenced material

A plan, slice or brief can refer to mockups, evidence, records, linked plans and files by path. This holds for every product, on every machine, and for planners, coordinators, slice owners, workers and reviewers.

- Open everything that the work relies on before starting it.
- If something cannot be opened, or does not match its recorded checksum, stop. Name the exact path or link, the machine, and what it was needed for. Then wait for the owner or the coordinator. Never continue from memory, from the slice's text alone, from a file with a similar name or from an older revision.
- Put this rule in every handoff and brief. Work done without its referenced material fails its review, however it looks.
- Name material outside the repository by its absolute path, its machines and its SHA-256. Nothing synchronizes it. Whoever adds or changes it copies it to the other machine at the same path and records the new checksum in the same change.

## Verification

- Run `corepack pnpm check` before pushing implementation changes. It runs formatting, linting, type checking, tests, and a build.

## Local previews

- For UI or runtime changes, start a preview from the feature worktree with its own ports and isolated demo or test data. Check it before PR/CI, keep it running through CI, and check responsive changes at phone widths.
- Expose the preview over Tailscale so it is reachable over HTTPS from a phone or remote device.
- For UI review, share the live preview URLs (both the local URL and the Tailscale HTTPS URL as clickable Markdown links) and a short checklist with expected results. Capture screenshots or clips on request.
- Record the processes you start. Before stopping a process, verify that it belongs to your preview. Use its recorded PID or confirm that the listener on your preview port belongs to your worktree.
- For preview accounts, prefer `test` as both the username and password. When multiple accounts are needed, choose short usernames that describe each account's purpose and are easy to type and remember.
- Keep credentials, operator data, and local previews out of Git.

## Commits and pull requests

- Submit changes through pull requests. Do not push directly to `main`.
- Multiple slices may share a pull request when they need to be verified together and can be reverted together.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit subjects and squash-merge titles. Examples include `feat: add interactive timeline`, `fix: restore playback position`, and `docs: explain local setup`.
- Never attribute commits, pull requests, reviews, or comments to an AI model or provider. Omit `Co-Authored-By` trailers, generated footers, and AI names, signatures, and email addresses, including those added by tooling.
- Merge only after CI passes for the current PR head, the owner tests the change, and the owner explicitly approves the tested revision. Carry approval forward after a conflict-free base-only update only when the diff is unchanged and the base changes do not affect tested behavior. Record both the tested and green SHAs in the merge handoff.
- Before merging a change to Emotiona or `deploy/`, read [deployment and promotion](apps/emotiona/AGENTS.md#deployment-and-promotion). For Scenaria, read [its deployment](apps/scenaria/AGENTS.md#deployment).
