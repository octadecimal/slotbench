# Slice 11: Parts and Joints Trial Results

Complete record for `animatica-foundation/11` ("Prove parts and joints") across the fixed 12-character set (`apps/animatica/trials/parts`, 24 cutting pictures, 36 refit pairs, 322 completed manifest entries: 319 timed graphics-card jobs and 3 copied Stage A pictures). Compact machine-readable numbers are in [evidence-summary.json](evidence-summary.json).

![Slice 11 fixed set — 12 accepted finished characters](twelve-characters.webp)

## Short answers to the slice's three questions

1. **Can any kind of character be put into parts by itself?** **No — `0 of 24` cutting pictures passed every measured check** under any of the three cutting ways (`0 of 16` upright vs. the `>= 12 of 16` approval rule; `0 of 4` birds; `0 of 4` four-legged animals). Birds and four-legged animals receive findings rather than a rule. On the coordinator's side-by-side look at all 24 pictures, **`0` work by themselves, `10` need a hand (4 very close), and `14` don't work**. This says that automatic cutting does not work from these starting pictures.
2. **How far away is cutting, and how much correction is needed?** By numbers alone, closing only the joint gaps (`<= 4 px`) would let **`9 of 24`** pictures pass (`9 of 16` upright, `0 of 4` bird, `0 of 4` four-legs). **By eye, however, only 2 of those 9 (`01-fox-wizard` `cut-1` and `cut-2`) would look right:** 4 of the other 7 have a second head left behind in the "without head" picture (showing four ears when the head turns), and 3 pull pieces of the collar, coat, or shoulders off the body. The three obstacles, in order, are: (1) the painter leaving the old head inside the "without head" picture (`10 of 24`), (2) arms or wings carrying pieces of the body, collar, scarf, coat, tail, or helmet along, and (3) thin gaps when limbs turn.
3. **Proposed refit limit:** **`2.67%`** (`0.02667`) aligned outline symmetric difference when moving previous joints with the outline rectangle (Way 1), or **`0.80%`** (`0.00798`) when re-finding joints with Slice 10's `Qwen4-35B-A3B` model (Way 2). Way 1's ground is thin: **`8` good pairs** lie below `2.67%` (highest good `2.61%`), the lowest bad pair sits right next to it at **`2.73%`** (`0.12` percentage points higher), and **`12` good pairs** above `2.67%` would still be stopped for a person's look (`20` good / `16` bad total). **"Still fit" means the moved joints open no new gap over 4 pixels at a joint where joints placed by hand on the new picture kept it closed. Where joints placed by hand leave a gap too, the gap doesn't count, even if it is somewhat larger.** **Decided on Dec 29, 2026: a person looks at every changed picture, also below `2.67%`. The number is information only, and nothing is accepted on its own.**

> **Context from another trial (what came out of these lessons, one character, outside Slice 11):**
> - With these lessons, another trial painted a scarecrow for cutting: one picture with the arms level, thin limbs, sleeves in one color, and nothing across the joints.
> - It was cut into 15 pieces from that one picture. No picture "without the head" was needed, so no old head can be left behind. Each piece has a rounded end at the joint, made of the picture's own paint.
> - It does a cartwheel, and no gap shows at elbows and knees bent by 90 degrees.
> - Still open: the joints were set by eye, and it is one character so far. A comparison of starting poses comes next.
>
> **Context from another trial (whole drawing without cutting, one character, outside Slice 11):** A panda was moved without cutting anything — its arms, legs, and hat turned as joints inside the single whole drawing. That stayed clean up to about 10 degrees, began to smear around 20 degrees, and tore at 34 degrees. Small movements may therefore not need any cut; cutting is for big turns. Saying "no picture passes" means cutting by itself is not ready yet, not that characters cannot move. Neither trial changes any number, rule, or verdict in Slice 11.

## Provenance, frozen rules, post-run rules & trial limits

- **Full trial output (outside Git, read-only):** `C:\code\animatica-parts-trial` (`322` completed entries in `manifest.json`: `319` timed graphics-card jobs totaling `119.7` minutes across ComfyUI and `llama-server`, plus `3` copied Stage A pictures).
- **Sealed hand marks:** All `60` `marks.json` files (`12` finished + `24` cutting + `24` changed) verified against `C:\code\animatica-briefs\f11-marks-sealed.sha256` (`a5c9e271462524ba717296fdfb8fb8420c2050ff46004c992aef99e4b5aa5def`, `60/60` match).
- **Visual verdicts (judged by eye, outside the measuring):**
  - 24 cutting pictures: `C:\code\animatica-briefs\verdict-animatica-foundation-11-looks.md` (SHA-256 `a5453ac8387a30ab232090f5587a15775756c4be639430b3f1a1a957dac7075c`, from 24 sheets in `C:\code\animatica-parts-looks`).
  - 6 separate held things and tails: `C:\code\animatica-briefs\f11-separate-things-verdict.json` (SHA-256 `5c335e1cdb280e94659af99fe7840088dab9490e40cb10a8d2bb427ba78f40dd`).
