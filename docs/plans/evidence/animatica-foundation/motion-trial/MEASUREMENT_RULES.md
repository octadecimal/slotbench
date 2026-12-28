# Slice 10: Measurement Rules

All thresholds are fixed by `docs/plans/animatica-foundation.md#slice-10-prove-motion-from-words` and are not modified.

1. **Valid clip rate (>= 95%, after at most one automatic repair)**
   - A raw model reply is parsed as JSON.
   - At most **one** automatic repair is permitted: either extracting JSON from surrounding prose/markdown fences, OR clamping out-of-range numeric fields (`at` in `[0,1]`, `strength` in `[0.1,2]`, `length` in `[300,10000]`, `hold` in `[0,3000]`) and deduplicating/sorting keyframe times.
   - In the `direct` schema, `loop` is required as either `{"start":0,"end":<ms>}` or `null`; normalizing `loop: null` to no loop before validation does not count as a repair.
   - HTTP errors, request timeouts, length-truncated replies (`finish_reason === "length"`), and unknown bone IDs are recorded as failed answers and never retried.
   - The resulting clip must pass `readMotion` and `problems(doc)` from `@slotbench/motion` with zero problems.
   - **Still clips:** Each valid movement clip is also drawn at 8 equally spaced moments (`384 -> 96` premultiplied RGBA) and compared to the rest pose. If `maxFloor = max(|A_k - rest| / subjectRestMass) < 0.020`, the clip is marked `still` and counted separately beside the valid count (it remains a valid clip and does not alter any plan threshold).
   - **Raw out-of-range fields:** Any clip whose raw `length`/`lengthMs` (`300..10000`), `hold`/`holdMs` (`0..3000`), `strength` (`0.1..2`), or `at` (`0..1`) was outside the allowed range before clamping is counted as repaired and records its raw out-of-range values.
   - **Loop mismatches:** Valid generated clips whose `loop` presence disagrees with whether the request asks for looping are counted separately for `direct` and `moves` beside the thresholds.
   - **Sequential version context:** Within each 4-version generation batch, versions 2, 3, and 4 receive the earlier valid versions of that same case and way (`moves` as compact JSON; `direct` as a short summary of length, hold, strength, easing, loop, and max offset/angle per track), both in full runs and when resuming mid-batch.
   - **Fixed-run temperatures:** `generate` runs at temperature `0.7` (because at `0.2` the 4 versions were too alike), while `change`, `joints`, and `pair-diff` run at temperature `0.2` (exact tasks need no variety), stored in `runs/fixed/<model>/generate` and `runs/fixed/<model>/exact` and joined when reading results.

2. **Differ visibly (>= 18 of 24 cases)**
   - Both clips are compared at the same 8 equally spaced moments (`t_k = k * maxDuration / 8`, `k = 0..7`) of the longer clip (capped at 4000 ms for looping clips) using `momentAt`.
   - Each moment is drawn at `384 x 384` with bilinear sampling and premultiplied alpha against the subject's real WebP RGBA pixels, then 4x4 box-averaged down to `96 x 96`.
   - Relative motion difference `R = sum(|A_k - B_k|) / (0.5 * sum(|A_k - rest| + |B_k - rest|))` across all 8 moments, and `maxFloor = max(|A_k - B_k| / subjectRestMass)` relative to the subject's own nonzero-alpha area at rest.
   - Two versions differ visibly when **`R >= 0.35`** AND **`maxFloor >= 0.020`**. Among the calibration cases that pass `maxFloor >= 0.020`, non-different cases have `R` up to `0.1819` (`0.182`) and different cases start at `0.4940` (`0.494`), so `0.35` sits at the midpoint.
   - **Calibration on 4 subjects (outside the fixed set):**

| Subject (bone) | Case | R | Floor | Differ? |
| --- | --- | ---: | ---: | --- |
| `gen-lantern` (`tassel`) | same clip | 0.0000 | 0.0000 | false |
| `gen-lantern` (`tassel`) | strength +5% | 0.0610 | 0.0032 | false |
| `gen-lantern` (`tassel`) | length +3% | 0.1694 | 0.0090 | false |
| `gen-lantern` (`tassel`) | another move | 1.2783 | 0.0600 | true |
| `gen-lantern` (`tassel`) | strength x1.6 | 0.5037 | 0.0311 | true |
| `gen-lantern` (`tassel`) | length x1.6 | 1.3949 | 0.0816 | true |
| `gen-lantern` (`tassel`) | opposite direction | 1.4418 | 0.3860 | true |
| `gen-lantern` (`tassel`) | another bone | 1.7099 | 0.3129 | true |
| `clockwork-owl` (`left_wing`) | same clip | 0.0000 | 0.0000 | false |
| `clockwork-owl` (`left_wing`) | strength +5% | 0.0634 | 0.0025 | false |
| `clockwork-owl` (`left_wing`) | length +3% | 0.4981 | 0.0161 | false |
| `clockwork-owl` (`left_wing`) | another move | 1.8344 | 0.2360 | true |
| `clockwork-owl` (`left_wing`) | strength x1.6 | 0.5159 | 0.0222 | true |
| `clockwork-owl` (`left_wing`) | length x1.6 | 1.7603 | 0.0472 | true |
| `clockwork-owl` (`left_wing`) | opposite direction | 1.4842 | 0.2895 | true |
| `clockwork-owl` (`left_wing`) | another bone | 1.9997 | 0.0760 | true |
| `emerald-crown` (`crown`) | same clip | 0.0000 | 0.0000 | false |
| `emerald-crown` (`crown`) | strength +5% | 0.0751 | 0.0161 | false |
| `emerald-crown` (`crown`) | length +3% | 0.1163 | 0.0238 | false |
| `emerald-crown` (`crown`) | another move | 1.1748 | 0.2565 | true |
| `emerald-crown` (`crown`) | strength x1.6 | 0.5962 | 0.1350 | true |
| `emerald-crown` (`crown`) | length x1.6 | 1.1401 | 0.1714 | true |
| `emerald-crown` (`crown`) | opposite direction | 1.2762 | 0.3343 | true |
| `emerald-crown` (`crown`) | another bone | 0.4940 | 0.0943 | true |
| `gen-palm` (`canopy`) | same clip | 0.0000 | 0.0000 | false |
| `gen-palm` (`canopy`) | strength +5% | 0.0633 | 0.0087 | false |
| `gen-palm` (`canopy`) | length +3% | 0.1819 | 0.0262 | false |
| `gen-palm` (`canopy`) | another move | 1.4193 | 0.2711 | true |
| `gen-palm` (`canopy`) | strength x1.6 | 0.5401 | 0.0867 | true |
| `gen-palm` (`canopy`) | length x1.6 | 1.3586 | 0.2016 | true |
| `gen-palm` (`canopy`) | opposite direction | 1.3992 | 0.3208 | true |
| `gen-palm` (`canopy`) | another bone | 1.2877 | 0.2245 | true |

   - A case passes when all 6 pairs among its 4 versions differ visibly.

