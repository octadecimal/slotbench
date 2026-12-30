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
- **Synthetic fixture vs mockup scene:** The live preview uses the synthetic `Whole Game` fixture (`320×180`, 16 layers) rather than the mockup's `Winter lake` illustration (`1152×672`, 7 layers). Because live `Layers` has 16 rows, at `390×844` `Layers` fills the visible Inspector fold above `Night`, whereas at `1440×900` and `768×1024` both `Layers` and `Night` (`85%` / `50%`) are visible together without scrolling `Layers` away.
- **Soft shadows state:** Both mockup and live captures have `Soft shadows from the lamp` applied (`The pieces cast soft shadows from the lamp...`) so the Night group matches Screen 3's lit state; in the live `1440×900` capture the `Lamp` row is selected (showing its ground ring), whereas `768×1024` and `390×844` have no selection (`Nothing selected`), matching the mockup.
- **390px picture strip:** At `390×844` with the Inspector open, the live app keeps the `44px` collapsed `Chat` rail on the left and fits the `320×180` board cleanly above the Inspector; the mockup scrolls the iframe down to `Night` when `.fill('85')` focuses the slider.
