# Slice 10: Measurement Rules

All thresholds are fixed by `docs/plans/animatica-foundation.md#slice-10-prove-motion-from-words` and are not modified.

1. **Valid clip rate (>= 95%, after at most one automatic repair)**
   - A raw model reply is parsed as JSON.
   - At most **one** automatic repair is permitted: either extracting JSON from surrounding prose/markdown fences, OR clamping out-of-range numeric fields (`at` in `[0,1]`, `strength` in `[0,2]`, `length > 0`, `hold >= 0`) and deduplicating/sorting keyframe times.
   - The resulting clip must pass `readMotion` and `problems(doc)` from `@slotbench/motion` with zero problems.

2. **Differ visibly (>= 18 of 24 cases)**
   - Each of the 4 generated versions for a case is sampled at 8 equally spaced times across its duration (capped at 4000 ms for looping clips) using `momentAt` and rasterized to `192 x 192` RGBA frames.
   - Two frames differ visibly when at least `1.0%` of pixels have mean channel difference `> 12 / 255` OR the mean absolute difference over active pixels is `>= 6 / 255`.
   - Two versions differ visibly if at least one of their 8 sampled frames differs visibly.
   - A case passes when all 6 pairs among its 4 versions differ visibly.

3. **Change requests (>= 27 of 30, and none changes another clip)**
   - Each of the 30 base documents contains a target clip and a companion clip.
   - Every non-target clip in the returned `MotionDocument` must be byte-for-byte identical (`JSON.stringify` equality) to the base document.
   - Every `unchangedField` on the target clip must remain equal, and every expected directional/value check must pass.

4. **Warm and cold latency clocks (<= 60 s warm, <= 150 s cold)**
   - **Warm clock (60 s):** Starts immediately before sending request 1 of the 4-version batch (with the model already loaded on `llama-server`) and stops after all 4 replies are received, validated, and any single repair is completed.
   - **Cold clock (150 s):** Starts immediately after the preceding ComfyUI image job finishes (at `POST /free` to ComfyUI) and includes VRAM release, `POST /models/load` on `llama-server`, and the full 4-version batch.

5. **Joint placement (beats Slice 3a shapes-only baseline)**
   - For each bone in a subject, distance is Euclidean pixel distance between the predicted joint and the hand-marked joint, divided by the subject's foreground bounding-box height (`dist / bbox.height`).
   - Model mean normalized distance across all 8 subjects is compared directly against `placeJoints` from `@slotbench/motion/build`.

6. **Picture pair diff (>= 80% of listed changes, <= 1 false change per pair)**
   - Predicted change statements are matched against the human-written `listedChanges` for each of the 12 pairs (6 trial redraws + 6 made-up pairs).
   - A pair passes when at least 80% of `listedChanges` are matched and at most 1 predicted statement fails to match any ground-truth change.