- **Local models measured:** `flux1-dev-fp8.safetensors` + `flux1-dev-kontext_fp8_scaled.safetensors` (poses, redraws, no-head, head-only, separate things), `BiRefNet-general.safetensors` (outlines), `sam3.1_multiplex_fp16.safetensors` (`find-head`, `find-tail`, Slice 9 `find-parts-names`, Slice 9 `find-parts-points`), and `Qwen4-35B-A3B` via `llama-server` (Slice 10 joints).
- **Two rules decided by the coordinator after the first full run** (both stricter, never kinder, so the end result is not withheld; all other rules and limits — including the `<= 4 px` gap limit — remained fixed from before the first picture):
  1. **Unbuildable refit = bad refit at outline number:** A refit whose rig cannot be built counts as a bad refit at the refit number of its two verified outlines (which needs no rig). In this trial that is `06-tabby-cat:cut-1-vs-cut-2` (`40.11%` aligned / `42.92%` unaligned, because `cut-1` had five legs and `rigbuild` failed with `missing-arms`). Because it is counted as bad, it can only lower a refit limit, never raise it.
  2. **Uncuttable picture = failed for that way:** A picture that a cutting way cannot cut at all counts as failed for that way, with its reason, and withholds no cohort summary.
- **Two known small faults in the card runner (recorded as limits of the trial, not repaired):**
  1. A dependency check cut short by the 15-minute piece time limit is reported as `"host unavailable"` (`apps/animatica/trials/parts/src/runner.ts:1337`).
  2. Requests that never reached the model (transport/timeout before submission) were asked again and did not count as a try.

## Cutting results by kind and method

| Character kind | Pictures | Trial (`arms-out`) | Slice 9 (names) | Slice 9 (points) | Kind decision | Better way |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| `upright` | 16 | `0` pass / `16` fail | `0` pass / `16` fail | `0` pass / `16` fail | **FAIL** (`0 of 16`, rule `>= 12`) | `trial` (0–0–0 tie, 0 corrections) |
| `bird` | 4 | `0` pass / `4` fail | `0` pass / `4` fail | `0` pass / `4` fail | Finding only (`0 of 4`) | `trial` (0–0–0 tie, 0 corrections) |
| `four-legs` | 4 | `0` pass / `4` fail | `0` pass / `4` fail | `0` pass / `4` fail | Finding only (`0 of 4`) | `trial` (0–0–0 tie, 0 corrections) |
| **Total** | **24** | **0 / 24** | **0 / 24** | **0 / 24** | — | — |

### Most frequent failure reasons (out of 24 cutting pictures)

| Failure check | Trial (`arms-out`) | Slice 9 (names) | Slice 9 (points) | Summary |
| --- | ---: | ---: | ---: | --- |
| `gaps` (`> 4 px` hole, or rig/sweep not run) | **20** | **24** | **24** | Trial: 18 actual holes (`8`–`18,690 px`), 2 `missing-arms`. Slice 9 points: 23 not run, 1 hole (`11 px` on `02-brass-robot:cut-1`). |
| `body-stump` (`>= 50` solid px > 12 px from marked body) | **12** | **15** | **1** | Trial: 4/4 birds, 3/4 four-legs, 5/16 upright. |
| `in-place` (`>= 5.0` mean core shift) | **3** | n/a | n/a | `02-brass-robot` (`10.12`, `11.57`), `12-triceratops:cut-1` (`17.92`). |
| `rest-difference` (`>= 2%`) | **2** | **24** | **24** | Trial: only the 2 `missing-arms` cuts. Both Slice 9 ways failed every picture. |
| `unclaimed-pixels` (`>= 2%`) | **2** | **24** | **24** | Slice 9 points grabbed small local patches around joints (`89.4%` unclaimed even on `02-brass-robot:cut-1`). |
| `parts-missed` (`> 0` required missed / unclear) | **2** | **24** | **23** | Slice 9 names returned overlapping whole-body masks (`unclear: mostly-shared`); Slice 9 points found all 4 required parts only on `02-brass-robot:cut-1`. |
| `left-right-swapped` (missing limb or swapped) | **2** | **24** | **22** | Missing required limb prevented swap check on 22 Slice 9 points cuts. |
| `joint-errors-shapes` (missing shoulder joints) | **2** | n/a | n/a | `06-tabby-cat:cut-1` and `11-astronaut:cut-2` (`missing-arms`). |

### Findings for birds and four-legged animals (no rule)

- **Birds (`0 of 4` passed):** Wide feathered wings merge directly into the torso outline (`03-pirate-parrot` and `09-puffin-scarf`), leaving large wing stumps on the front body (`136`–`14,518 px`) and pulling vest/scarf pieces along when wings lift. Hats and heads also separate poorly on the parrot (`find-head` leaves the hat on the body, and `nohead-1` left the head behind on both cuts).
- **Four-legged animals (`0 of 4` passed):** Asking for arms held out caused `06-tabby-cat:cut-2` and both `12-triceratops` cuts to stand upright on two legs, while `06-tabby-cat:cut-1` grew a fifth leg (`0 of 4` remained four-legged as originally drawn). Even standing upright, `body-stump` (`435`–`5,199 px`), `gaps` (`479`–`709 px`), and a left-behind triceratops head/frill prevented any pass.
- **Plain guidance for the cutting screen (`CHARACTER_KINDS["four-legs"].cuttingHint`):**
  > Cutting works best for characters that stand on two legs. A four-legged animal may come out standing upright or with a leg too many, so look at the picture before you go on.

