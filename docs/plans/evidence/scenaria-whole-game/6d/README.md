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

- **Preparation (atlas + mipmap upload):** `432.10 ms`
- **12-frame batch averages:** `lit 17.32 ms`, `unlit 1.27 ms`, `delta 16.04 ms`
- **Observed peak:** `Worst frame: 21.50 ms. Largest light delta: 20.50 ms.`
- *(Historical pre-subdivision-alignment run: preparation `278.40 ms`, 12-frame avg `lit 11.76 ms`, `unlit 0.71 ms`, `delta 11.05 ms`, peak `13.30 ms`.)*

Per-frame `#last` series after the 12-frame warmup (18 consecutive frame pairs, `lit` / `unlit` ms):

| Frame | Lit (ms) | Unlit (ms) | Delta (ms) |
| --- | --- | --- | --- |
| 1 | 16.50 | 0.70 | 15.80 |
| 2 | 17.10 | 2.10 | 15.00 |
| 3 | 19.40 | 1.30 | 18.10 |
| 4 | 16.00 | 3.00 | 13.00 |
| 5 | 17.20 | 1.10 | 16.10 |
| 6 | 15.30 | 1.10 | 14.20 |
| 7 | 18.80 | 0.80 | 18.00 |
| 8 | 16.60 | 1.00 | 15.60 |
| 9 | 17.10 | 1.00 | 16.10 |
| 10 | 21.40 | 1.30 | 20.10 |
| 11 | 16.80 | 0.70 | 16.10 |
| 12 | 15.60 | 1.20 | 14.40 |
| 13 | 21.50 | 1.00 | 20.50 |
| 14 | 13.90 | 1.20 | 12.70 |
| 15 | 15.70 | 1.00 | 14.70 |
| 16 | 14.70 | 1.20 | 13.50 |
| 17 | 18.80 | 0.80 | 18.00 |
| 18 | 15.20 | 1.20 | 14.00 |

## 1-Minute Night Slider + Lamp Drag WebGL Memory Check (Soft Shadows Enabled)

Measured in [scene-night.spec.ts](../../../../../apps/scenaria/tests/browser/scene-night.spec.ts) (`1440×900`, `Soft shadows from the lamp` enabled before baseline so the grouped `shadowTarget` / `clampedTargets` render targets and `floorFilter` are exercised on every cycle, `91` full slider + lamp drag cycles over 60 seconds under 3-worker Playwright execution):

- **Before enabling soft shadows:** `created: 26, deleted: 0, live: 26, liveBytes: 1209800, peakBytes: 1209800`
- **Baseline (soft shadows enabled):** `created: 34, deleted: 2, live: 32, liveBytes: 2199816, peakBytes: 2211272`
- **After 91 drag cycles (60s):** `created: 5039, deleted: 5007, live: 32, liveBytes: 2196504, peakBytes: 2303224`

**Caveats:** Measured under headless Chromium SwiftShader (software WebGL) by instrumenting `WebGLRenderingContext` / `WebGL2RenderingContext` `createTexture`, `bindTexture`, `texImage2D`, and `deleteTexture`. Live texture count (`32`) and live texture bytes (`2,196,504`, vs `2,199,816` baseline) stayed bounded across all 91 cycles. *(Historical runs: `102` cycles with `32` live textures / `2,192,280` live bytes; pre-`bounds`-mask runs recorded `28` live textures / `1,877,044` live bytes across `176` cycles and `193` standalone cycles.)*

### Small-Reach Sheet Budget on `2304×1344` Benchmark

Measured in [scene-light.test.ts](../../../../../apps/scenaria/tests/scene-light.test.ts) on `syntheticScene(true)` (`2304×1344`, `reach = 12`, full night):
- **Total sheet pixel bytes:** `433,872` bytes (eighth-scale `288×168` `nightFront` and `nightShadowFloor` with disjoint `1 px` `nightBack`/`nightFront`/`nightShadowFloor` lamp and ground-pool patches, bounded within ~2.24× a single eighth-scale sheet vs `37,158,912` bytes globally). *(Historical measurements: `620,976` bytes with `subdiv = 7` and merged gap; `677,376` bytes with earlier localized `1 px` patch.)*
- **CPU generation time:** `8.61 ms` sheet pixel generation (`9.61 ms` `drawScene` + sheet generation).
