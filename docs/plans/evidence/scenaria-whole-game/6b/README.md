# Slice 6b: Paired Mockup vs Live Captures

Captured from the isolated synthetic preview harness (`apps/scenaria/tests/whole-game-preview.ts --scene-lighting`) and the approved mockup (`docs/plans/mockups/scenaria-whole-game/6b-6d.html`, screen 1 `#tie`, git blob `3d64a4c44588eebfa32349e2ffb30121b488cb90`) across two states (`hint` — standalone lamp over a visible prop's artwork; `tied` — lamp tied to that prop) at `1440×900`, `768×1024`, and `390×844` (12 PNGs total).

## Comparison Table (6 Pairs)

| State | Width | Mockup | Live |
| --- | --- | --- | --- |
| `hint` | 1440 | [mockup-hint-1440.png](mockup-hint-1440.png) | [live-hint-1440.png](live-hint-1440.png) |
| `hint` | 768 | [mockup-hint-768.png](mockup-hint-768.png) | [live-hint-768.png](live-hint-768.png) |
| `hint` | 390 | [mockup-hint-390.png](mockup-hint-390.png) | [live-hint-390.png](live-hint-390.png) |
| `tied` | 1440 | [mockup-tied-1440.png](mockup-tied-1440.png) | [live-tied-1440.png](live-tied-1440.png) |
| `tied` | 768 | [mockup-tied-768.png](mockup-tied-768.png) | [live-tied-768.png](live-tied-768.png) |
| `tied` | 390 | [mockup-tied-390.png](mockup-tied-390.png) | [live-tied-390.png](live-tied-390.png) |

## Observed Differences

- **Out-of-scope Slice 6c and 6d controls:** The shared mockup (`6b-6d.html`) also renders the **Night** group (Slice 6d) and **Height above the ground** / ground ring (Slice 6c), which are intentionally omitted in Slice 6b.
- **Existing editor shell:** Live captures include the live editor's `Tours`, `Account`, `Solo`, `Spin`, `History`, `Compare concept`, `Chat` timeline at 1440px, and `Placement` section below `Lamp` in the Inspector.
- **Synthetic fixture vs mockup scene:** The live preview uses the synthetic `Whole Game` fixture (`320×180`, prop `Host`, initial strength `0.6`) rather than the mockup's `Winter lake` illustration (`1152×672`, prop `Lantern`, initial strength `1`).
- **Lit-piece note:** In `mockup-hint-*`, the snowman is lit by default so `A piece that carries the lamp takes its shadow from the picture.` appears below the hint; in the live fixture, no prop starts lit until the user chooses `From the light` (verified separately in tests).