![Representative cutting outcomes across the 24 pictures](cutting-examples.webp)

### All 24 cutting pictures — measured numbers, eye verdict, and single repair

Columns `Rest diff`, `In-place`, `Stump`, `Worst gap`, `Joints (shapes / S10)`, and `S9 names / points` come from `evidence.json`. Columns `Eye: Gap` and `Eye: Whole` are the coordinator's side-by-side visual verdicts from `verdict-animatica-foundation-11-looks.md` (outside the measuring). `[gaps only]` marks the **9 pictures** that would pass numerically if gaps alone were closed — **only 2 of those 9 (`01-fox-wizard:cut-1` and `cut-2`) would look right by eye**.

| Picture | Kind | Rest diff | In-place (`<5`) | Stump (`<50 px`) | Worst gap (`<=4 px`) | Joints max err (shapes / S10) | S9 names / points | Eye: Gap | Eye: Whole & note | Single repair (or why >1) |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- | --- | --- | --- |
| `01-fox-wizard:cut-1` | upright | `0.09%` | `2.42` | `0` | **`72 px`** (w 4, R-arm 50°) | `2.21%` / `7.69%` | fail / fail | small | **needs a hand (very close)** — all 6 angles look right | **[gaps only]** Close `4 px` collar hairline |
| `01-fox-wizard:cut-2` | upright | `0.11%` | `2.67` | `0` | **`96 px`** (w 4, R-arm 15°) | `4.59%` / `10.99%` | fail / fail | small | **needs a hand (very close)** — all 6 angles look right | **[gaps only]** Close `4 px` collar hairline |
| `02-brass-robot:cut-1` | upright | `0.11%` | **`10.12`** | `0` | `1 px` (pass) | `3.52%` / `3.63%` | fail / fail | nobody | **needs a hand** — black ball in no-head peeks behind turned head | Keep no-head still (`10.12 -> <5`) + clean black fill |
| `02-brass-robot:cut-2` | upright | `0.10%` | **`11.57`** | `0` | **`8 px`** (w 2, head 10°) | `3.75%` / `1.67%` | fail / fail | nobody | **needs a hand (very close)** — 11.57 shift not visible | Two: keep no-head still + close `2 px` neck hairline |
| `03-pirate-parrot:cut-1` | bird | `0.11%` | `3.92` | **`14,518`** | **`28 px`** (w 3, L-arm 60°) | `14.76%` / `4.15%` | fail / fail | nobody | **doesn't work (head)** — hat stays still, old head shows | Remove head in no-head, include hat, trim wing stumps + gap |
| `03-pirate-parrot:cut-2` | bird | `0.09%` | `3.20` | **`136`** | **`51 px`** (w 4, head -20°) | `2.85%` / `2.76%` | fail / fail | small | **doesn't work** — hat/old head + wing tears vest | Remove head, include hat, trim wing/vest + gap |
| `04-rabbit-cook:cut-1` | upright | `1.23%` | `1.74` | `0` | **`91 px`** (w 4, L-arm 60°) | `5.30%` / `16.04%` | fail / fail | small | **doesn't work (head)** — **four ears** when head turns; arms good | **[gaps only numerically]** Must also remove old head (4 ears) |
| `04-rabbit-cook:cut-2` | upright | `1.04%` | `1.34` | `0` | **`343 px`** (w 10, L-arm -75°) | `5.37%` / `8.07%` | fail / fail | plain | **doesn't work** — **four ears**; lowered arm tears collar | **[gaps only numerically]** Must also remove old head + fix collar |
| `05-short-viking:cut-1` | upright | `0.01%` | `2.28` | `0` | **`172 px`** (w 8, R-arm 10°) | `19.57%` / `4.29%` | fail / fail | plain | **doesn't work** — arms pull fur collar & shirt; helmet still | **[gaps only numerically]** Also separate helmet & torso collar |
| `05-short-viking:cut-2` | upright | `0.01%` | `1.65` | `0` | **`335 px`** (w 9, R-arm 15°) | `18.00%` / `7.33%` | fail / fail | plain | **doesn't work** — arms pull fur collar & shirt; helmet still | **[gaps only numerically]** Also separate helmet & torso collar |
| `06-tabby-cat:cut-1` | four-legs | **`100%`** | `2.13` | **`30,703`** | **`missing-arms`** | n/a / `12.65%` | fail / fail | n/a | **doesn't work** — 5 legs, 1 front leg found, old head left | Fundamental cut failure (5 legs + old head left) |
| `06-tabby-cat:cut-2` | four-legs | `0.03%` | `2.51` | **`5,199`** | `0 px` (pass) | `7.65%` / `4.51%` | fail / fail | none | **needs a hand (very close)** — stumps look like shoulders, but standing upright | Trim front-leg stumps (`5,199 px`); drawn upright |
| `07-gardener-woman:cut-1` | upright | `0.01%` | `1.30` | **`657`** | **`96 px`** (w 4, head -5°) | `3.19%` / `5.63%` | fail / fail | small | **needs a hand** — hat stays still, light crescent opens | Include hat with head, trim shoulder stumps + gap |
| `07-gardener-woman:cut-2` | upright | `0.07%` | `1.56` | **`336`** | `0 px` (pass) | `2.42%` / `6.74%` | fail / fail | none | **needs a hand** — hat still (subtle), old head mostly covered, sleeve bulge | Trim shoulder stumps (`336 px`) + remove old head |
| `08-mouse-waistcoat:cut-1` | upright | `1.35%` | `1.49` | `0` | **`80 px`** (w 8, L-arm 40°) | `4.46%` / `20.21%` | fail / fail | small | **doesn't work (head)** — **four ears**; one-side whiskers stay still | **[gaps only numerically]** Must also remove old head (4 ears) |
| `08-mouse-waistcoat:cut-2` | upright | `1.25%` | `1.54` | `0` | **`956 px`** (w 20, R-arm -35°) | `14.63%` / `6.67%` | fail / fail | plain | **doesn't work** — **four ears**; tail & half coat on right arm | **[gaps only numerically]** Also remove old head & detach coat/tail |
| `09-puffin-scarf:cut-1` | bird | `0.11%` | `2.19` | **`2,490`** | **`112 px`** (w 8, head -20°) | `12.67%` / `6.57%` | fail / fail | small | **needs a hand** — left wing tears scarf | Trim wing stumps + detach scarf + close `8 px` gap |
| `09-puffin-scarf:cut-2` | bird | `0.05%` | `3.90` | **`6,047`** | `1 px` (pass) | `14.71%` / `2.71%` | fail / fail | nobody | **needs a hand** — raised wing kinks at stump with light tuft | Trim wing stumps (`6,047 px`) |
| `10-yeti:cut-1` | upright | `0.12%` | `2.65` | **`1,754`** | **`1,213 px`** (w 22, R-arm 70°) | `17.37%` / `4.59%` | fail / fail | plain | **needs a hand** — gap shows on dark ground; straight-cut edge on arm | Trim left-arm stump + close `22 px` armpit gap |
| `10-yeti:cut-2` | upright | `0.08%` | `3.74` | `0` | **`467 px`** (w 16, R-arm 45°) | `11.11%` / `5.51%` | fail / fail | plain | **doesn't work** — shoulder detaches down, covers face up | **[gaps only numerically]** Also fix shoulder cut/pivot |
| `11-astronaut:cut-1` | upright | `0.00%` | `1.82` | **`6,467`** | **`18,690 px`** (w 76, R-arm 30°) | `7.72%` / `9.97%` | fail / fail | plain | **doesn't work** — helmet flies off with right arm | Include helmet with head + trim arm stumps |
| `11-astronaut:cut-2` | upright | **`100%`** | `1.47` | **`35,815`** | **`missing-arms`** | n/a / `9.79%` | fail / fail | n/a | **doesn't work** — no arms found | Fundamental cut failure (0 arms found) |
| `12-triceratops:cut-1` | four-legs | `0.08%` | **`17.92`** | `0` | **`709 px`** (w 17, R-arm 40°) | `4.18%` / `4.76%` | fail / fail | plain | **doesn't work** — ragged black shoulder piece; smaller head behind | Keep no-head still, remove smaller head + close `17 px` gap |
| `12-triceratops:cut-2` | four-legs | `0.44%` | `1.89` | **`920`** | **`479 px`** (w 11, R-arm -10°) | `4.77%` / `6.69%` | fail / fail | plain | **doesn't work** — arms pull belly; old frill doubles spikes | Remove old head/frill, trim leg stumps + close `11 px` gap |

