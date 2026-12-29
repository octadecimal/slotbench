# Evidence for the Animatica plans

A feasibility trial on Dec 26, 2026, and a second one on Dec 28, 2026 for [characters in parts](#characters-in-parts). The [foundation plan](../../animatica-foundation.md) and the [editor plan](../../animatica-studio.md) rely on it. It is background and not a specification: the screens to build are in the [approved mockup](../../mockups/animatica-studio/NOTES.md), and never in the trial's demo page.

| File | Shows |
| --- | --- |
| [results.md](results.md) | The whole record: methods, times, sizes, models with their hashes, and what failed |
| [trial-source.md](trial-source.md) | The trial's player, mesh, weights and particle code, for the method |
| [bend-generated-scarab.webp](bend-generated-scarab.webp) | One generated picture that bends well |
| [bend-fails-across-body.webp](bend-fails-across-body.webp) | A wave that drags the robe, beside the same wave with the arm cut out |
| [cut-generated-wizard.webp](cut-generated-wizard.webp) | The cut on generated art |
| [neutral-pose-redraws-fox.webp](neutral-pose-redraws-fox.webp) | A picture and two redraws in a neutral pose, with an orb nobody asked for |
| [parts-found-fox.webp](parts-found-fox.webp), [parts-found-robot.webp](parts-found-robot.webp) | Found parts, with duplicates and gaps |
| [parts-wave-fox.webp](parts-wave-fox.webp) | A wave with the found parts, uncorrected |
| [joints-fox.webp](joints-fox.webp) | A narrow strip painted in behind the joints |
| [particles-same-seed.webp](particles-same-seed.webp) | One coin shower with four sizes of coin sheet |
| [explosion-frames.webp](explosion-frames.webp) | A generated burst with two kinds of transparency |
| [sheen.webp](sheen.webp) | A sheen drawn live over a picture |
| [own-player-beside-spine.webp](own-player-beside-spine.webp) | Our player beside Spine's runtime |
| [small-mesh-worst-frame.webp](small-mesh-worst-frame.webp) | The worst difference between a dense mesh and one with 178 points |
| [pictures-runs.md](pictures-runs.md) | Not from the trial: the real runs of Slice 9's picture jobs, with times, memory, sizes and limits |
| [pictures-redraw-fox.webp](pictures-redraw-fox.webp) | The fox and its two redraws |
| [pictures-parts-fox.webp](pictures-parts-fox.webp) | Parts found by words beside parts found by points |
| [pictures-paint-fox.webp](pictures-paint-fox.webp) | Paint in behind a cut: before, mask and after |
| [pictures-burst.webp](pictures-burst.webp) | The 16 frames of a burst |
| [pictures-coin.webp](pictures-coin.webp) | The 12 frames of a turning coin |
| [motion-trial/RESULTS.md](motion-trial/RESULTS.md) | Slice 10 motion trial: models, settings, automatic scores, cold handoffs, and owner judgment |
| [parts-trial/RESULTS.md](parts-trial/RESULTS.md) | Slice 11 parts and joints trial: all 12 characters, 24 cutting pictures, 36 refit pairs, proposed 2.67% refit limit, head-left-behind diagnostic, separate-things verdicts, and visual review |
| [character-frog-parts.webp](character-frog-parts.webp) | From the second trial: a frog and its parts |
| [character-frog-moving.webp](character-frog-moving.webp) | The frog at rest, blinking, looking around, gathering, cheering and settling, still with hard joints |
| [character-soft-joint.webp](character-soft-joint.webp) | The frog and a raccoon turned at the arms and the head. For each, a hard joint above and a soft one below |
| [character-parrot-fails.webp](character-parrot-fails.webp) | The parrot, where the same steps failed |

The pictures are smaller WebP copies. The record is unchanged, so its links to `evidence/` and `site/` do not work here. They point into the trial's own folder.

If a file that a plan cites cannot be opened, stop and report it. See [Referenced material](../../../../AGENTS.md#referenced-material).

## Characters in parts

A second trial, on Dec 28, 2026, for Slices 11, 11b and 11c. It is in `C:\code\animatica-character-parts\` on the laptop (Strix) and on Desktop, and not in the repository because of its size. Its `README.md` says what each folder holds, and `findings.md` is the record.

| What | Files | Checksum on both machines, Dec 28, 2026 |
| --- | ---: | --- |
| `C:\code\animatica-character-parts\findings.md` | 1 | `7d416a8d2d9937d0184ece1f50525426b9a018a790d3d4725eb1e5e040a1e7f6` |
| `C:\code\animatica-character-parts`, without `node_modules` | 273 | `07d8001e6811b4fe84b038d5433fa4bfc78de7c59e082394393069485bf0260a` |

[Check the files](../../mockups/animatica-studio/NOTES.md#check-the-files) has the command for a folder's checksum. The folder is a read-only snapshot. To run the tool in `play-parts`, copy it elsewhere first.

## The whole trial

The rest is in `C:\code\animatica-trial\` on the laptop (Strix) and on Desktop, and not in the repository because of its size. It has the demo page in `site\`, every original picture, workflow and measurement in `evidence\`, the rigs, and the scripts.

| What | Files | Checksum on both machines, Dec 26, 2026 |
| --- | ---: | --- |
| `C:\code\animatica-trial\results.md`, the same as [results.md](results.md) | 1 | `1a2699c3890b8a43c85ff2f072e46fc620fec97483ad0896b5e1367c8fe264d6` |
| `C:\code\animatica-trial`, without `node_modules` | 1,163 | `39331ea715cc0651ac08e857517c543fbe7dd6130184c72483125b7ab74f9161` |

[Check the files](../../mockups/animatica-studio/NOTES.md#check-the-files) has the command for a folder's checksum.

The folder is a read-only snapshot. Nothing synchronizes the two machines. Put corrections in the plan and not in the record. The model files that the trial downloaded stay on Desktop, at the paths in the record.
