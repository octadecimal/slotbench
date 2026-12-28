# Animatica Foundation Slice 10: Motion Trial Results

## 1. Provenance & Frozen Settings

- **Raw answers baseline commit:** `82e2a12f39ad928415c97d4abd23eacfa72fb6dc` (`animatica-foundation-10`)
- **Durable raw archive (outside Git):**
  - Desktop: `C:\code\animatica-motion-trial\f10-fixed-raw.tgz` (SHA-256 `9ec5692f344a1f742cfc37e77869eb341adac12c211320fcd65e326dfc48950e`) and `C:\code\animatica-motion-trial\f10-coldmoves-raw.tgz` (SHA-256 `550e2bd1fd18505f2dbd3a6238bc406c7ade71883a6838d2e957c741a22191e9`), unpacked in `C:\code\animatica-motion-trial\runs-fixed` (`SHA256SUMS.txt`).
  - Strix: `C:\Users\<user>\animatica-evidence\foundation-10-raw` (same archives and SHA-256s).
- **Blind judgment files (outside Git, in `C:\code\animatica-briefs\pair-judging\`):**
  - `pair-judgments-Qwen3.5-2B.json` (SHA-256 `289b19c65a0697e64effd0b013d02fd5ea013d8f2e86c3e8a2df3219e32e8ad6`)
  - `pair-judgments-Qwen3-VL-8B-Instruct.json` (SHA-256 `ec89f845809d91c9ed607f8c9eb71a33d7fcf39a091bf01efd9a088112489d64`)
  - `pair-judgments-Qwen4-35B-A3B.json` (SHA-256 `17dfd84818d4d941330426fff0aa33ce4f06b3c9f305ad657a0ecb851889fccd`)
- **Owner judgment files (outside Git, verified read-only copy):**
  - Desktop: `C:\code\animatica-motion-trial\judge-final-2026-12-28\`
  - Strix: `C:\Users\<user>\animatica-evidence\foundation-10-judging`
  - `judge-answers.json` (SHA-256 `34adabeac5f463c13eee7330eff65b94ac55e7a4eac46415010ca06599bfd2ea`)
  - `judge-key.json` (SHA-256 `e2808d2ac87923e2a2f50cb894f643011b59b38266fef78a9ba2ffff3f30afa0`)
  - `judge-public-items.json` (SHA-256 `57eafa4dbdc72f0f7b72166a3f31ccb52e0e50579538c5ef4ff9140711e85813`)
- **Regenerating the report:** `node apps/animatica/trials/motion/dist/report.js --fixed-dir C:\code\animatica-motion-trial\runs-fixed --pair-judgments-dir C:\code\animatica-briefs\pair-judging --judge-answers C:\code\animatica-motion-trial\judge-final-2026-12-28\judge-answers.json --format markdown`
- **Settings chosen from the warm-up (Dec 28, 2026, before any fixed case had run):**
  - **Temperatures:** `0.7` for `generate` (at `0.2` the 4 versions were too alike); `0.2` for `exact` (`change`, `joints`, `pair-diff`).
  - **Answer limit:** `maxTokens: 3072` (within `ctxSize: 8192`, `thinking: false`, `parallel: 1`, `imageMinTokens: 1024`).
  - **35B MoE offloading:** `--n-cpu-moe 24 --load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU --no-mmproj-offload` (`10,653 MiB` `nvidia-smi` reading taken by the coordinator during the fixed run, not stored in the archive; `9,169 MiB` projected device memory and `21,326 MiB` host memory in `llama-server.log`).
  - **Sequential version context:** Versions 2–4 receive earlier valid versions of the same case and way (`moves` as compact JSON; `direct` as a short summary).
  - **Prompt refinements:** Millisecond units, explicit `"loop": ... | null`, still-clip / joint-scale wording, and removal of answer-leaking examples (`decisions a-7, a-8, a-9`).
- **Model card memory & server flags (recorded in `results.jsonl` / `llama-server.log`):**
  - `Qwen3.5-2B`: `--gpu-layers all` (`1,386 MiB` projected device memory: `1,211 MiB` model + `115 MiB` context + `60 MiB` compute; `+223 MiB` `mtmd_context`).
  - `Qwen3-VL-8B-Instruct`: `--gpu-layers all` (`5,783 MiB` projected device memory: `4,455 MiB` model + `1,152 MiB` context + `176 MiB` compute; `+372 MiB` `mtmd_context`).
  - `Qwen4-35B-A3B`: `--gpu-layers all --n-cpu-moe 24 --load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU --no-mmproj-offload` (`10,653 MiB` `nvidia-smi` reading by the coordinator during the fixed run, not in the archive; `9,169 MiB` projected device memory: `8,671 MiB` model + `263 MiB` context + `234 MiB` compute; `21,326 MiB` host).
- **Post-run rule & scoring updates (Dec 28, 2026; no model answers changed):**
  1. **Median latency rule:** Decided by the coordinator at `3:48 a.m. PT` (`11:48 UTC`), as the first fixed run started and before any answer, noted only in the private build log (no commit from then). Implemented at `12:07 UTC` (`18761d55`) after `8B`. Until then the code used the maximum; by the maximum rule only `Qwen4-35B-A3B direct` would change (`84.2 s`, fail), and it fails anyway.
  2. **Change requests (`loop: null`):** Decided **after reading `Qwen3-VL-8B-Instruct` change results** (`chg-10` failed there) and **before `Qwen4-35B-A3B` results were known**. `report.ts` re-scores saved raw answers normalizing `loop: null` to no loop (`asRun` vs `corrected`). `27/30` is **exactly the `>= 27/30` limit**, and `Qwen4-35B-A3B` (`26/30` as run -> `27/30` corrected) passes only with this correction.
  3. **Picture pairs (`covers`):** Decided at about `12:24 UTC`, after the models' statements had been read, before any verdict, and before `Qwen4-35B-A3B`'s motion run ended at `12:51 UTC`. `scorePicturePairsTotal` counts distinct listed changes covered per pair via `covers` over all 31 listed changes.

## 2. Approved Models, Files, Licenses & Serving Program

All models ran locally on `127.0.0.1` via **llama.cpp b13368** (MIT license; CUDA 12.4 Windows x64).

| Model | License | Files & Published SHA-256 |
| --- | --- | --- |
| `Qwen3.5-2B` (`Q4_K_M`) | Apache 2.0 | `Qwen3.5-2B-Q4_K_M.gguf` (`aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223`), `mmproj-F16.gguf` (`7035e9cb8d7c6a9681d07eef9a364783e86ea4cd73faab2eabb4f43a101830c7`) |
| `Qwen3-VL-8B-Instruct` (`Q4_K_M`) | Apache 2.0 | `Qwen3VL-8B-Instruct-Q4_K_M.gguf` (`67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2`), `mmproj-Qwen3VL-8B-Instruct-F16.gguf` (`ca524100ebf825c9a870db1c580d03879e0da0ab2541697e2458e64891cf9d38`) |
| `Qwen4-35B-A3B` (`UD-IQ4_XS`) | Apache 2.0 | `Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf` (`9ac1d6d207656af457571f7acd06896f0af1a71c40cd14ea1c99d2c1d2bd1832`), `Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf` (`419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4`), `mmproj-F16.gguf` (`3805de49141d2695d7d399ec67766b9f9d9b5f7b00050c1f3e78b3793be77ac6`) |

## 3. Fixed-Set Scores (Automatic Questions)

| Model | Way | Valid (`>=95%`) | Repaired (tried / helped) | Still | Loop Mismatch | Differ (`>=18/24`) | Change as-run / corr (`>=27/30`) | Warm med / max / over (`<=60s`) | Cold med / max (`<=150s`) | Auto Pass |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `Qwen3.5-2B` | `direct` | 82.3% (79/96) FAIL | 19 / 8 | 16 | 13 | 9/24 FAIL | 13/30 -> 13/30 FAIL | 6.8s / 17.9s (0/24) PASS | 35.4s / 35.4s PASS | NO |
| `Qwen3.5-2B` | `moves` | 100.0% (96/96) PASS | 0 / 0 | 1 | 11 | 22/24 PASS | 13/30 -> 13/30 FAIL | 1.9s / 2.8s (0/24) PASS | not measured | NO |
| `Qwen3-VL-8B-Instruct` | `direct` | 97.9% (94/96) PASS | 2 / 1 | 0 | 0 | 19/24 PASS | 21/30 -> 22/30 FAIL | 17.0s / 50.8s (0/24) PASS | 40.7s / 40.7s PASS | NO |
| `Qwen3-VL-8B-Instruct` | `moves` | 100.0% (96/96) PASS | 0 / 0 | 0 | 8 | 23/24 PASS | 21/30 -> 22/30 FAIL | 2.7s / 3.2s (0/24) PASS | not measured | NO |
| `Qwen4-35B-A3B` | `direct` | 88.5% (85/96) FAIL | 11 / 0 | 1 | 14 | 17/24 FAIL | 26/30 -> 27/30 PASS | 58.4s / 84.2s (11/24) PASS* | 86.6s / 87.6s PASS | NO |
| `Qwen4-35B-A3B` | `moves` | **100.0% (96/96) PASS** | 0 / 0 | 1 | 10 | **23/24 PASS** | **26/30 -> 27/30 PASS** | **9.4s / 29.5s (0/24) PASS** | **82.7s / 100.4s (0/2) PASS** | **YES** |

- **\*Warm 60 s rule note:** The median rule (`<= 60 s` median across full batches) was fixed at 11:48 UTC before any fixed-set result; `Qwen4-35B-A3B direct` passes on median (`58.4 s`), though `11 of 24` batches exceeded `60 s` (max `84.2 s`) so by a maximum ("every batch") rule it would fail (`84.2 s`), and it fails anyway.
- **Cold-start note:** The cold clock (`llamaColdMs`) starts before `POST /free` and includes that VRAM wait (`0.6–0.8 s`). `Qwen3.5-2B`'s `cold-1` batch had one invalid answer (`3/4` valid). For `Qwen4-35B-A3B` `moves`, the two runs differ substantially (`100.4 s` vs `65.1 s`): the archives show ~`36 s` and ~`17 s` until the card's memory rose after ComfyUI freed it, with model load times of `53.0 s` and `30.0 s`. The state of the OS page/file cache was not recorded in any cold run (`direct` `87.6 s` / `85.7 s` or `moves` `100.4 s` / `65.1 s`), so reading from disk is a possible cause and not measured.
- **Free writing (`direct`) note:** In this trial, with these three models and these prompts, free writing failed the automatic questions (`2B` validity and differ, `8B` change requests, `35B` validity and differ). That result is for this trial and does not show that free writing cannot work with different models or prompts.
- **What-if (not a score):** Of `Qwen4-35B-A3B` `direct`'s 11 invalid answers (all 11 received a repair attempt and all 11 remained invalid), 7 only repeat an identical bone track (`"The movement already has a track for this bone"`). Dropping identical repeats would give `92/96` (`95.8%`), which is a hint for a later try.
- **Change-request `loop: null` diffs & `35B` real failures:** `chg-10` (`"Stop looping so it plays once"`) flipped from `false` to `true` for both `Qwen3-VL-8B-Instruct` (`21 -> 22`) and `Qwen4-35B-A3B` (`26 -> 27`, passing the `>= 27/30` limit only with this correction). `otherClipsChanged = 0` for all models. The 3 remaining `Qwen4-35B-A3B` change failures: `chg-20` expected `strength` in `0.30–0.65` (base `strength: 1`, `head` angle `0.2`), and the raw answer halved only `head` angle (`0.2 -> 0.1`) leaving `strength: 1` (defensible reading); `chg-28` expected `recipe.gravity` in `-250` to `-120` (base `gravity: -80`, `speed: [60, 140]`), and the raw answer doubled `speed` (`[60, 140] -> [120, 280]`) leaving `gravity: -80` (defensible reading); `chg-30` expected `recipe.radius` in `25–60` AND `recipe.opacity` in `0.20–0.60` (base `radius: 18`, `opacity: 0.85`), and the raw answer changed `radius` `18 -> 36` while leaving `opacity` at `0.85`, so the owner would see a glow that is wider without softening.
- **`35B moves` loop mismatches (10 of 96):** Eight are `case-04` (idle hover) and `case-24` (bonus celebration wiggle) where looping fits the motion even though the prompt lacked the word "loop", while two (`case-08:v3` wave and `case-23:v3` wind gust) loop continuously when the owner would expect a single action.
- **Estimated token usage (`generate`):** `2B direct` ~108.2K prompt / ~26.5K response; `2B moves` ~117.8K / ~4.1K; `8B direct` ~110.3K / ~19.8K; `8B moves` ~117.4K / ~3.8K; `35B direct` ~112.5K / ~28.5K; `35B moves` ~117.8K / ~4.1K.

## 4. Cold Handoff & ComfyUI Behavior

Each cold measurement's ComfyUI warm-up ran a `flux1-dev-fp8.safetensors` (`256 x 256`, 4 steps) job, and the cold clock started immediately after that job finished (before `POST /free` `{"unload_models":true,"free_memory":true}`):

| Model | Run | VRAM wait (< 3,500 MiB) | `llama-server` cold + 4-version batch | ComfyUI usable again |
| --- | --- | ---: | ---: | ---: |
| `Qwen3.5-2B` | `cold-1` (`direct`, 3/4 valid) | 0.8 s | 35.4 s | 6.3 s |
| `Qwen3-VL-8B-Instruct` | `cold-1` (`direct`) | 0.7 s | 40.7 s | 8.2 s |
| `Qwen4-35B-A3B` | `cold-1` (`direct`) | 0.6 s | 87.6 s | 9.4 s |
| `Qwen4-35B-A3B` | `cold-2` (`direct`) | 0.6 s | 85.7 s | 9.6 s |
| `Qwen4-35B-A3B` | `cold-moves-1` (`moves`, 4/4 valid; model peak 10,548 MiB, run peak 11,665 MiB) | 0.6 s | 100.4 s | 9.1 s |
| `Qwen4-35B-A3B` | `cold-moves-2` (`moves`, 4/4 valid; model peak 10,411 MiB, run peak 11,787 MiB) | 0.6 s | 65.1 s | 9.3 s |

- **Hand-over (`handover`, 1-second `nvidia-smi` log):**
  - Baseline (`6.4 s`, peak `11,720 MiB`) and the queued-job case (`5.8 s`, peak `11,368 MiB`) include freeing the memory (`POST /free`); the concurrent case does not, so do not compare those. The queued-job case posted a `256 x 256` `flux1-dev-fp8.safetensors` job (4 steps, `euler` / `simple`) directly to ComfyUI's queue and polled `/queue` until it was empty (revision `906dc232`), and its `5.8 s` includes `POST /free` cleanup; it is left as measured without rewriting the measurement.
  - Concurrent ComfyUI `256 x 256` job arriving while `Qwen4-35B-A3B` is loaded and idle (`10,531 MiB` idle): succeeded in `21.9 s` (`11,832 MiB` peak from the 1-second log), comparable with `comfyColdMs` (`9.1 s` and `9.3 s` alone — same workflow and same clock).

## 5. Standalone Tasks: Joints vs Shapes-Only Baseline

All three models beat the Slice 3a shapes-only baseline (`0.1815` mean normalized error) overall:

| Subject | Baseline | `2B` | `8B` | `35B` |
| --- | ---: | ---: | ---: | ---: |
| Golden Scarab | 0.1636 | 0.1065 | 0.0666 | 0.0710 |
| Emerald Crown | 0.1465 | 0.2325 | 0.1334 | 0.0490 |
| Fox Wizard | 0.1940 | 0.0766 | 0.0659 | 0.0403 |
| Clockwork Owl | 0.2040 | 0.1348 | 0.1006 | 0.0220 |
| Coral Knight | 0.1919 | 0.1245 | 0.0439 | 0.0112 |
| Brass Lantern | 0.1706 | 0.0305 | 0.0673 | 0.0753 |
| Treasure Chest | 0.1939 | 0.2905 | 0.2691 | 0.0310 |
| Tropical Palm | 0.1875 | 0.0686 | 0.0355 | 0.0518 |
| **Overall Mean** | **0.1815** | **0.1331 (YES)** | **0.0978 (YES)** | **0.0439 (YES)** |

## 6. Standalone Tasks: Picture Pairs (Blind Judged)

| Model | Distinct listed changes (`>= 80%` of 31) | Max false in one pair (`<= 1`) | Pass? |
| --- | ---: | ---: | --- |
| `Qwen3.5-2B` | 13 / 31 (41.9%) | 8 | NO |
| `Qwen3-VL-8B-Instruct` | 18 / 31 (58.1%) | 2 | NO |
| `Qwen4-35B-A3B` | 22 / 31 (71.0%) | 3 | NO |

## 7. Owner Judgment & Choice (Dec 28, 2026)

- **What was judged:** Blind, one time, by one person (the owner), Round 1 only (`Qwen4-35B-A3B` with known moves, mixed with 4 hand-written controls). Round 2 (free writing by `Qwen4-35B-A3B`) was not judged because it had already failed the automatic questions.
- **Score (`Qwen4-35B-A3B`, `moves`):** **24 of 24** model cases judged; **22 of 24** had at least one version worth keeping (limit `>= 18`, **PASS**).
- **Version breakdown:** **34 of 96** versions were kept (`13` cases with `1`, `7` with `2`, `1` with `3`, `1` with `4`, `2` with none). About one version in three is worth keeping, so the editor must continue offering four versions to pick from.
- **Cases not kept:**
  - `case-03` (`Golden Scarab`: *"Heavy reel land impact that compresses the shell and settles"*)
  - `case-08` (`Fox Wizard`: *"Friendly wave with the front arm while the body stays steady"*)
- **Hand-written controls (not counted in the 24-case score):** `3 of 4` kept (`r1-item-11` `case-24`: A, B, C, D; `r1-item-15` `case-22`: A, D; `r1-item-21` `case-02`: D; `r1-item-27` `case-03`: none). Because `case-03` also failed for the hand-written clip, the request or the rig may be hard there (a possible cause and not measured).
- **Approved choice (best choice so far, and not final):**
  - Owner, Dec 28, 2026: *"Yes, build motion from the ready-made moves. Let's just make sure we don't jump to any conclusions too soon, we're still in experimental phase, we may make some new discoveries along the way!"*
  - Motion is built from known moves by `Qwen4-35B-A3B` in `llama.cpp b13368` with the settings in Section 1.
  - Joints are placed by the same model (`0.0439` mean normalized error, beating the `0.1815` shapes-only baseline on all eight subjects).
  - Redraw change words are not used (`71.0%` distinct listed changes and max `3` false statements per pair; no model reached `>= 80%`).
  - **Weak points:** `27 of 30` change requests is exactly the limit and passes only with the `loop: null` correction, and the first batch of four versions after an image job took `65.1 s` and `100.4 s`.
  - **Scope & limits:** This rests on three models in two ways, 24 requests for eight subjects, four versions each, and one judge, once; only the pair that passed the automatic questions was judged. Not measured: other subjects, other people, other machines, longer motions, and characters cut into parts.

## 8. What Was Not Measured

- **Round 2 (optional) & unjudged pairs:** Round 2 (`Qwen4-35B-A3B direct`, 24 model cases + 4 controls) was not judged because `direct` failed the automatic validity (`88.5%`) and differ (`17/24`) gates. The 4 hand-written controls in Round 1 come from the first trial's `trial-rigs` (`gen-scarab.json` and `gen-palm.json`, with `crown` mapped to `canopy`). Real joint distances between `trial-rigs` and `subjects.ts`: `gen-scarab` (`root` `12.0 px`, `shell` `12.0 px`, `crest` `47.0 px`); `gen-palm` (`root` `44.0 px`, `trunk` `140.1 px`, `crown -> canopy` `18.1 px`). Because of these joint offsets, `stage-c.test.ts` compares local clip values (root offset, root angle, scale, mapped bone angle at 20 moments), not the drawn result; because each control's 4 variants only vary strength (`0.7x`, `1.3x`) and duration (`1.3x`), they resemble each other more than a model's 4 versions (and could be identified by analysing strengths in the page's JSON, which is accepted because the owner judges what the page shows, not its data) and never count in the 24-case score.
- **2B / 8B / 35B `exact` failures:** All failed answers are counted as invalid and preserved in `C:\code\animatica-motion-trial\runs-fixed`; no failed answers were re-asked of the model beyond the single automatic JSON/clamp repair, and none were dropped.
