# Slice 6c: Paired Mockup vs Live Captures & Winter Synthetic Comparison

Captured from the isolated synthetic preview harness (`apps/scenaria/tests/whole-game-preview.ts --scene-lighting`) and the approved mockup (`docs/plans/mockups/scenaria-whole-game/6b-6d.html`, screen 2 `#ground`, git blob `3d64a4c44588eebfa32349e2ffb30121b488cb90`) at `1440×900`, `768×1024`, and `390×844` (6 paired PNGs), plus a synthetic winter high-lamp before/after pair (`winter-before.png`, `winter-after.png`).

## Paired Captures (Screen 2: Ground Ring)

| Width | Mockup | Live |
| --- | --- | --- |
| 1440×900 | [mockup-ground-1440.png](mockup-ground-1440.png) | [live-ground-1440.png](live-ground-1440.png) |
| 768×1024 | [mockup-ground-768.png](mockup-ground-768.png) | [live-ground-768.png](live-ground-768.png) |
| 390×844 | [mockup-ground-390.png](mockup-ground-390.png) | [live-ground-390.png](live-ground-390.png) |

## Winter Synthetic Before / After

| State | Image | Description |
| --- | --- | --- |
| Before (`height = width / 30`) | [winter-before.png](winter-before.png) | High lamp on a pole with default small height (`19.2`); its ground spot stays in the sky above `ground.top` (`150`), so the snow stays dark. |
| After (ring on ground) | [winter-after.png](winter-after.png) | High lamp with `height` (`150`) placing its ground spot on the snow below `ground.top`, lighting the snow with the pool reaching full strength at half pool depth and halo capped at two-thirds reach. |

## Observed Differences

- **Out-of-scope Slice 6d controls:** The shared mockup (`6b-6d.html`) also renders the **Night** group (Slice 6d) and night darkening on the canvas, which are intentionally omitted in Slice 6c.
- **Existing editor shell:** Live captures include the live editor's `Tours`, `Account`, `Solo`, `Spin`, `History`, `Compare concept`, `Chat` timeline at 1440px, and `Placement` section below `Lamp` in the Inspector.
- **Synthetic fixture vs mockup scene:** The live preview uses the synthetic `Whole Game` fixture (`320×180`, initial lamp at 45% height) rather than the mockup's `Winter lake` illustration (`1152×672`).
- **390px picture strip:** Both the mockup and the live app at `390×844` keep a usable picture strip above the Inspector so the user can drag the ground ring while watching `Height above the ground` and its warning update; the live app keeps its compact status bar (`Current scene · Lamp selected`) above the strip.
- **1-decimal numeric fields:** In the live app, `Reach` and `Height above the ground` display at most one decimal place while preserving exact values internally and never committing on focus/blur alone.
