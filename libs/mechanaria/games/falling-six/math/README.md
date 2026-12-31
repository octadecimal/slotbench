# Falling Six math package

The six-symbol cascading math for Mechanaria games: `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, and `top` on a 5×3 grid with five left-to-right paylines (`line`), a scatter rule (`feature`) for three or more `top` anywhere on the grid, and `cascade` up to 8 times on Evaluator 8. It pays back 96%, pays something in 43% of rounds, and has three or more wins in a row in at least one round in 15, with no round reaching the eighth fall.

| File                                                 | What it is                                                                              |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [falling-six.tar](falling-six.tar)                   | A seeded `verified` export package, version 8, with its math report and replay evidence |
| [identity.json](identity.json)                       | The package's SHA-256 and `mathHash`                                                    |
| [rounds/loss.json](rounds/loss.json)                 | A recorded round that pays nothing and has no awards                                    |
| [rounds/feature.json](rounds/feature.json)           | A recorded round with a `feature` win naming its `top` cells                            |
| [rounds/big-win.json](rounds/big-win.json)           | A recorded big-win round (`>= 8x` wager) with at least four wins in a row               |
| [rounds/one-win.json](rounds/one-win.json)           | A recorded round with one winning step (and no `feature`)                               |
| [rounds/two-wins.json](rounds/two-wins.json)         | A recorded round with two wins in a row (and no `feature`)                              |
| [rounds/just-the-bet.json](rounds/just-the-bet.json) | A recorded round whose total payout is exactly the bet (`1000000`)                      |

The rounds are the values recorded in the package's `events.ndjson`, laid out for reading. Amounts are millionths of the wager.

## Rebuild

Emotiona's export test [falling_six.rs](../../../../emotiona/export/tests/suite/falling_six.rs) builds the package and pins its SHA-256. It reads no file here. With `FALLING_SIX_OUT` set, it writes `falling-six.tar`, `identity.json`, and the six recorded rounds. Run this from the repository root in PowerShell:

```powershell
$env:FALLING_SIX_OUT = "$PWD/libs/mechanaria/games/falling-six/math"
cargo test --locked -p emotiona-export --test suite falling_six
Remove-Item Env:FALLING_SIX_OUT
corepack pnpm exec prettier --write libs/mechanaria/games/falling-six/math
```
