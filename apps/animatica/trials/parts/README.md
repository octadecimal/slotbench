# Animatica Foundation Slice 11: Parts and Joints Trial

Reproducible TypeScript implementation for `animatica-foundation/11` ("Prove parts and joints").

## What is in this project

- `src/rigbuild.ts`: Clean strict-TypeScript port of `f11-rigbuild-2eaad4f0.mjs` (E105 + E112 + E125 + E129), verified pixel-for-pixel and `rig.json`-for-`rig.json` against `C:\code\animatica-character-parts-2\frog-soft2` and `raccoon-soft2`.
- `src/measurements.ts`: Exact calculations for the Slice 11 plan table (`partsMissed`, `leftRightSwapped`, `wrongPartShare` outside the 12 px marked seam band with 3% look flag, `correctionCount`, `jointErrors` as a share of character height, `isBodyBackEmpty`, `measureInPlaceDiff`).
- `src/joints.ts`: Both ways to place joints — shapes-only (`placeJointsByShapes`) and Slice 10's `Qwen4-35B-A3B` via `llama.cpp` (`placeJointsByModel`).
- `src/refit.ts`: Refit number (`computeRefitNumber`) and `refitCharacterRig` delegating to `@slotbench/motion/build`'s `refitRig`.
- `src/fixed-set.ts`: The 12 characters, styles, base seeds (`27120100 + number`), retry step (`+100`), Stage A prompts, and Stage B job definitions.
- `src/runner.ts` & `src/cli.ts`: Resumable runner for Stages A and B. Never starts automatically on import, checks `C:\code\animatica-briefs\card-stop.txt` before each job, checks ComfyUI `/queue` is empty before submitting, and copies/verifies the first three finished pictures from `C:\code\animatica-trial\evidence`.
- `src/marks.ts`: 64 px labeled grid picture generator, Zod-validated hand-marks schema with SHA-256 checksum, and overlay renderer.

## Running on Windows (Desktop)

1. **Setup** (in every PowerShell session before Nx commands):

   ```powershell
   $env:NX_WORKSPACE_DATA_DIRECTORY = 'node_modules/.nx-workspace-data'
   corepack pnpm install --frozen-lockfile
   corepack pnpm exec nx run animatica-parts-trial:build
   ```

2. **Copy and verify the first three finished pictures** (output folder `C:\code\animatica-parts-trial`):

   ```powershell
   node apps/animatica/trials/parts/dist/cli.js copy-first-three C:\code\animatica-parts-trial
   ```

3. **Run Stage A (9 new finished pictures, ~15 minutes on Desktop GPU)** — only after the owner says `"your turn"` and ComfyUI (`http://127.0.0.1:8188`) is running with an empty queue:

   ```powershell
   node apps/animatica/trials/parts/dist/cli.js run-stage-a C:\code\animatica-parts-trial
   ```

   If stopped via `C:\code\animatica-briefs\card-stop.txt`, re-run the same command after removing `card-stop.txt` to resume from `C:\code\animatica-parts-trial\manifest.json`.

4. **Run Stage B (24 changed pictures + 24 cutting poses)** — only after Stage A is approved:
   ```powershell
   node apps/animatica/trials/parts/dist/cli.js run-stage-b C:\code\animatica-parts-trial
   ```

## What is left

- On Desktop (with GPU / ComfyUI): generate the 9 new finished pictures for characters 4–12 (about 15 minutes), build the Stage A preview page of the 12 finished pictures, and hand off for owner review before Stage B.
- Stage B: hand-mark the 24 cutting poses and 24 changed pictures, run both part/joint methods, and compute refits.
- Stage C: compile results and build the responsive review page.

## Notes on `rigbuild` (documented without changing rules)

1. `original` is passed through `makePart` (running `bleed` and `clean` on it) rather than just premultiplying/saving `Araw` directly.
2. `body-back` is still saved to `parts/body-back.png` even when `backEmpty` omits it from `rig.json`'s `parts` list.
3. `headonly` samples pixel `(10, 0)` (`P[30..32]`) assuming it is background.
4. `arms.length !== 2` throws an error instead of returning a structured failure for birds or four-legged characters (to be handled in Stage B when both ways of finding parts are evaluated).
