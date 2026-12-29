# Slotbench landing page

The Slotbench home page and four product pages share an early-access signup. The site is a
Cloudflare Worker that serves the files in `site/` and one API route, and keeps
signups in a Cloudflare D1 database.

| Path | What it holds |
| --- | --- |
| `site/` | Published HTML, CSS, script, fonts, images and clips. |
| `scripts/pages.ts` | The shared markup and product list used to generate the HTML pages. |
| `scripts/calm-or-wild.ts` | The content for `/blog/same-96-percent-very-different-night` and its entry on `/blog`. |
| `site/calm-or-wild.js`, `site/calm-or-wild-games.js`, `site/calm-or-wild-art.js`, `site/calm-or-wild.css` | The calm-or-wild post’s interactive figures, games, canvas drawings and styles. |
| `scripts/belong.ts` | The content for `/blog/the-star-that-didnt-belong` and its entry on `/blog`. |
| `site/belong.js` | The belonging post’s three interactive figures. |
| `scripts/one-picture.ts` | The content for `/blog/one-picture-one-slot-game` and its entry on `/blog`. |
| `site/blog.js` | The two pictures in that post that come apart. Each one stays a still without it. |
| `scripts/breed.ts` | The content for `/blog/how-to-breed-a-slot-game` and its entry on `/blog`. |
| `site/breed.js`, `site/breed-games.js` | The breeding post’s interactive figures and the two games used in the race. |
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

The product URLs are `/emotiona`, `/scenaria`, `/animatica` and `/mechanaria`.
Cloudflare's [default HTML handling](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/)
serves the corresponding files and redirects their `.html` URLs to the clean
paths. The Vite dev server also serves the files directly at their `.html` URLs.

## Check it

From the repository root:

```sh
corepack pnpm check:site             # lint, types, API tests and build
corepack pnpm exec nx run site:e2e   # signup, navigation and carousel journeys in Chromium
```

The browser journeys use the site's own Playwright browsers. Install Chromium
once in `apps/site`:

```sh
corepack pnpm exec playwright install chromium
```

CI runs both in its `site` job. `corepack pnpm exec nx run site:compare` is a local
check of all five published pages against the approved mockup. It writes stills,
difference images and mid-move frames to `.preview/landing/`, which Git ignores.

For local Firefox and WebKit checks, install both with
`corepack pnpm exec playwright install firefox webkit` in `apps/site`.
Set `SLOTBENCH_LOCAL_BROWSERS=1`, then run
`corepack pnpm exec nx run site:e2e -- --project=firefox --project=webkit`
from the repository root.

After editing the shared markup or product list, regenerate the committed HTML
with `corepack pnpm exec nx run site:pages`. The site tests fail if any generated
page differs from its committed version.

## Recording clips

To re-record the carousel clips and posters from the public product sign-in
pages (requires `ffmpeg` on `PATH` or `FFMPEG` set to its path):

```sh
corepack pnpm exec nx run site:record -- --size phone --out site
```

Use `--product <id>` to record one product and `--size wide` for the wide set.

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