3. **Change requests (>= 27 of 30, and none changes another clip)**
   - The runner shows the model only the target clip and splices only that clip back into `baseDocument`, so other clips in `MotionDocument` cannot change by design (this is guaranteed by the runner, not a result of the model).
   - Every field of the target clip not listed in `allowedFields` must remain deeply equal.
   - Every expected directional/value check (both-ended numeric bounds, easing, loop state, and single-bone isolation via `bone-unchanged`) must pass.
   - **Post-run correction (`loop: null`, Dec 28, 2026):** Decided **after reading the `Qwen3-VL-8B-Instruct` change results** (`chg-10` failed there) and **before `Qwen4-35B-A3B` results were known**; no model answers changed. Because the shared field guide instructed `"loop: ... otherwise null"` while `Clip.parse` in the change runner did not strip `loop: null`, the report scores every saved raw change answer both as-run and corrected (`loop: null` normalized to no loop), lists every differing answer, and uses the corrected count for the `27/30` threshold (`Qwen4-35B-A3B` reaches `27/30`, exactly the limit, only with this correction).

4. **Warm and cold latency clocks (<= 60 s warm, <= 150 s cold)**
   - Only complete batches of 4 versions (`batchSize === 4`) are timed for `batchWarmMs` and `batchColdMs`; incomplete resumed batches record `batchSize < 4` and omit batch clock fields.
   - Both the `60 s` warm threshold and `150 s` cold threshold are evaluated on the **median** across full batches, with the slowest batch (`max`) and the share over the line reported beside the median. (Decided by the coordinator at 3:48 a.m. PT / 11:48 UTC as the first fixed run started and before any answer, noted only in the private build log with no commit from then; implemented at 12:07 UTC in `18761d55` after `8B`. Until then the code used the maximum.)
   - **Warm clock (60 s):** Starts immediately before sending request 1 of the 4-version batch (with the model already loaded on `llama-server`) and stops after all 4 replies are received, validated, and any single repair is completed.
   - **Cold clock (150 s):** Starts immediately after the preceding ComfyUI image job (`flux1-dev-fp8.safetensors`, `256 x 256` pixels, `4` steps — small because the clock measures the VRAM handoff and model change-over, not the picture) finishes (at `POST /free` to ComfyUI), waits for `nvidia-smi` memory used to drop below `3,500 MiB`, and includes `llama-server` startup and the full 4-version batch. Model SHA-256 hashing is pre-computed in a separate command and cached before any card turn so it never reads the model file during a cold measurement; Stage B records both warm-page-cache reloads and cold-cache loads after ComfyUI eviction.

5. **Joint placement (beats Slice 3a shapes-only baseline)**
   - For each hand-marked joint, distance is Euclidean pixel distance divided by the subject's foreground bounding-box height (`dist / bbox.height`).
   - Because `placeJoints` returns 1 or 2 generic joints for an uncut picture, the baseline's error for a marked joint is the distance to its nearest baseline joint (`min_{b in baseline} dist(b, marked) / bbox.height`).

6. **Picture pair diff (>= 80% of all listed changes, <= 1 false change per pair)**
   - Token-overlap matching is used only as a hint.
   - Official scoring uses blind judgment of each model statement against both pictures (`right-listed`, `right-unlisted`, `false`) with a one-line reason. `right-unlisted` is reported separately and does not count as a false change.
   - **Distinct listed-change recall (Dec 28, 2026):** Decided at about `12:24 UTC`, after the models' statements had been read, before any verdict, and before `Qwen4-35B-A3B`'s motion run ended at `12:51 UTC`; no model's answers change. Each `PairJudgment` statement carries `covers: number[]` (1-based indices into `listedChanges`, non-empty iff `verdict === "right-listed"`, rejected if outside `1..listedChanges.length`). Recall is the union of `covers` per pair across all 31 listed changes; missing or repeated pairs are rejected rather than skipped.
   - Passes when `right-listed / totalListed >= 0.80` across all 12 pairs and every pair has at most 1 `false` statement.
