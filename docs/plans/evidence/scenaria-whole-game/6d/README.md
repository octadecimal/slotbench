# Slice 6d: Paired Mockup vs Live Captures & Clip

Captured from the isolated synthetic preview harness (`apps/scenaria/tests/whole-game-preview.ts --scene-lighting`) and the approved mockup (`docs/plans/mockups/scenaria-whole-game/6b-6d.html`, screen 3 `#night`, git blob `3d64a4c44588eebfa32349e2ffb30121b488cb90`, before its removal with this slice) at identical dimensions `1440×900`, `768×1024`, and `390×844` (6 paired PNGs with Night enabled at `85%`, `Keep the reels bright` at `50%`, and `Soft shadows from the lamp` applied on both sides), plus a desktop interaction clip (`night-clip.webm`).

## Paired Captures (Screen 3: Night)

| Width | Mockup | Live |
| --- | --- | --- |
| 1440×900 | [mockup-night-1440.png](mockup-night-1440.png) | [live-night-1440.png](live-night-1440.png) |
| 768×1024 | [mockup-night-768.png](mockup-night-768.png) | [live-night-768.png](live-night-768.png) |
| 390×844 | [mockup-night-390.png](mockup-night-390.png) | [live-night-390.png](live-night-390.png) |

- **Interaction clip:** [night-clip.webm](night-clip.webm) (1280×800 recording of a 1440×900 session: adding a lamp, dragging `Day to night` from Day to 85%, clicking `Soft shadows from the lamp`, and dragging the lamp in the canvas).

## Observed Differences

- **Existing editor shell:** Live captures show the full editor shell (`Tools`, `Tours`, `test` account, `Sign out`, and the `Chat` timeline/rail), while the mockup renders the top review header above a standalone shell.
- **Synthetic fixture vs mockup scene:** The live preview uses the synthetic `Whole Game` fixture (`320×180`, 16 layers) rather than the mockup's `Winter lake` illustration (`1152×672`, 7 layers). At `1440×900` and `768×1024` both `Layers` and `Night` (`85%` / `50%`) are visible together without scrolling `Layers` away; at `390×844` the live Inspector is scrolled to show the complete `Night` group (`Day to night 85%`, `Keep the reels bright 50%`, `Color of the night`, soft shadows text, `Back to day`) matching the `390×844` mockup capture.
- **Soft shadows state:** Both mockup and live captures have `Soft shadows from the lamp` applied (`The pieces cast soft shadows from the lamp...`) so the Night group matches Screen 3's lit state; in the live `1440×900` and `390×844` captures `Lamp` is selected (showing its ground ring), whereas `768×1024` has no selection (`Nothing selected`).
- **390px picture strip:** At `390×844` with the Inspector open, the live app keeps the `44px` collapsed `Chat` rail on the left and fits the `320×180` board cleanly above the Inspector.

## Measuring Page (`?night` at `390×844`) Per-Frame Timings

Measured in [scene-light.spec.ts](../../../../../apps/scenaria/tests/browser/scene-light.spec.ts) on the synthetic measurement page (`apps/scenaria/tools/scene-light/index.html?night`, `2304×1344` synthetic benchmark scene, `390×844` viewport, headless Chromium SwiftShader software WebGL):

- **Preparation (atlas + mipmap upload):** `278.40 ms`
- **12-frame batch averages:** `lit 11.76 ms`, `unlit 0.71 ms`, `delta 11.05 ms`
- **Observed peak:** `Worst frame: 13.30 ms. Largest light delta: 12.50 ms.`

Per-frame `#last` series after the 12-frame warmup (18 consecutive frame pairs, `lit` / `unlit` ms):

| Frame | Lit (ms) | Unlit (ms) | Delta (ms) |
| --- | --- | --- | --- |
| 1 | 11.50 | 0.40 | 11.10 |
| 2 | 11.00 | 1.00 | 10.00 |
| 3 | 11.80 | 0.70 | 11.10 |
| 4 | 11.30 | 0.80 | 10.50 |
| 5 | 11.50 | 0.40 | 11.10 |
| 6 | 10.60 | 0.80 | 9.80 |
| 7 | 12.70 | 0.40 | 12.30 |
| 8 | 12.20 | 1.20 | 11.00 |
| 9 | 12.70 | 0.40 | 12.30 |
| 10 | 10.60 | 0.90 | 9.70 |
| 11 | 13.00 | 0.50 | 12.50 |
| 12 | 12.20 | 1.00 | 11.20 |
| 13 | 11.70 | 0.50 | 11.20 |
| 14 | 10.90 | 0.60 | 10.30 |
| 15 | 11.60 | 0.50 | 11.10 |
| 16 | 13.30 | 0.80 | 12.50 |
| 17 | 10.00 | 0.50 | 9.50 |
| 18 | 12.40 | 0.90 | 11.50 |

## 1-Minute Night Slider + Lamp Drag WebGL Memory Check (Soft Shadows Enabled)

Measured in [scene-night.spec.ts](../../../../../apps/scenaria/tests/browser/scene-night.spec.ts) (`1440×900`, `Soft shadows from the lamp` enabled before baseline so the grouped `shadowTarget` / `clampedTargets` render targets and `floorFilter` are exercised on every cycle, `176` full slider + lamp drag cycles over 60 seconds):

- **Before enabling soft shadows:** `created: 24, deleted: 0, live: 24, liveBytes: 1149444, peakBytes: 1149444`
- **Baseline (soft shadows enabled):** `created: 30, deleted: 2, live: 28, liveBytes: 1877044, peakBytes: 1888500`
- **After 176 drag cycles (60s):** `created: 5838, deleted: 5810, live: 28, liveBytes: 1877044, peakBytes: 1888500`

**Caveats:** Measured under headless Chromium SwiftShader (software WebGL) by instrumenting `WebGLRenderingContext` / `WebGL2RenderingContext` `createTexture`, `bindTexture`, `texImage2D`, and `deleteTexture`. Live texture count (`28`) and live texture bytes (`1,877,044`) stayed unchanged across all 176 cycles. (A subsequent standalone `scene-night.spec.ts` run after the final test-only edit recorded `193` cycles with the same `beforeSoft`/`baseline` and `after: created: 6399, deleted: 6371, live: 28, liveBytes: 1877044, peakBytes: 1888500`.)

### Small-Reach Sheet Budget on `2304×1344` Benchmark

Measured in [scene-light.test.ts](../../../../../apps/scenaria/tests/scene-light.test.ts) on `syntheticScene(true)` (`2304×1344`, `reach = 12`, full night):
- **Total sheet pixel bytes:** `677,376` bytes (eighth-scale `288×168` `nightFront` and `nightShadowFloor` with localized `1px` `nightBack`/`nightFront`/`nightShadowFloor` lamp patch, bounded within ~3.5× single-sheet eighth-scale budget vs `37,158,912` bytes globally).
- **CPU generation time:** `15.04 ms` sheet pixel generation (`15.88 ms` `drawScene` + sheet generation).
