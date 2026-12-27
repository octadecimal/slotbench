# Product sign-in pages

The public pages for Animatica and Mechanaria live here. Each product serves its
own build through its own deployment. Both pages use one stylesheet, script and
Inter font. Each product owns its HTML, scene styles and favicon.

From the repository root:

```sh
corepack pnpm exec nx run login-pages:build
corepack pnpm exec nx run login-pages:preview --args="animatica 4392"
corepack pnpm exec nx run-many --projects=login-pages --targets=format,lint,typecheck,test,e2e
```

The preview serves the build from loopback. Substitute `mechanaria` and a free
port to preview the other page. Install Chromium once with
`corepack pnpm --filter @slotbench/login-pages exec playwright install --only-shell chromium`.

To compare with the approved designs, pass their folder to the local comparison
command. It checks both HTML checksums and writes approved, built and difference
images side by side to `.preview/compare/` in this project.

```sh
corepack pnpm exec nx run login-pages:compare --args="<approved-folder>"
```

## Hosting contract

Serve `dist/animatica/` at the root of `animatica.app` and `dist/mechanaria/` at the
root of `mechanaria.app`. Each directory contains `index.html`, `favicon.svg` and
content-hashed files under `assets/`. The local preview models the hosting
headers, including the content security policy and cache rules. Unknown paths
return 404 and methods other than GET and HEAD return 405.

Change `SIGN_IN_NOTICE` in [shared/page.ts](shared/page.ts) to update the
sign-in message. The form clears the password on activation and never sends form
data. Browsers and password managers can ignore `autocomplete="off"` and
extension-specific password-manager hints.
