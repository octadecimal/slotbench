# Slice 6c: Paired Mockup vs Live Captures & Winter Synthetic Comparison

Captured from the isolated synthetic preview harness (`apps/scenaria/tests/whole-game-preview.ts --scene-lighting`) and the approved mockup (`docs/plans/mockups/scenaria-whole-game/6b-6d.html`, screen 2 `#ground`, git blob `3d64a4c44588eebfa32349e2ffb30121b488cb90`) at `1440×900`, `768×1024`, and `390×844` (6 paired PNGs in the matched high tied-lamp state with Inspector open and scrolled to `Reach` and `Height above the ground`), plus the dark-warning state (`live-ground-dark-1440.png`) and a synthetic winter high-lamp before/after pair (`winter-before.png`, `winter-after.png`).

## Paired Captures (Screen 2: Ground Ring)

| Width | Mockup | Live |
| --- | --- | --- |
| 1440×900 | [mockup-ground-1440.png](mockup-ground-1440.png) | [live-ground-1440.png](live-ground-1440.png) |
| 768×1024 | [mockup-ground-768.png](mockup-ground-768.png) | [live-ground-768.png](live-ground-768.png) |
| 390×844 | [mockup-ground-390.png](mockup-ground-390.png) | [live-ground-390.png](live-ground-390.png) |

## Dark Warning & Put It on the Ground

| State | Image | Description |
| --- | --- | --- |
| Above ground (`height = 10`) | [live-ground-dark-1440.png](live-ground-dark-1440.png) | Ring sits above `ground.top` (`60`), turns yellow dashed (`.dark`), and shows `The ring is above the ground, so the ground stays dark.` with **Put it on the ground**. |

## Winter Synthetic Before / After

| State | Image | Description |
| --- | --- | --- |
| Before (`height = width / 30`) | [winter-before.png](winter-before.png) | Connected lamppost on snowy ground with default small height (`19.2`); the ground spot stays in the sky above `ground.top` (`165`), leaving the snow dark. |
| After (`height = 175`) | [winter-after.png](winter-after.png) | Identical lamppost and scene with `height` (`175`) placing the ground spot on the snow below `ground.top`, lighting the snow with the pool reaching full strength at half pool depth and halo capped at two-thirds reach. |

## Observed Differences

- **Out-of-scope Slice 6d controls:** The shared mockup (`6b-6d.html`) also renders the **Night** group (Slice 6d) and night darkening on the canvas, which are intentionally omitted in Slice 6c.
- **Existing editor shell:** Live captures include the live editor's `Tours`, `Account`, `Solo`, `Spin`, `History`, `Compare concept`, `Chat` timeline at 1440px, and `Placement` section below `Lamp` in the Inspector.
- **Synthetic fixture vs mockup scene:** The live preview uses the synthetic `Whole Game` fixture (`320×180`, `Host` in its original place, standalone lamp moved up to `world Y ≈ 41` and near `Host` horizontally before tying, with `Height above the ground = 95`) rather than the mockup's `Winter lake` illustration (`1152×672`).
- **390px picture strip:** At `390×844` with the Inspector open, the live app keeps the `44px` collapsed `Chat` rail on the left and fits the full `320×180` board cleanly inside the remaining `346px` strip above the Inspector (no right-edge clipping of `Host`, status, hint, or right-edge lamp), whereas the mockup's `.la-peek` spans the full `390px` width inside the Inspector scroll container.
- **1-decimal numeric fields:** In the live app, `Reach` (`106.7`) and `Height above the ground` display at most one decimal place while preserving exact values internally, updating live during ring drags, and never committing on focus/blur alone.
- **Flame and ground-ring touch targets:** The ground ring (`.scene-lamp-ring`, `z-index: 2`) uses a `44×44` hit region around its centered `32×14` visual ring when separated. The flame handle (`.scene-lamp-mark`, `z-index: 3`) uses a `16×12` hit region rather than `44×44` so that when the flame and ring coincide (at `minHeight` or lower-edge clamping), the central `16×12` flame and the outer `44×44` ring rims remain independently reachable without blocking nearby props or phone gestures.
- **Visible flame size and note font size:** Live `.scene-lamp-mark::before` draws a `12×12` flame circle inside the `16×12` target (vs the mockup's `16×16` `.la-mark::before`), keeping the flame compact relative to the ring. Both live and mockup `.la-note` use `color: var(--color-muted)`, while the live Inspector uses `font-size: var(--text-label)` (`12px`, matching the existing editor's secondary note styling) versus `13px` in the mockup.
