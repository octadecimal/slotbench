# Slice 10: Measurement Rules

All thresholds are fixed by `docs/plans/animatica-foundation.md#slice-10-prove-motion-from-words` and are not modified.

1. **Valid clip rate (>= 95%, after at most one automatic repair)**
   - A raw model reply is parsed as JSON.
   - At most **one** automatic repair is permitted: either extracting JSON from surrounding prose/markdown fences, OR clamping out-of-range numeric fields (`at` in `[0,1]`, `strength` in `[0,2]`, `length > 0`, `hold >= 0`) and deduplicating/sorting keyframe times.
   - HTTP errors, request timeouts, length-truncated replies (`finish_reason === "length"`), and unknown bone IDs are recorded as failed answers and never retried.
   - The resulting clip must pass `readMotion` and `problems(doc)` from `@slotbench/motion` with zero problems.

2. **Differ visibly (>= 18 of 24 cases)**
   - Both clips are compared at the same 8 equally spaced moments (`t_k = k * maxDuration / 8`, `k = 0..7`) of the longer clip (capped at 4000 ms for looping clips) using `momentAt` and rasterized against the subject's real RGBA pixels to `192 x 192` frames.
   - Two frames differ visibly when at least `25.0%` of canvas pixels have mean channel difference `> 12 / 255` OR the mean absolute difference over active pixels is `>= 45 / 255`.
   - Calibration on `emerald-crown` (`hop`): `strength +5%` gives `13.55%` / `17.30` MAD (below threshold); `length +3%` gives `21.12%` / `32.78` MAD (below threshold); `hop vs idle_sway` gives `37.97%` / `69.40` MAD (above threshold). Single-bone rig sanity checks use `2.0%` / `4.0` MAD against rest.
   - Two versions differ visibly if at least one of those 8 moments differs visibly.
   - A case passes when all 6 pairs among its 4 versions differ visibly.

3. **Change requests (>= 27 of 30, and none changes another clip)**
   - The runner shows the model only the target clip and splices only that clip back into `baseDocument`, so other clips in `MotionDocument` cannot change by design (this is guaranteed by the runner, not a result of the model).
   - Every field of the target clip not listed in `allowedFields` must remain deeply equal.
   - Every expected directional/value check (both-ended numeric bounds, easing, loop state, and single-bone isolation via `bone-unchanged`) must pass.

4. **Warm and cold latency clocks (<= 60 s warm, <= 150 s cold)**
   - **Warm clock (60 s):** Starts immediately before sending request 1 of the 4-version batch (with the model already loaded on `llama-server`) and stops after all 4 replies are received, validated, and any single repair is completed.
   - **Cold clock (150 s):** Starts immediately after the preceding ComfyUI image job finishes (at `POST /free` to ComfyUI) and includes VRAM release, `POST /models/load`, and the full 4-version batch.

5. **Joint placement (beats Slice 3a shapes-only baseline)**
   - For each hand-marked joint, distance is Euclidean pixel distance divided by the subject's foreground bounding-box height (`dist / bbox.height`).
   - Because `placeJoints` returns 1 or 2 generic joints for an uncut picture, the baseline's error for a marked joint is the distance to its nearest baseline joint (`min_{b in baseline} dist(b, marked) / bbox.height`).

6. **Picture pair diff (>= 80% of all listed changes, <= 1 false change per pair)**
   - Token-overlap matching is used only as a hint.
   - Official scoring uses blind judgment of each model statement against both pictures (`right-listed`, `right-unlisted`, `false`) with a one-line reason. `right-unlisted` is reported separately and does not count as a false change.
   - Passes when `right-listed / totalListed >= 0.80` across all 12 pairs and every pair has at most 1 `false` statement.
