# Scenaria instructions

The [root instructions](../../AGENTS.md) apply here too. The app's libraries are in [`libs/scenaria`](../../libs/scenaria/AGENTS.md).

Read the [design brief](../../docs/scenaria/design/README.md) for the product decisions,
first milestone, mockups, and feasibility findings. Start planning work at the
[planning index](../../docs/plans.md), then read the relevant plans and their
dependencies.

Use `scenaria` in every new name. The product's earlier name remains only where
the [rename plan](../../docs/plans/scenaria-rename.md#scope) lists an exception, such
as history, redirects and reading old recovery points.

## Backward compatibility

Avoid backward compatibility by default while Scenaria is in early development.
Update callers and tests together when changing a contract. Do not add or retain
legacy code paths, shims, or migrations solely to support earlier test builds.
If you’re unsure whether compatibility is needed, ask the owner before proceeding.
Deleting user data requires separate authorization.

## Changing generation defaults

Use successful feasibility studies as baselines for the behavior they
demonstrated. Distinguish recommendations from approved decisions. For
example, [Moonlit Cove](../../docs/scenaria/design/README.md#d10--decomposition-evidence)
generated the background and movable layers without concept pixels. It
showed that moving props revealed intact scenery. The composition still
differed from the concept after manual adjustments.

Before replacing a validated approach, compare the original method and
the alternative on the same scenes with the same acceptance criteria.
Record the inputs, manual steps, results and trade-offs in the relevant
plan. Update the design decision and its rationale before changing the
production default. Keep engineering results separate from artist acceptance.

## Checks

The app and its libraries are one TypeScript program. Its commands run in
`apps/scenaria`, and paths in its tests, tools and guides start there.

- `corepack pnpm check --projects=scenaria` runs lint, type checks, unit tests and the build.
- `corepack pnpm exec nx run scenaria:e2e` runs the browser tests on that build. Install
  their Chromium once with `corepack pnpm exec playwright install --only-shell chromium`.
- CI balances eight browser parts by duration and gives the full tour playlist its own part.
  Refresh `scripts/ci/scenaria-browser-times.json` from a green CI run's Playwright logs
  using seconds, the per-file mean for tests under 12 seconds, and individual times for
  tests at or above 12 seconds.
- `node apps/scenaria/tools/check-mockups.mjs` checks the links to Scenaria's mockups, their
  inline resources and their JavaScript syntax. CI runs it for every change, documents
  included. Keep mockups self-contained using synthetic data. Record only
  owner-approved states as accepted, and identify exploratory states as such.
- Use synthetic fixtures in CI.

## Deployment

- Merge approval also authorizes the automatic deployment to www.scenaria.app. A push to
  `main` deploys only if it changes a file in `apps/scenaria`, `libs/scenaria`,
  `libs/shared/image-host`, `libs/shared/scene`, `libs/shared/ui/src` or `libs/shared/ui/package.json` that is not a document. The [release guide](hosted/release/README.md)
  explains it.
- The server refuses a release that changes the database's migrations. Such a change needs
  a [maintenance window](hosted/release/README.md#changing-the-database-contract) with the owner.
- The worker runs from its own copy, which no deployment replaces.
