# Animatica Foundation Slice 11: Parts and Joints Trial

Reproducible TypeScript implementation for `animatica-foundation/11` ("Prove parts and joints").

## What is in this project

- `src/rigbuild.ts`: Clean strict-TypeScript port of `f11-rigbuild-2eaad4f0.mjs` (E105 + E112 + E125 + E129) with `FIXED_RIGBUILD_OPTIONS`.
- `src/verify-frozen.ts`: Standalone Windows command comparing `rigbuild.ts` against `C:\code\animatica-character-parts-2\frog-soft2` and `raccoon-soft2` (kept out of `vitest` so Linux CI tests use only in-code fixtures).
- `src/measurements.ts` & `src/gaps.ts`: Exact calculations for every row of the Slice 11 plan table (`rest-difference`, `unclaimed-pixels`, `parts-missed`, `left-right-swapped`, `wrong-part-share` along the 12 px marked **seam**, `gaps` via 5° `soft-joint` turns, `in-place` `< 5.0`, `joint-errors`, `corrections`) and `evaluateWholePicture`.
- `src/joints.ts`: Both ways to place joints — shapes-only (`placeJointsByShapes` with `FIXED_RIGBUILD_OPTIONS`) and Slice 10's `Qwen4-35B-A3B` via `llama.cpp` (`placeJointsByModel` with exact `buildJointsPrompt`, `jointsJsonSchema`, and 768×768 / 3,072-token settings).
- `src/refit.ts`: Plan's refit number (outline-rectangle aligned and unaligned visible-pixel symmetric difference), `moveJointsByOutlineRect` vs `placeJointsByModel`, `evaluateRefitBadness`, and `deriveRefitLimit`.
- `src/fixed-set.ts`: The 12 characters, styles, base seeds (`27120100 + number`), single-character `retryIndex` (`+100`), Stage A prompts, and Stage B job definitions (2 cutting poses from `finished.png` + 2 changed pictures from `finished.png` per character, outlines, `find-head`, `nohead`, `headonly`, optional `find-tail`, and Slice 9 `find-parts`).
- `src/runner.ts` & `src/cli.ts`: Resumable runner using `@slotbench/image-host` (`defineImageHostJob`) and `@slotbench/pictures` (`buildFindPartsJob`), checking `card-stop.txt`, empty `/queue`, 15-minute piece budget, and missing inputs before each job.
- `src/marks.ts`: 64 px labeled grid picture generator, Zod-validated hand-marks schema with SHA-256 checksum, and overlay renderer.

## Running on Windows (Desktop)

1. **Setup** (in every PowerShell session before Nx commands):

   ```powershell
   $env:NX_WORKSPACE_DATA_DIRECTORY = 'node_modules/.nx-workspace-data'
   corepack pnpm install --frozen-lockfile
   corepack pnpm exec nx run animatica-parts-trial:build
   ```

2. **Verify against frozen `frog-soft2` and `raccoon-soft2` on Windows:**

   ```powershell
   node apps/animatica/trials/parts/dist/cli.js verify-frozen
   ```

   Recorded result on Strix (`C:\code\animatica-character-parts-2`): `frog-soft2` (5 parts, 2 swaps, `rigEqual: true, pixelEqual: true`) and `raccoon-soft2` (6 parts, 2 swaps, `rigEqual: true, pixelEqual: true`).

3. **Copy and verify the first three finished pictures** (output folder `C:\code\animatica-parts-trial`):

   ```powershell
   node apps/animatica/trials/parts/dist/cli.js copy-first-three C:\code\animatica-parts-trial
   ```

4. **Run Stage A (9 new finished pictures, ~15 minutes on Desktop GPU)** — only after the coordinator says `"your turn"` and ComfyUI (`http://127.0.0.1:8188`) is running with an empty queue:

   ```powershell
   node apps/animatica/trials/parts/dist/cli.js run-stage-a C:\code\animatica-parts-trial
   ```

   To retry one specific character (keeping `finished.png` on disk):

   ```powershell
   node apps/animatica/trials/parts/dist/cli.js run-stage-a C:\code\animatica-parts-trial 04-rabbit-cook 1
   ```

   If stopped via `C:\code\animatica-briefs\card-stop.txt` or the 15-minute piece limit, re-run the same command to resume from `C:\code\animatica-parts-trial\manifest.json`.