- **Joint placement on the 24 cutting pictures (shapes-only vs. Slice 10 `Qwen4-35B-A3B`):** across the 22 pictures where shapes-only built a rig, mean worst-joint error was **`8.40%`** of character height (max `19.57%` on `05-short-viking:cut-1`). Slice 10's model ran on all 24 pictures with a lower mean worst-joint error of **`7.23%`** (max `20.21%` on `08-mouse-waistcoat:cut-1`), though it still exceeded `5%` on `15 of 24` cutting pictures.

## Limit of the measuring: old head left behind in "without head" (`10 of 24`)

When the coordinator inspected the 24 look sheets and `nohead-1.png` pictures by eye, **10 of 24 pictures still had a head inside the "without head" picture** (`03-pirate-parrot` both, `04-rabbit-cook` both, `06-tabby-cat:cut-1`, `07-gardener-woman:cut-2`, `08-mouse-waistcoat` both, and `12-triceratops` both — where `cut-1` lost its frill and got a smaller head painted behind). Because the hidden collar/body layer comes from `nohead-1.png`, a second head sits right behind the moving head. At rest it is covered; when the head turns, the rabbit and mouse show **four ears**, and the triceratops doubles its frill spikes.

- **Why no measurement caught it:** The `in-place` check specifically rewards leaving the rest of the drawing unchanged — **nine of the ten passed `in-place` (`1.34`–`3.92`), while `12-triceratops:cut-1` failed `in-place` at `17.92`**. Meanwhile, the `gaps` check only flags missing pixels (holes), never extra pixels appearing behind a turning part.
- **Most useful finding for whoever builds this next:** **Compare the head's region between the cutting picture and the "without head" picture, and re-ask the painter whenever it hardly changed.**

