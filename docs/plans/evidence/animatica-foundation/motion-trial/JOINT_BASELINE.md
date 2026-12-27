# Joint Placement Baseline and Trial Comparison

**Freeze SHA-256:** `fb90c3e8bf375df59391bf84ec2dde13df3726a9cbd5df309c926e1b1db04aa7`
**Overall `placeJoints` baseline mean normalized error:** `0.1815`

Rule: for each hand-marked joint, the shapes-only baseline error (`placeJoints` from `@slotbench/motion/build`) is the Euclidean distance to its nearest baseline joint, divided by the subject's foreground bounding-box height (`bbox.height`).

## Baseline Numbers (`placeJoints`)

| Subject | BBox Height | Mean Norm Error | Per-Bone Nearest Norm Error |
| --- | ---: | ---: | --- |
| `gen-scarab` | 707 | `0.1636` | `root`: 0.1795, `shell`: 0.1408, `crest`: 0.1705 |
| `emerald-crown` | 594 | `0.1465` | `root`: 0.3191, `crown`: 0.0666, `finial`: 0.0538 |
| `gen-wizard` | 738 | `0.1940` | `root`: 0.3628, `body`: 0.0589, `head`: 0.2320, `arm`: 0.1224 |
| `clockwork-owl` | 688 | `0.2040` | `root`: 0.4629, `body`: 0.1287, `head`: 0.0604, `left_wing`: 0.1817, `right_wing`: 0.1861 |
| `coral-knight` | 576 | `0.1919` | `root`: 0.4197, `body`: 0.1823, `head`: 0.0895, `trident_arm`: 0.0761 |
| `gen-lantern` | 720 | `0.1706` | `root`: 0.1924, `housing`: 0.0576, `tassel`: 0.2618 |
| `treasure-chest` | 459 | `0.1939` | `root`: 0.2516, `lid`: 0.1362 |
| `gen-palm` | 705 | `0.1875` | `root`: 0.3341, `trunk`: 0.1435, `canopy`: 0.0848 |

## Comparison with `C:/code/animatica-trial/generated-rigs.mjs`

- **`gen-scarab`:** Trial had `root (385,672)`, `shell (384,477)`, `crest (383,292)`. Ours has `root (385,660)`, `shell (385,465)`, `crest (385,245)`. Reason for difference: `crest` is placed higher at the head/horn base (`y=245` vs `292`) rather than mid-emerald, so turning `crest` bends the head and horns without distorting the gem.
- **`gen-wizard` (`mascot`):** Trial had `root (397,729)`, `torso (405,494)`, `head (397,239)`, `shoulder (302,284)`, `forearm (321,365)`. Ours has `root (388,705)`, `body (388,400)`, `head (392,235)`, `arm (322,312)`. Reason for difference: `body` is placed at the waist belt (`y=400`) rather than lower robe (`y=494`), and `arm` is a single cut-part pivot at the front shoulder (`322,312`) because `gen-wizard-arm` is one cut part.
- **`gen-lantern`:** Trial had `root (380,528)`, `case (381,474)`, `tassel (380,579)` (pivoting from mid/bottom). Ours has `root (378,45)`, `housing (378,225)`, `tassel (378,555)`. Reason for difference: `root` is at the top chain hanger (`y=45`) and `housing` at the top of the lantern body (`y=225`) so the lantern swings as a pendulum from its chain.
- **`gen-palm`:** Trial had `root (327,729)`, `trunk (355,603)`, `crown (403,247)`. Ours has `root (355,695)`, `trunk (412,475)`, `canopy (385,245)`. Reason for difference: `root` is centered on the trunk base (`x=355` vs left root `327`) and `trunk` is at the mid-trunk curve (`y=475` vs `603`) for natural wind bending.
