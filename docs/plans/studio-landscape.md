# Studio landscape

**Status:** complete
**Area:** Emotiona

[Planning index](../plans.md)

The skyline and its Studio integration merged in #88 and #101. The optional profiling study in slice 3 was retired on December 17, 2026.

**Goal** Give Studio a quiet visual connection to slot games. At normal size the header reads as a muted blue skyline. A closer look reveals tiny slot symbols where the lines dissolve.

## Decisions

1. On 2026-12-15 the owner chose C2 for the app. Preserve its wide transition, irregular rotations and faint colors. The denser C3 and C4 studies are outside this design.
2. On 2026-12-15 the owner asked to keep the original mountains and trees, the uninterrupted 03C-1b skyline and a plain particle treatment available for later swaps.
3. On 2026-12-26 the owner approved payout curves for the sign-in page, so its graphic matches those of Scenaria, Animatica and Mechanaria. Home keeps C2.

## Parallel work

Both slices can start together. Slice 1 owns a new artwork module and its tests. Slice 2 owns the existing Landscape component, frame styles and browser coverage. Slice 1 exports `SkylineArt` from `apps/studio/src/skyline-art.tsx` with required props `variant: "c2" | "skyline" | "particles"` and `layout: "compact" | "tall"`. Slice 2 owns the typed default in `apps/studio/src/landscape.tsx`, which also accepts `"mountains"` to render the existing scene. Slice 2 can exercise layout with the approved reference and existing scene while Slice 1 builds the artwork. Integrate Slice 1 first, then verify Slice 2 against the real renderer before merging it. No temporary stand-in ships.

## Slices

### Slice 1: Draw the skyline and dissolve

- **Status:** merged in #88
- **Merge:** on green

The [SkylineArt renderer](../../apps/emotiona/studio/src/showcase/skyline-art.tsx) draws C2, uninterrupted 03C-1b and plain particles in compact and tall frames. Studio keeps its existing scene until Slice 2 connects the renderer.

Rules:

- Pass both `variant` (`c2`, `skyline` or `particles`) and `layout` (`compact` or `tall`). Position the frame and let the renderer handle the fade and the size of each symbol.
- Preserve seed 731 and the order of random draws. C2 and particles share all 174 accepted positions. The uninterrupted skyline fades only at the outer edges.
- Keep the artwork static, decorative and independent of game data. Scope paint and symbol IDs to each instance.

### Slice 2: Apply C2 across Studio and retain the original scene

- **Status:** merged in #101
- **Merge:** on green

[Landscape](../../apps/emotiona/studio/src/showcase/landscape.tsx) draws the band behind the sign-in page. It shows [payout curves](../../apps/emotiona/studio/src/showcase/payout-landscape.tsx) with a sun, taken from Emotiona's mark. Home and the offline verifier use `SkylineArt` directly for C2. The C2 skyline, original mountain scene, uninterrupted 03C-1b skyline and plain particles remain available.

Rules:

- Change `DEFAULT_LANDSCAPE` in one place to select `payout`, `c2`, `skyline`, `particles` or `mountains`. Keep the choice out of account settings and saved games.
- Use the tall layout on Welcome and compact elsewhere. Let `SkylineArt` size its symbols and apply its fade once. Keep the overlay, phone crop and optional motion specific to mountains and respect reduced motion.
- Keep the artwork decorative and independent of the selected run. It must never intercept input or change the frame boundaries.

### Slice 3: Profile the C2 skyline during run changes

- **Status:** not kept
- **Depends on:** Slice 2

Retired on 2026-12-17 during the plan audit: no slowdown was confirmed, and [Feature showcase on Welcome and Sign-in](feature-showcase.md) already isolates `<Landscape />` from carousel state.

**Outcome** Determine whether the 174 symbols in the [C2 artwork](https://github.com/octadecimal/emotiona/pull/88) affect responsiveness in the integrated Studio. No slowdown has been confirmed. Keep the static SVG as the default while measuring.

**Verify** On desktop and a physical phone, record the device, browser, viewport and build. Switch repeatedly between the same completed runs with C2 and with the uninterrupted 03C-1b skyline. Compare time from selection to the next paint, dropped frames and time spent rendering or painting the artwork. Record whether the unchanged skyline renders again and whether any difference is reproducible.

If the traces show a repeatable cost that affects interaction, recommend whether to compare a transparent WebP generated at build time while retaining the editable SVG generator. A format change and a possible particle animation are separate decisions.