### Diagnostic check beside the measuring (does not affect any pass/fail)

For all 24 cutting pictures, we measured the share of pixels inside `find-head.png` (and inside the hand-marked `head` polygon) that remained foreground in `nohead-1-outline.png` AND stayed within `24/255` RGB of `pose-1.png` (so "nearly unchanged", not byte-identical), sorted highest to lowest. Coordinator's 10 are marked `[x]`.

**Does this single number cleanly separate all 10 from the other 14?** **No — it cleanly separates 9 of the 10 (`96.1%–100.0%` vs. `<= 53.9%`), but misses `12-triceratops:cut-1` (`12.2%`) and sits close to `10-yeti` (`50.6%–53.9%`).**
- **All 9 nearly unchanged heads** (`04-rabbit-cook` cut-1/2, `06-tabby-cat:cut-1`, `07-gardener-woman:cut-2`, `08-mouse-waistcoat` cut-1/2, `12-triceratops:cut-2`, and `03-pirate-parrot` cut-1/2) land at **`96.1%–100.0%`** nearly unchanged in `find-head.png` (mean RGB diff `1.7`–`5.5`, within the `24/255` band). Every non-flagged picture is `<= 53.9%`, so a simple threshold (such as `>= 75%` nearly unchanged inside `find-head.png`) catches all 9 immediately with zero false positives.
- **`12-triceratops:cut-1`** drops to **`12.2%`** nearly unchanged (`48.9%` still foreground, mean diff `124.3`) because the painter removed the frill and painted a *new, smaller* head instead of leaving the original pixels nearly unchanged (that edit was the only one of the ten that failed `in-place`, at `17.92`).
- **`10-yeti:cut-1` (`53.9%`) and `cut-2` (`50.6%`)** sit high among the other 14 because white fur painted where the face was removed happens to match the original white fur around the face (`97%` foreground).

| Coord. 10 | Picture | `find-head` nearly unchanged (`fg & <=24`) | `find-head` still fg | `find-head` mean RGB diff | Marked head nearly unchanged (`fg & <=24`) | Note |
| :---: | --- | ---: | ---: | ---: | ---: | --- |
| `[x]` | `04-rabbit-cook:cut-1` | **100.0%** | 100.0% | 1.9 | 99.9% | Head nearly unchanged (four ears) |
| `[x]` | `04-rabbit-cook:cut-2` | **100.0%** | 100.0% | 1.7 | 99.9% | Head nearly unchanged (four ears) |
| `[x]` | `06-tabby-cat:cut-1` | **100.0%** | 100.0% | 3.0 | 98.7% | Head nearly unchanged |
| `[x]` | `07-gardener-woman:cut-2` | **100.0%** | 100.0% | 1.9 | 99.9% | Head nearly unchanged (mostly covered) |
| `[x]` | `08-mouse-waistcoat:cut-1` | **100.0%** | 100.0% | 1.8 | 99.8% | Head nearly unchanged (four ears) |
| `[x]` | `08-mouse-waistcoat:cut-2` | **100.0%** | 100.0% | 1.7 | 99.9% | Head nearly unchanged (four ears) |
| `[x]` | `12-triceratops:cut-2` | **99.9%** | 100.0% | 2.3 | 99.8% | Head & frill nearly unchanged |
| `[x]` | `03-pirate-parrot:cut-1` | **96.9%** | 100.0% | 5.5 | 42.7% | Face nearly unchanged (`find-head` omits hat) |
| `[x]` | `03-pirate-parrot:cut-2` | **96.1%** | 100.0% | 5.1 | 42.1% | Face nearly unchanged (`find-head` omits hat) |
| — | `10-yeti:cut-1` | 53.9% | 97.3% | 44.2 | 49.2% | White fur fill resembles white fur face |
| — | `10-yeti:cut-2` | 50.6% | 97.2% | 43.9 | 48.6% | White fur fill resembles white fur face |
| `[x]` | `12-triceratops:cut-1` | **12.2%** | 48.9% | 124.3 | 11.8% | Frill removed; smaller shifted head repainted |
| — | `06-tabby-cat:cut-2` | 5.5% | 20.0% | 109.7 | 5.3% | Head removed cleanly |
| — | `11-astronaut:cut-1` | 3.3% | 100.0% | 105.1 | 64.1% | Face removed; helmet shell stayed (`marked` includes helmet) |
| — | `05-short-viking:cut-1` | 1.8% | 89.3% | 55.2 | 1.7% | Face removed; beard/helmet stayed |
| — | `05-short-viking:cut-2` | 1.8% | 90.0% | 55.8 | 5.4% | Face removed; beard/helmet stayed |
| — | `07-gardener-woman:cut-1` | 1.3% | 6.6% | 119.1 | 1.3% | Face removed (hat stayed outside `find-head`) |
| — | `09-puffin-scarf:cut-1` | 1.1% | 34.0% | 122.6 | 1.0% | Head removed cleanly |
| — | `02-brass-robot:cut-1` | 0.8% | 87.2% | 113.5 | 4.0% | Head replaced by dark sphere |
| — | `01-fox-wizard:cut-2` | 0.7% | 19.8% | 98.7 | 2.6% | Head removed cleanly |
| — | `09-puffin-scarf:cut-2` | 0.4% | 30.7% | 84.7 | 1.9% | Head removed cleanly |
| — | `01-fox-wizard:cut-1` | 0.2% | 19.4% | 97.4 | 0.3% | Head removed cleanly |
| — | `11-astronaut:cut-2` | 0.2% | 0.9% | 117.5 | 69.7% | Face removed; helmet shell stayed (`marked` includes helmet) |
| — | `02-brass-robot:cut-2` | 0.0% | 0.0% | 100.4 | 0.0% | Head removed cleanly |

