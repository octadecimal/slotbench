# Slice 21a: Paired Mockup vs Live Captures

Captured from the isolated synthetic preview harness across all 8 states (`start`, `names`, `painting`, `failed`, `look`, `swap`, `check`, `done`) at `1440`, `768`, and `390` pixels (48 PNGs total).

## Comparison Table (24 Pairs)

| State | Width | Mockup | Live |
| --- | --- | --- | --- |
| `start` | 1440 | [mockup-start-1440.png](mockup-start-1440.png) | [live-start-1440.png](live-start-1440.png) |
| `start` | 768 | [mockup-start-768.png](mockup-start-768.png) | [live-start-768.png](live-start-768.png) |
| `start` | 390 | [mockup-start-390.png](mockup-start-390.png) | [live-start-390.png](live-start-390.png) |
| `names` | 1440 | [mockup-names-1440.png](mockup-names-1440.png) | [live-names-1440.png](live-names-1440.png) |
| `names` | 768 | [mockup-names-768.png](mockup-names-768.png) | [live-names-768.png](live-names-768.png) |
| `names` | 390 | [mockup-names-390.png](mockup-names-390.png) | [live-names-390.png](live-names-390.png) |
| `painting` | 1440 | [mockup-painting-1440.png](mockup-painting-1440.png) | [live-painting-1440.png](live-painting-1440.png) |
| `painting` | 768 | [mockup-painting-768.png](mockup-painting-768.png) | [live-painting-768.png](live-painting-768.png) |
| `painting` | 390 | [mockup-painting-390.png](mockup-painting-390.png) | [live-painting-390.png](live-painting-390.png) |
| `failed` | 1440 | [mockup-failed-1440.png](mockup-failed-1440.png) | [live-failed-1440.png](live-failed-1440.png) |
| `failed` | 768 | [mockup-failed-768.png](mockup-failed-768.png) | [live-failed-768.png](live-failed-768.png) |
| `failed` | 390 | [mockup-failed-390.png](mockup-failed-390.png) | [live-failed-390.png](live-failed-390.png) |
| `look` | 1440 | [mockup-look-1440.png](mockup-look-1440.png) | [live-look-1440.png](live-look-1440.png) |
| `look` | 768 | [mockup-look-768.png](mockup-look-768.png) | [live-look-768.png](live-look-768.png) |
| `look` | 390 | [mockup-look-390.png](mockup-look-390.png) | [live-look-390.png](live-look-390.png) |
| `swap` | 1440 | [mockup-swap-1440.png](mockup-swap-1440.png) | [live-swap-1440.png](live-swap-1440.png) |
| `swap` | 768 | [mockup-swap-768.png](mockup-swap-768.png) | [live-swap-768.png](live-swap-768.png) |
| `swap` | 390 | [mockup-swap-390.png](mockup-swap-390.png) | [live-swap-390.png](live-swap-390.png) |
| `check` | 1440 | [mockup-check-1440.png](mockup-check-1440.png) | [live-check-1440.png](live-check-1440.png) |
| `check` | 768 | [mockup-check-768.png](mockup-check-768.png) | [live-check-768.png](live-check-768.png) |
| `check` | 390 | [mockup-check-390.png](mockup-check-390.png) | [live-check-390.png](live-check-390.png) |
| `done` | 1440 | [mockup-done-1440.png](mockup-done-1440.png) | [live-done-1440.png](live-done-1440.png) |
| `done` | 768 | [mockup-done-768.png](mockup-done-768.png) | [live-done-768.png](live-done-768.png) |
| `done` | 390 | [mockup-done-390.png](mockup-done-390.png) | [live-done-390.png](live-done-390.png) |

## Observed Differences

- **Existing editor shell:** Live captures include the live editor toolbar (`Undo`, `Redo`, `Spin`, `History`, `Compare concept`), account/save status, chat timeline, placement controls, and narrow/phone side-pane rails. At 1440 pixels, the starting and finished scenes keep the standard 392-pixel Chat pane so the editor and guided tours retain their usual layout. The symbol screens use the 300-pixel default from the mockup. A manual resize takes precedence.
- **Seeded sets shortcut:** On `start` in the seeded synthetic preview, `Look at the three sets` appears alongside `Paint symbols for this scene` because completed sets are already seeded on the project.
- **Synthetic artwork and geometry:** Live scenes and symbol tiles render synthetic SVG-rasterized PNG fixtures with fixture scene dimensions and reel outlines rather than the mockup's hand-drawn SVG illustrations.
- **Fixture copy and notes:** Symbol names, agent check notes, and failure/progress messages come from the synthetic preview fixtures (`Lantern Cove`, `Harbor Painting`, `Harbor Failed`) rather than static mockup sample strings, with no fabricated timing or live provider/GPU calls.
- **Incomplete set count (`check`):** The live `Set 3` fixture has 5 pieces (omitting `Golden bell`), whereas the mockup `Which is which` screen illustrates 7 pieces with duplicates.
