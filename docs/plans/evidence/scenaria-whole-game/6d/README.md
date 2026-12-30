# Slice 6d: Paired Mockup vs Live Captures & Clip

Captured from the isolated synthetic preview harness (`apps/scenaria/tests/whole-game-preview.ts --scene-lighting`) and the approved mockup (`docs/plans/mockups/scenaria-whole-game/6b-6d.html`, screen 3 `#night`, git blob `3d64a4c44588eebfa32349e2ffb30121b488cb90`, before its removal with this slice) at `1440×900`, `768×1024`, and `390×844` (6 paired PNGs with Night enabled at 80%, `Keep the reels bright` at 50%, and `Soft shadows from the lamp` applied), plus a short interaction clip (`night-clip.webm`).

## Paired Captures (Screen 3: Night)

| Width | Mockup | Live |
| --- | --- | --- |
| 1440×900 | [mockup-night-1440.png](mockup-night-1440.png) | [live-night-1440.png](live-night-1440.png) |
| 768×1024 | [mockup-night-768.png](mockup-night-768.png) | [live-night-768.png](live-night-768.png) |
| 390×844 | [mockup-night-390.png](mockup-night-390.png) | [live-night-390.png](live-night-390.png) |

- **Interaction clip:** [night-clip.webm](night-clip.webm) (adding a lamp, turning the scene to night, enabling soft shadows from the lamp, and dragging the lamp).

## Observed Differences

- **Existing editor shell:** Live captures show the full editor shell (`Tools`, `Tours`, `Account`, `Chat` timeline/rail, `Add light` above `Night`, and `Lamp` fields below `Night`).
- **Synthetic fixture vs mockup scene:** The live preview uses the synthetic `Whole Game` fixture (`320×180`, 80% night) rather than the mockup's `Winter lake` illustration (`1152×672`, 85% night).
- **390px picture strip:** At `390×844` with the Inspector open, the live app keeps the `44px` collapsed `Chat` rail on the left and fits the `320×180` board cleanly above the Inspector.
