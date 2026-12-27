# Landing page instructions

The [root instructions](../../AGENTS.md) apply here too. The [README](README.md)
covers setup, checks and deployment.

- Work only against the local database. Never read, copy or change the live
  signups, and never submit to the live form.
- After a change to the page or Worker merges, the agent that delivered it
  deploys from an up-to-date `main` as the README describes, then checks the
  live page. Merging alone does not deploy, and CI has no Cloudflare credential.
  Use the machine's existing Cloudflare sign-in. If it is missing or expired,
  ask the owner to sign in. Never create tokens or store credentials.
- Keep the Worker name, domain, database and existing migrations as they are.
  `test/settings.test.ts` pins them. Add a new migration instead of editing one.
- Keep account details out of this public repository: names, email addresses, IDs,
  dashboard links and the settings made in Cloudflare.
- The pages in `site/` are published as they are, with no bundling. Run
  `corepack pnpm exec nx run site:pages` after editing the page generator. Match the
  [approved design](docs/design/README.md).
- The site has its own versions of Vite, Playwright and typescript-eslint. The
  `vite@…>esbuild` override in `pnpm-workspace.yaml` names Studio's Vite version
  and keeps the site's esbuild away from it. Change both together.
