# Slotbench landing page

One page with an early-access signup, for https://slotbench.com. It is a
Cloudflare Worker that serves the files in `site/` and one API route, and keeps
signups in a Cloudflare D1 database.

| Path | What it holds |
| --- | --- |
| `site/` | The page, published as it is: HTML, CSS, script, fonts and images. |
| `src/` | The Worker. `signup.ts` handles `POST /api/signup`. |
| `migrations/` | The database schema. |
| `cloudflare.config.ts`, `database.ts` | The Worker's settings, and the database id they use. |
| `docs/design/` | The approved [design](docs/design/README.md) the page has to match. |
| `brand/` | The marks. See its [README](brand/README.md). |

A signup stores the email address and the time, and nothing else.

## Run it locally

Install the workspace as the [root README](../../README.md#prerequisites) says.
The site needs neither Rust nor a Cloudflare account. From the repository root:

```sh
corepack pnpm exec nx run site:dev
```

This prepares a local database and prints the page's address. Signups go into
that database, in `apps/site/.cloudflare/`, which Git ignores.

## Check it

From the repository root:

```sh
corepack pnpm check:site             # lint, types, API tests and build
corepack pnpm exec nx run site:e2e   # the signup journey in Chromium
```

The signup journey needs the site's own Chromium. Install it once, in `apps/site`:

```sh
corepack pnpm exec playwright install chromium
```

CI runs both in its `site` job. `corepack pnpm exec nx run site:compare` is a local
check of the built page against the approved mockup. It writes screenshots and
difference images to `.preview/landing/build/`, which Git ignores.

## Deploying

Merging does not deploy, and CI has no Cloudflare credentials. The agent who
delivered the change or the owner deploys from `apps/site` on an up-to-date
`main`, using the machine's existing Cloudflare sign-in.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm exec cf deploy
```

If a change adds a migration, apply it before deploying:

```sh
corepack pnpm exec cf d1 migrations apply 8817125c-5c1d-4049-b7f1-f6934050a73d
```

After deploying, open [slotbench.com](https://slotbench.com/) and confirm it
serves the new page. Leave the live signup form untouched.