5. **Run Stage B (after Stage A is approved):**

   - **Cutting pictures** (24 cutting poses + outlines, `find-head`, `nohead`, `headonly`, optional `find-tail`):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js cutting-pictures C:\code\animatica-parts-trial
     ```
   - **Changed pictures** (24 changed pictures + outlines):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js changed-pictures C:\code\animatica-parts-trial
     ```
   - **Check hand-marks** (validate `marks.json` SHA-256, polygon geometry, and `<= 12 px` seam overlap, and render overlays):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js check-marks C:\code\animatica-parts-trial
     ```
   - **Place joints** (shapes-only and Slice 10 `Qwen4-35B-A3B` via `llama.cpp`):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js joints C:\code\animatica-parts-trial
     ```
   - **Extract parts** (Slice 9 `find-parts-names` + `find-parts-points`):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js parts C:\code\animatica-parts-trial
     ```
   - **Evaluate** (score all measurements, `gaps`, `in-place`, and refits):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js evaluate C:\code\animatica-parts-trial
     ```
   - **Evaluate frozen frog & raccoon** (`C:\code\animatica-character-parts-2`):
     ```powershell
     node apps/animatica/trials/parts/dist/evaluate-frozen.js
     ```

   All GPU runner commands (`run-stage-a`, `cutting-pictures`, `changed-pictures`, `parts`) support `--reset-failures` (to clear a 3-failure-in-a-row lock after coordinator inspection) and `--gpu-turn-dir <path>` (defaults to `C:\Users\dheye\scenaria-evidence\workspace-22\gpu-turn`).

## Final Measurement Rules (One Line Per Row)

- **The parts, put together, look like the picture (`rest-difference`):** Fewer than 2% of visible rest pixels may differ from the original by more than 24/255 in alpha or premultiplied RGB.
- **Every pixel belongs to a part (`unclaimed-pixels`):** Fewer than 2% of visible original pixels may be left out of every produced part.
- **Parts missed (`parts-missed`):** Zero required parts for the character kind may be missing (non-zero visible pixels; `body-back` `< 50` solid pixels is empty, `tail` is optional, and a held `prop` merges into its carrying arm).
- **Left and right swapped (`left-right-swapped`):** Must be `false` — the produced left/right limbs must match the marked left/right limbs better than their swapped counterparts.
- **Pixels on the wrong part (`wrong-part-share`):** Looks only at human-marked parts (`body-back` excluded), ignoring a 12 px band along marked seams and intentional neck/arm-cap overlap; `> 3%` or "no eligible pixels" flags for the visual look without failing by itself (seam overlap `> 12 px` is a marking error).
- **Are the parts right? (`parts-look`):** Requires a recorded visual verdict tied to the picture's SHA-256 checksum; otherwise reports `not looked at yet`.
- **Gaps when turned (`gaps`):** In 5° soft-joint turns, a **gap** is a connected empty space surrounded by the character where every pixel was visible at rest (`> 4 px` fails; its width `2 * maxDistToNonGap` is also reported); any other newly-empty pixels touching rest background (open or enclosed pose space) within a circle around the joint of radius equal to the part's width at the joint (arm cap / neck width) form a **notch** (biggest reported for the look, never fails by itself), and enclosed rest-background **pose space** is only reported.
- **No-head edit stayed in place (`in-place`):** Mean RGB/alpha shift of the unchanged body/arm core against `original` must be `< 5.0` (with at least 1 sampled pixel).
- **Joint distance from hand marks (`joint-errors`):** Distance from placed joints to hand-marked joints divided by character height is recorded (`< 5%` for refit matching).
- **Hand corrections needed (`corrections`):** Zero hand corrections allowed.

## What is left

- On Desktop (with GPU / ComfyUI): generate the 9 new finished pictures for characters 4–12 (about 15 minutes), build the Stage A preview page of the 12 finished pictures, and hand off for owner review before Stage B.
- Stage B: hand-mark the 12 finished pictures, 24 cutting poses, and 24 changed pictures; run both part/joint methods; and compute refits.
- Stage C: compile results and build the responsive review page.

## Notes on `rigbuild` (documented without changing rules)

1. `original` is passed through `makePart` (running `bleed` and `clean` on it) rather than just premultiplying/saving `Araw` directly.
2. `body-back` is still saved to `parts/body-back.png` even when `backEmpty` omits it from `rig.json`'s `parts` list.
3. `headonly` samples pixel `(10, 0)` (`P[30..32]`) assuming it is background.
4. `arms.length !== 2` is handled via `tryBuildRigFromDir` returning `{ ok: false, reason: "missing-arms", ... }` so measurements record the failure without throwing.
