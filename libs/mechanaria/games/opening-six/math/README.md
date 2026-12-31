# Opening Six math package

The math for Mechanaria games in which reels open: `low-1`, `low-2`, `low-3`, `high-1`, `high-2`, and `top` on a 5×3 grid with five left-to-right paylines (`line`) on Evaluator 8. `top` lies only on the three middle reels, stands for every other symbol, pays nothing of its own, and fills its whole reel after the reels have landed. There is no special win. It pays back exactly 96%, pays something in 29% of rounds, and opens a reel in about one round in 4.5.

| File                                                 | What it is                                                                              |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [opening-six.tar](opening-six.tar)                   | A seeded `verified` export package, version 8, with its math report and replay evidence |
| [identity.json](identity.json)                       | The package's SHA-256 and `mathHash`                                                    |
| [rounds/loss.json](rounds/loss.json)                 | A round with no opening that pays nothing                                               |
| [rounds/loss-open.json](rounds/loss-open.json)       | A round with one open reel that pays nothing                                            |
| [rounds/one-open.json](rounds/one-open.json)         | A round with one open reel that pays more than the bet                                  |
| [rounds/two-open.json](rounds/two-open.json)         | A round with two open reels that pays more than the bet                                 |
| [rounds/big-win.json](rounds/big-win.json)           | A round with three open reels                                                           |
| [rounds/just-the-bet.json](rounds/just-the-bet.json) | A round with an opening whose total is exactly the bet (`1000000`)                      |

The rounds are the values recorded in the package's `events.ndjson`. Amounts are millionths of the wager.

## Rebuild

Emotiona's export test [opening_six.rs](../../../../emotiona/export/tests/suite/opening_six.rs) builds the package and pins its SHA-256. It reads no file here. With `OPENING_SIX_OUT` set, it writes `opening-six.tar`, `identity.json`, and the six recorded rounds. Run this from the repository root in PowerShell:

```powershell
$env:OPENING_SIX_OUT = "$PWD/libs/mechanaria/games/opening-six/math"
cargo test --locked -p emotiona-export --test suite opening_six
Remove-Item Env:OPENING_SIX_OUT
corepack pnpm exec prettier --write libs/mechanaria/games/opening-six/math
```
