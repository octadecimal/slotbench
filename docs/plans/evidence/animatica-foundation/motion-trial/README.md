# Animatica Motion Trial — Stage A Fixed Set

Recorded before any model answered any item from the fixed set (`docs/plans/animatica-foundation.md#slice-10-prove-motion-from-words`).

## Eight Subjects

| ID | Kind | Source | Origin |
| --- | --- | --- | --- |
| `gen-scarab` | Symbol | Trial | `C:/code/animatica-trial/site/art/gen-scarab.png` (Flux dev seed 430135 + BiRefNet) |
| `emerald-crown` | Symbol | New (ComfyUI) | `flux1-dev-fp8.safetensors` seed 530101 + `BiRefNet-general` |
| `gen-wizard` | Character (2-part cut) | Trial | `C:/code/animatica-trial/site/art/gen-cut-body.png` + `gen-cut-arm.png` (Flux dev seed 430132 + Kontext patch) |
| `clockwork-owl` | Character | New (ComfyUI) | `flux1-dev-fp8.safetensors` seed 530102 + `BiRefNet-general` |
| `coral-knight` | Character | New (drawn in code) | Procedural SVG rendered to 768x768 transparent RGBA via Chromium |
| `gen-lantern` | Prop | Trial | `C:/code/animatica-trial/site/art/gen-lantern.png` (Flux dev seed 430136 + BiRefNet) |
| `treasure-chest` | Prop | New (drawn in code) | Procedural SVG rendered to 768x768 transparent RGBA via Chromium |
| `gen-palm` | Background element | Trial | `C:/code/animatica-trial/site/art/gen-palm.png` (Flux dev seed 430137 + BiRefNet) |

## Fixed Set Contents

- **24 generation cases:** 8 subjects x 3 requests (`apps/animatica/trials/motion/src/fixed-set.ts`), tested with 4 versions each for both direct keyframes and the 25 known moves (`apps/animatica/trials/motion/src/moves.ts`).
- **30 change requests:** 24 movement edits + 6 live effect recipe edits (`chg-01`..`chg-30`), each paired with a companion clip to verify zero unintended edits.
- **8 hand-marked joint sets:** Stored in `apps/animatica/trials/motion/src/subjects.ts` with each subject's foreground bounding box (`subjects/bboxes.json`).
- **12 picture pairs:** 6 trial redraws (`pair-01`..`pair-06`, Fox, Parrot, Robot) and 6 controlled made-up pairs (`pair-07`..`pair-12`), each with human-written change lists.
- **Measurement rules:** See `MEASUREMENT_RULES.md`.
