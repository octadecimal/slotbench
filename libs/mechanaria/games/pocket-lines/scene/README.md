# The Pocket Lines scene

The client and studio open this game's `scene.json` and use the pictures in its asset manifest. Every picture named by the scene must be in that manifest.

Scenaria and Mechanaria compare the independent [shared fixture](../../../../shared/scene/fixtures) with `reference.png` outside the reel area. That comparison uses the fixture's scene and pictures.

| File                      | Holds                                                                      |
| ------------------------- | -------------------------------------------------------------------------- |
| `scene.json`              | The scene that Pocket Lines plays                                          |
| `art/*.svg`               | The source of each image                                                   |
| `../assets/images/*.png`  | The images, drawn from the SVG files at their own size                     |
| `../assets/manifest.json` | Which file holds each image and sound. The client loads only what it lists |

## Elements

A module finds a part by its name under the element that its `root` points to.

| Element                                         | Its parts, by name                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| `reel-area`                                     | `cells`, the reel area itself                                         |
| `spin-button`, `bet-minus`, `bet-plus`          | `face`                                                                |
| `balance-readout`, `bet-readout`, `win-readout` | `label` above and `value` below. Text goes there                      |
| `win-outlines`                                  | None. It is clear, covers the reel area, and is in front of the frame |

`label` and `win-outlines` have clear art, because Scenaria's format has no empty element. Their size is what text and drawings must fit.
