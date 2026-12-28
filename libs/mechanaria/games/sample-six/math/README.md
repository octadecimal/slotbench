# Sample Six math package

The six-symbol math for finished Mechanaria games: `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, and `top` on a 5×3 grid with five left-to-right paylines (`line`) and a scatter rule (`feature`) for three or more `top` anywhere on the grid. It pays back 96% and wins in 35% of rounds. There is no `game.json` and no `scene` yet; a later slice brings them.

| File                                         | What it is                                                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [sample-six.tar](sample-six.tar)             | A seeded `verified` export package, version 8, with its math report and replay evidence                                          |
| [identity.json](identity.json)               | The package's SHA-256 and `mathHash`                                                                                             |
| [facts.json](facts.json)                     | The math facts that the client checks the game with. The server derives them from the package, and a test there compares the two |
| [rounds/loss.json](rounds/loss.json)         | A recorded round that pays nothing and has no awards                                                                             |
| [rounds/line-win.json](rounds/line-win.json) | A recorded round with a `line` win (`low-1` on `bottom`) and no `feature`                                                        |
| [rounds/feature.json](rounds/feature.json)   | A recorded round with a `feature` win naming its three `top` cells                                                               |

The rounds are the values recorded in the package's `events.ndjson`, laid out for reading. Amounts are millionths of the wager.

## Rebuild

Emotiona's export test [sample_six.rs](../../../../emotiona/export/tests/suite/sample_six.rs) builds the package and pins its SHA-256. It reads no file here. With `SAMPLE_SIX_OUT` set, it writes `sample-six.tar`, `identity.json`, and the three recorded rounds (`rounds/loss.json`, `rounds/line-win.json`, `rounds/feature.json`), not `facts.json`. Run this from the repository root in Bash:

```sh
SAMPLE_SIX_OUT="$PWD/libs/mechanaria/games/sample-six/math" cargo test --locked -p emotiona-export --test suite sample_six
corepack pnpm --filter mechanaria-sample-six exec prettier --write math
```

Or in PowerShell:

```powershell
$env:SAMPLE_SIX_OUT = "$PWD/libs/mechanaria/games/sample-six/math"
cargo test --locked -p emotiona-export --test suite sample_six
Remove-Item Env:SAMPLE_SIX_OUT
corepack pnpm --filter mechanaria-sample-six exec prettier --write math
```

When the bytes change on purpose, the test writes `sample-six.tar`, `identity.json`, and the three recorded rounds and then fails on the old pin. Put the new SHA-256 in both tests ([sample_six.rs](../../../../emotiona/export/tests/suite/sample_six.rs) and [src/math.test.ts](../src/math.test.ts)), the new `mathHash` wherever the game pins it, and update `facts.json` to match the `math.facts` that the server's test ([sample-six-math.test.ts](../../../../../../apps/mechanaria/server/src/sample-six-math.test.ts)) expects.
