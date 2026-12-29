# Animatica Foundation Slice 11: Parts and Joints Trial

Reproducible TypeScript implementation for `animatica-foundation/11` ("Prove parts and joints").

## What is in this project

- `src/kinds.ts`: Single table of character kinds (`upright`, `bird`, `four-legs`) holding canonical parts, bones, joints, prompt names, required/optional flags, name normalization, and intentional overlap rules.
- `src/rigbuild.ts`: Clean strict-TypeScript port of `f11-rigbuild-2eaad4f0.mjs` (E105 + E112 + E125 + E129) with `FIXED_RIGBUILD_OPTIONS`.
- `src/verify-frozen.ts`: Standalone Windows command comparing `rigbuild.ts` against `C:\code\animatica-character-parts-2\frog-soft2` and `raccoon-soft2` (kept out of `vitest` so Linux CI tests use only in-code fixtures).
- `src/measurements.ts` & `src/gaps.ts`: Exact calculations for every row of the Slice 11 plan table (`rest-difference`, `unclaimed-pixels`, `parts-missed`, `left-right-swapped`, `wrong-part-share` along the 12 px marked **seam**, `gaps` via 5° `soft-joint` turns, `in-place` `< 5.0`, `joint-errors`, `corrections`) and `evaluateWholePicture`.
- `src/joints.ts`: Both ways to place joints — shapes-only (`placeJointsByShapes` with `FIXED_RIGBUILD_OPTIONS`) and Slice 10's `Qwen4-35B-A3B` via `llama.cpp` (`placeJointsByModel` with exact `buildJointsPrompt`, `jointsJsonSchema`, and 768×768 / 3,072-token settings).
- `src/refit.ts`: Plan's refit number (outline-rectangle aligned and unaligned visible-pixel symmetric difference), `moveJointsByOutlineRect` vs `placeJointsByModel`, `evaluateRefitBadness`, and `deriveRefitLimit`.
- `src/fixed-set.ts`: The 12 characters, styles, base seeds (`27120100 + number`), single-character `retryIndex` (`+100`), Stage A prompts, and Stage B job definitions (2 cutting poses from `finished.png` + 2 changed pictures from `finished.png` per character, outlines, `find-head`, `nohead`, `headonly`, optional `find-tail`, and Slice 9 `find-parts`).
- `src/runner.ts`, `src/card-turn.ts`, `src/comfy-requests.ts`, `src/result-io.ts`, & `src/cli.ts`: Single card runner (`runCardJobs`) split along natural boundaries (shared turn/lock/manifest, ComfyUI requests/recovery, unified parser/atomic writer, and CLI). Both ComfyUI and `llama-server` share output/GPU-turn locks, SIGINT/SIGTERM cleanup, 15-minute budget, stop-file/queue checks directly before submission (after uploads), verified marks gate, `--retry-failed`, and exit codes (`0` all done, `2` time-limit pause with remaining jobs, `1` errors/incomplete).
- `src/evaluate.ts`: Full Stage B evaluator starting every expected row at `"not measured"`, writing `evidence.json`, deriving `"complete"` strictly from the rows (`exitCode = 0` iff every row is measured; pass/fail reported separately in `allMeasuredPassed`).
- `src/marks.ts`: Unified marks reader (`readAndVerifyMarksFile`), 64 px labeled grid picture generator, Zod-validated hand-marks schema with SHA-256 seal, pose/time/kind/image verification, uninverted interior overlap-depth check (`<= 12 px`), and overlay renderer.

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