## Refit results (all 36 pairs) and proposed limit

**"Still fit" means the moved joints open no new gap over 4 pixels at a joint where joints placed by hand on the new picture kept it closed. Where joints placed by hand leave a gap too, the gap doesn't count, even if it is somewhat larger.** Six of the eight pairs below `2.67%` count as good because the joints placed by hand leave a gap over `4 px` at the same joint too (rabbit `627 px` in both, astronaut's redraw `40 px` against `33 px`). So the check finds joints that newly fail. It doesn't promise a picture without gaps, and it doesn't notice an existing gap growing.

- **Way 1 — moving old joints with the outline rectangle (`refit-outline-rect`):**
  - **Limit, for information only (a person looks at every changed picture):** **`2.67%`** (`0.02667`), midpoint between the highest good pair below (`2.61%`, `03-pirate-parrot:redraw-1`) and the lowest bad pair (`2.73%`, `10-yeti:redraw-1`).
  - **Counts:** **`8` good below `2.67%`**, **`12` good above `2.67%`** (stopped for a person's look), **`16` bad** (`20` good / `16` bad total).
  - **How thin the ground is:** Only `0.12` percentage points separate the nearest good (`2.61%`) and nearest bad (`2.73%`), and `12` of the `20` good refits sit above the proposed cut-off.
- **Way 2 — placing new joints with Slice 10's `Qwen4-35B-A3B` model (`refit-slice10-model`):**
  - **Proposed limit:** **`0.80%`** (`0.00798`), midpoint between `0.73%` (`04-rabbit-cook:redraw-1`) and `0.86%` (`11-astronaut:redraw-1`).
  - **Counts:** **`2` good below `0.80%`**, **`8` good above `0.80%`**, **`26` bad** (`10` good / `26` bad total). Way 2 also swapped left and right on 2 four-legged redraws (`06-tabby-cat:redraw-2` and `12-triceratops:redraw-2`).

![Refit pairs around the proposed 2.67% limit](refit-boundary.webp)

| # | Pair | Kind | Aligned | Unaligned | Way 1 (`outline-rect`) | Way 2 (`slice10-model`) |
| ---: | --- | --- | ---: | ---: | --- | --- |
| 1 | `09-puffin-scarf:redraw-1` | bird | `0.66%` | `0.20%` | **good** | **good** |
| 2 | `04-rabbit-cook:redraw-1` | upright | `0.73%` | `0.72%` | **good** | **good** *(highest good < Way 2 `0.80%`)* |
| 3 | `11-astronaut:redraw-1` | upright | `0.86%` | `10.79%` | **good** | **bad**: L-sh `5.69%`, R-sh `5.48%` *(lowest bad Way 2)* |
| 4 | `01-fox-wizard:redraw-1` | upright | `1.45%` | `12.17%` | **good** | **bad**: neck `5.45%` |
| 5 | `08-mouse-waistcoat:redraw-1` | upright | `1.47%` | `1.46%` | **good** | **good** |
| 6 | `05-short-viking:redraw-1` | upright | `1.56%` | `7.52%` | **good** | **bad**: neck `7.40%` |
| 7 | `07-gardener-woman:redraw-1` | upright | `2.07%` | `1.69%` | **good** | **bad**: L-sh `6.84%`, R-sh `6.07%`, hole L-arm `24 px` vs `0 px` |
| 8 | `03-pirate-parrot:redraw-1` | bird | `2.61%` | `13.49%` | **good** *(highest good < Way 1 `2.67%`)* | **bad**: neck `5.08%`, L-sh `5.17%`, hole R-wing `27 px` vs `1 px` |
| — | **Proposed Way 1 limit** | — | **`2.67%`** | — | **8 good below / 12 good + 16 bad above** | — |
| 9 | `10-yeti:redraw-1` | upright | `2.73%` | `9.21%` | **bad**: hole L-arm `55 px` vs `1 px` *(lowest bad Way 1)* | **bad**: R-sh `6.05%`, hole L-arm `446 px` vs `1 px` |
| 10 | `06-tabby-cat:redraw-1` | four-legs | `3.52%` | `3.93%` | **bad**: hole R-front-leg `66 px` vs `1 px` | **bad**: neck `5.03%` |
| 11 | `12-triceratops:redraw-1` | four-legs | `6.09%` | `20.05%` | **good** | **bad**: neck `9.65%` |
| 12 | `05-short-viking:cut-1-vs-cut-2` | upright | `9.16%` | `10.15%` | **bad**: neck `19.32%`, L-sh `13.09%`, R-sh `17.86%`, hole head `21 px` vs `4 px` | **bad**: neck `7.33%`, hole head `5 px` vs `4 px` |
| 13 | `04-rabbit-cook:redraw-2` | upright | `9.42%` | `5.56%` | **good** | **bad**: L-sh `6.73%` |
| 14 | `11-astronaut:cut-1-vs-cut-2` | upright | `10.72%` | `13.79%` | **bad**: neck `7.72%`, R-sh `5.69%` | **bad**: L-sh `9.79%`, R-sh `9.58%`, hole head `38 px` vs `0 px` |
| 15 | `07-gardener-woman:cut-1-vs-cut-2` | upright | `12.05%` | `19.04%` | **good** | **bad**: L-sh `6.19%`, R-sh `6.74%` |
| 16 | `08-mouse-waistcoat:cut-1-vs-cut-2` | upright | `15.26%` | `20.83%` | **bad**: neck `5.81%` *(tail absent in cut-1)* | **bad**: neck `6.67%` *(tail absent in cut-1)* |
| 17 | `01-fox-wizard:cut-1-vs-cut-2` | upright | `15.95%` | `24.87%` | **good** | **bad**: neck `5.22%`, L-sh `10.77%`, R-sh `10.99%` |
| 18 | `09-puffin-scarf:cut-1-vs-cut-2` | bird | `16.10%` | `18.92%` | **bad**: R-sh `10.61%` | **good** |
| 19 | `06-tabby-cat:redraw-2` | four-legs | `16.91%` | `10.79%` | **good** | **bad**: L-sh `19.97%`, R-sh `13.65%`, L/R swapped |
| 20 | `08-mouse-waistcoat:redraw-2` | upright | `17.88%` | `12.14%` | **good** | **good** |
| 21 | `10-yeti:redraw-2` | upright | `23.21%` | `28.62%` | **good** | **good** |
| 22 | `04-rabbit-cook:cut-1-vs-cut-2` | upright | `24.65%` | `20.58%` | **bad**: neck `5.91%` | **bad**: neck `8.07%`, L-sh `6.20%`, R-sh `6.20%` |
| 23 | `07-gardener-woman:redraw-2` | upright | `25.71%` | `16.54%` | **good** | **bad**: L-sh `7.49%`, R-sh `7.11%`, hole R-arm `37 px` vs `0 px` |
| 24 | `05-short-viking:redraw-2` | upright | `29.08%` | `23.33%` | **good** | **bad**: neck `6.42%`, L-sh `5.35%`, R-sh `5.44%` |
| 25 | `10-yeti:cut-1-vs-cut-2` | upright | `31.71%` | `30.61%` | **bad**: neck `12.06%`, L-sh `16.99%`, R-sh `17.39%` | **bad**: L-sh `5.51%`, R-sh `5.51%` |
| 26 | `03-pirate-parrot:cut-1-vs-cut-2` | bird | `31.95%` | `31.31%` | **bad**: L-sh `14.43%`, R-sh `17.21%` | **good** |
| 27 | `02-brass-robot:redraw-1` | upright | `31.98%` | `27.52%` | **good** | **good** |
| 28 | `12-triceratops:redraw-2` | four-legs | `32.05%` | `41.05%` | **good** | **bad**: neck `12.77%`, L-sh `9.07%`, R-sh `18.53%`, L/R swapped |
| 29 | `02-brass-robot:redraw-2` | upright | `32.10%` | `29.11%` | **good** | **bad**: neck `29.33%` |
| 30 | `11-astronaut:redraw-2` | upright | `36.54%` | `31.77%` | **bad**: L-sh `5.68%` | **good** |
| 31 | `06-tabby-cat:cut-1-vs-cut-2` | four-legs | `40.11%` | `42.92%` | **bad**: `cut-1` rig failed (`missing-arms`); counted bad at outline number *(post-run coordinator rule)* | **bad**: `cut-1` rig failed (`missing-arms`); counted bad at outline number *(post-run coordinator rule)* |
| 32 | `01-fox-wizard:redraw-2` | upright | `40.58%` | `22.37%` | **bad**: neck `7.87%`, L-sh `5.19%`, R-sh `9.62%` | **bad**: L-sh `6.05%`, R-sh `6.25%` |
| 33 | `03-pirate-parrot:redraw-2` | bird | `41.11%` | `34.07%` | **bad**: neck `12.43%`, L-sh `15.66%`, R-sh `6.88%`, hole head `129 px` vs `0 px` | **bad**: neck `5.67%`, hole R-wing `297 px` vs `0 px` |
| 34 | `09-puffin-scarf:redraw-2` | bird | `47.49%` | `47.04%` | **bad**: neck `5.65%`, L-sh `14.74%`, R-sh `6.79%` | **bad**: L-sh `6.37%`, R-sh `11.31%` |
| 35 | `12-triceratops:cut-1-vs-cut-2` | four-legs | `56.92%` | `37.42%` | **bad**: neck `6.91%`, L-sh `7.66%`, R-sh `7.59%` | **bad**: R-sh `6.69%` |
| 36 | `02-brass-robot:cut-1-vs-cut-2` | upright | `74.14%` | `55.75%` | **bad**: neck `5.01%`, L-sh `6.07%`, R-sh `6.48%` | **good** |

## What the cutting pictures omitted & separate-things trial (judged by eye)

Across the 24 Stage B cutting pictures (one try each, fixed seeds before marking):
- **Held things omitted:** **4 of 4** (`04-rabbit-cook` `cut-1`/`cut-2`, wooden spoon; `07-gardener-woman` `cut-1`/`cut-2`, hanging lantern).
- **Tails omitted:** **2 of 12** tailed cutting pictures (`06-tabby-cat:cut-2`, `08-mouse-waistcoat:cut-1`).
- **Tails split behind a boot, leg, or wrist:** **5 of 12** tailed cutting pictures (`01-fox-wizard` both, `03-pirate-parrot` both, `08-mouse-waistcoat:cut-2`).

For the 6 missing items, a single-try follow-up asked the painter for the thing alone from the accepted finished picture. **Judged by eye by the build coordinator on Dec 28, 2026, beside the finished picture, and outside the measuring** (`f11-separate-things-verdict.json`):

![Separate held things and tails — 6 one-try pictures](separate-things.webp)

| Item | Thing | Verdict (by eye) | Note |
| --- | --- | --- | --- |
| `04-rabbit-cook:cut-1` | wooden spoon | **usable** | Same spoon, whole, no hand. Small hole at end of handle not in finished picture. |
| `04-rabbit-cook:cut-2` | wooden spoon | **usable** | Same spoon, whole, no hand. |
| `07-gardener-woman:cut-1` | hanging lantern | **not usable** | Wire handle missing; chain up to edge and grass added (outline keeps chain). |
| `07-gardener-woman:cut-2` | hanging lantern | **one correction** | Same lantern with its handle; a chain up to the edge must be cut off. |
| `06-tabby-cat:cut-2` | tail | **not usable** | Painted the whole back half of the cat from behind, not the tail. |
| `08-mouse-waistcoat:cut-1` | tail | **usable** | Whole tail in same style and color; different curve, thin at both ends. |

- **Summary (by eye, outside the measuring):** Held things `2 of 4` usable, `1` after one correction, `1` not; tails `1 of 2` usable. A loose prop works reasonably well; a body part like a tail is harder to ask for alone.

## Graphics-card time (`manifest.json`, 322 completed entries: 319 timed jobs + 3 copied pictures)

Total known GPU time across the **`319` timed jobs** was **`119.7` minutes** (mean **`22.5 s`** per timed job; `0` unknown timings). The other `3` completed entries in `manifest.json` are the three Stage A finished pictures copied from the earlier trial (`0 s`, excluded from the averages below):

| Job group | Timed jobs | Copied | Total time | Mean / timed job |
| --- | ---: | ---: | ---: | ---: |
| Stage A finished pictures | 9 | 3 | 4.5 min | 29.9 s |
| Stage B poses, redraws & outlines | 108 | 0 | 47.6 min | 26.5 s |
| `find-head` (SAM 3.1) | 24 | 0 | 0.9 min | 2.2 s |
| `nohead` (FLUX.1 Kontext) | 24 | 0 | 18.2 min | 45.5 s |
| `nohead-outline` (BiRefNet) | 24 | 0 | 3.1 min | 7.7 s |
| `headonly` (FLUX.1 Kontext) | 24 | 0 | 18.2 min | 45.5 s |
| `find-tail` (SAM 3.1) | 10 | 0 | 0.8 min | 4.6 s |
| Slice 9 `find-parts-names` (SAM 3.1) | 24 | 0 | 2.7 min | 6.7 s |
| Slice 9 `find-parts-points` (SAM 3.1) | 24 | 0 | 2.3 min | 5.8 s |
| Slice 10 `slice10-joints` (`Qwen4-35B-A3B`) | 48 | 0 | 21.4 min | 26.8 s |
| **Total** | **319** | **3** | **119.7 min** | **22.5 s** |