5. **Run Stage B (after Stage A is approved and `accepted.json` is written with `{ "<character>": { "try": 1 | 2, "sha256": "<hex>" } }` for each character):**

   - **Cutting pictures** (12 finished outlines + 24 cutting poses + 24 cutting outlines; stops before any part extraction so marks are made blind):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js cutting-pictures C:\code\animatica-parts-trial
     ```
   - **Changed pictures** (24 changed pictures + 24 outlines):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js changed-pictures C:\code\animatica-parts-trial
     ```
   - **Apply `absent.json` to marks** (adds `absent` entries from a notes file and re-seals only those files):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js apply-absent C:\code\animatica-parts-trial C:\code\animatica-parts-marks\absent.json
     ```
   - **Check hand-marks** (validate sealed `marks.json` across finished, cutting, and changed pictures via the single marks reader: JSON, seal, kind, pose path, checksum, timestamp, geometry, `absent` rules, and `<= 12 px` interior overlap depth):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js check-marks C:\code\animatica-parts-trial
     ```
   - **Paint missing held things or tails on their own** (6 single-try Kontext edits + 6 outlines in `separate-things/`, with its own manifest and `separate-things/review.html` side-by-side comparison):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js separate-things C:\code\animatica-parts-trial
     ```
   - **Place joints** (all 48 Slice 10 `Qwen4-35B-A3B` requests — 24 cutting poses + 24 changed pictures — through the shared card runner after verifying sealed marks):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js joints C:\code\animatica-parts-trial
     ```
   - **Extract parts** (`find-head`, `nohead`, `nohead-outline`, `headonly`, optional `find-tail`, and both Slice 9 `find-parts-names` / `find-parts-points` with foreground outline and full mask retention, gated by sealed marks):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js parts C:\code\animatica-parts-trial
     ```
   - **Evaluate** (measures all 12 characters, 24 cutting poses, 36 refit pairs, and both cohort refit limits, writing `evidence.json`; exits `0` only when every expected row is measured):
     ```powershell
     node apps/animatica/trials/parts/dist/cli.js evaluate C:\code\animatica-parts-trial
     ```
   - **Evaluate frozen frog & raccoon** (`C:\code\animatica-character-parts-2`):
     ```powershell
     node apps/animatica/trials/parts/dist/evaluate-frozen.js
     ```

   All GPU runner commands (`run-stage-a`, `cutting-pictures`, `changed-pictures`, `joints`, `parts`) share the same card runner and support `--reset-failures`, `--retry-failed`, `--card-stop <path>`, `--max-minutes <n>`, and `--character <id>`. The shared GPU turn lock is `~/scenaria-evidence/workspace-22/gpu-turn` on Desktop. Exit codes: `0` when all requested jobs completed, `2` when paused solely at the 15-minute limit with remaining jobs, and `1` for any failure, not-possible, skipped-failed, kept-aside, or invalid input.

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

## Results

Recorded in [docs/plans/evidence/animatica-foundation/parts-trial/RESULTS.md](../../../../docs/plans/evidence/animatica-foundation/parts-trial/RESULTS.md) (all 12 characters, 24 cutting pictures, 36 refit pairs, 322 completed manifest entries — 319 timed card jobs and 3 copied Stage A pictures — and side-by-side visual verdicts):

- **Cutting by itself:** `0 of 24` passed all measured checks across all three cutting ways (`0 of 16` upright vs. the `>= 12` rule; `0 of 4` birds; `0 of 4` four-legged animals). By eye, `0` work by themselves, `10` need a hand (`4` very close), and `14` don't work.
- **Head left behind in `nohead-1.png` (`10 of 24`):** Caught by eye; nine of the ten passed `in-place` (`1.34`–`3.92`), while `12-triceratops:cut-1` failed `in-place` at `17.92`. Comparing the head region between `pose-1.png` and `nohead-1.png` catches 9 of the 10 nearly unchanged heads (`96.1%–100.0%` within `24/255` RGB vs. `<= 53.9%` for the rest).
- **Proposed refit limit:** `2.67%` aligned outline difference when moving joints with the outline box (`8` good below, highest good `2.61%`, lowest bad `2.73%`, `12` good above stopped for a look; `0.80%` with Slice 10's model). "Still fit" means the moved joints open no new gap over 4 pixels at a joint where joints placed by hand on the new picture kept it closed. Where joints placed by hand leave a gap too, the gap doesn't count, even if it is somewhat larger. Decided on Dec 29, 2026: a person looks at every changed picture, also below the limit.
- **Omissions & separate things:** Held props omitted in `4 of 4` cutting pictures, tails omitted in `2 of 12`, `0 of 4` four-legged animals kept four-legged (`four-legs` cutting hint added). Separate one-try follow-up judged by eye: `2 of 4` props usable (`1` after one correction, `1` not), `1 of 2` tails usable.

## Known runner limits (recorded, not repaired)

1. A dependency check cut short by the 15-minute piece time limit is reported as `"host unavailable"` (`src/runner.ts:1337`).
2. Requests that never reached the model were asked again and do not count as a try.

## Notes on `rigbuild` (documented without changing rules)

1. `original` is passed through `makePart` (running `bleed` and `clean` on it) rather than just premultiplying/saving `Araw` directly.
2. `body-back` is still saved to `parts/body-back.png` even when `backEmpty` omits it from `rig.json`'s `parts` list.
3. `headonly` samples pixel `(10, 0)` (`P[30..32]`) assuming it is background.
4. `arms.length !== 2` is handled via `tryBuildRigFromDir` returning `{ ok: false, reason: "missing-arms", ... }` so measurements record the failure without throwing.
