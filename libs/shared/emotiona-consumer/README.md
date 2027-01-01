# `@emotiona/consumer`

Zero-runtime-dependency TypeScript/JavaScript SDK for verifying, sampling, and replaying Emotiona `.tar` consumer export archives (`v1` illustrative, `v2`–`v9` seeded, feature, composed per-bucket, and visual-kit packages, and `v10` state-conditioned round-counter packages) completely offline in browsers, Node.js, Deno, Bun, and WebGL JS bridges.

- **Zero runtime dependencies (`dependencies: {}`)**: pure synchronous FIPS 180-4 SHA-256, strict POSIX USTAR framing, canonical UTF-8 JSON/NDJSON validation, exact `BigInt` rational `Share` math, unbiased weighted sampling, and headless round playback.
- **No async Web Crypto or Node-only imports**: runs identically in insecure HTTP LAN origins, strict CSP sandboxes, workers, and server runtimes.

## Quick start: synchronous archive verification

```ts
import { readFileSync } from "node:fs";
import { verifyArchive, formatSharePercent } from "@emotiona/consumer";

const bytes = new Uint8Array(readFileSync("game-export.tar"));
const result = verifyArchive(bytes);

if (!result.ok) {
  console.error(
    `Verification failed at stage "${result.error.stage}": ${result.error.message}`,
  );
  process.exit(1);
}

const { archive, report } = result;
console.log("Archive kind:", archive.kind, "version:", archive.version);
console.log("Checks:", report.checks);

if (archive.kind === "run-package") {
  console.log("mathHash:", archive.mathHash);
  console.log("planHash:", archive.planHash);
  console.log("runHash:", archive.runHash);
  console.log("RTP:", formatSharePercent(archive.odds.rtp, 2));
}
```

In a browser `<input type="file">` or drag-and-drop handler:

```ts
import { verifyArchive } from "@emotiona/consumer";

async function onDropTarFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = verifyArchive(bytes);
  if (!result.ok) {
    throw new Error(`${result.error.stage}: ${result.error.message}`);
  }
  return result.archive;
}
```

## Unbiased weighted sampling (`PoolSampler` & `computePoolStats`)

`PoolSampler` constructs exact single-stage common-denominator `BigInt` cumulative tables (enforcing Rust's `MAX_INTEGER_BITS = 16_384` cap) and uses bit-masked rejection sampling (`MAX_ATTEMPTS = 64`) matching `libs/emotiona/contract/src/generation/sampling.rs::bounded`—eliminating IEEE-754 floating-point drift and modulo bias.

### Node.js RGS server (CSPRNG or deterministic audit seed)

```ts
import { randomBytes } from "node:crypto";
import {
  PoolSampler,
  computePoolStats,
  deriveSeedFromString,
  formatSharePercent,
  verifyArchive,
} from "@emotiona/consumer";

const verified = verifyArchive(tarBytes);
if (!verified.ok) throw new Error(verified.error.message);

const sampler = new PoolSampler(verified.archive);
const stats = computePoolStats(verified.archive);

console.log(
  `RTP ${formatSharePercent(stats.rtp)} · Hit rate ${formatSharePercent(stats.hitRate)} · VI ${stats.volatilityIndex.toFixed(2)}`,
);

// Production CSPRNG spin (Node crypto.randomBytes):
const liveSpin = sampler.sampleRandom(
  (len) => new Uint8Array(randomBytes(len)),
);
console.log(
  "Credited payout (1e6 = 1x):",
  liveSpin.payout,
  "poolIndex:",
  liveSpin.poolIndex,
);

// Deterministic QA / compliance replay spin:
const qaSeed = deriveSeedFromString("session-42-audit");
const spin0 = sampler.sampleBySeed(qaSeed, 0n);
const spin1 = sampler.sampleBySeed(qaSeed, 1n);
```

### Browser offline playtest (Web Crypto CSPRNG)

```ts
const sampler = new PoolSampler(archive);
// Defaults to globalThis.crypto.getRandomValues when no provider is passed:
const spin = sampler.sampleRandom();
```

## Headless round playback (`RoundPlayerController` & `projectRoundTimeline`)

`projectRoundTimeline` and `RoundPlayerController` are framework-agnostic and emit immutable `RoundFrame` snapshots covering `1..=8 × 1..=8` grids, staggered/masked `layout`s, Free Spins (`feature-entered` / `feature-exited` / `modePath`), scoped `variables` (`round` / `feature` / `spin`), `grid-transformed` before/after diffs, Locked Coins (`heldCells`, `held`, `lockedValues`, `collected`), `win-rules-evaluated` / `wins-evaluated` highlights, and `maximumReturn` settlement metadata.

### PixiJS / HTML5 Canvas integration example

```ts
import {
  RoundPlayerController,
  isCellActive,
  type RoundFrame,
} from "@emotiona/consumer";

function renderFrameToCanvas(ctx: CanvasRenderingContext2D, frame: RoundFrame) {
  const { reels, rows } = frame.dimensions;
  const tile = 72;
  ctx.clearRect(0, 0, reels * tile, rows * tile);

  for (let reel = 0; reel < reels; reel += 1) {
    for (let row = 0; row < rows; row += 1) {
      if (!isCellActive(frame.layout, frame.dimensions, reel, row)) {
        continue; // Staggered or masked-out cell
      }
      const key = `${reel},${row}`;
      const symbolId = frame.grid?.[reel]?.[row] ?? null;
      const isWin = frame.winningCellKeys.has(key);
      const lockedCoin = frame.lockedValues.get(key);

      ctx.strokeStyle = isWin ? "#4ade80" : "#334155";
      ctx.strokeRect(reel * tile + 4, row * tile + 4, tile - 8, tile - 8);
      if (symbolId !== null) {
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(symbolId, reel * tile + 12, row * tile + 32);
      }
      if (lockedCoin !== undefined) {
        ctx.fillStyle = "#facc15";
        ctx.fillText(
          `${Number(lockedCoin) / 1_000_000}x`,
          reel * tile + 12,
          row * tile + 54,
        );
      }
    }
  }
}

const controller = RoundPlayerController.fromArchive(archive, spin.poolIndex, {
  baseStepMs: 400,
  speed: 1,
});

const unsubscribe = controller.subscribe((state) => {
  renderFrameToCanvas(canvasCtx, state.frame);
});

controller.play();

// When unmounting or switching rounds, release timers and listeners:
// unsubscribe();
// controller.dispose();
```

For PixiJS or Phaser scenes, replace `renderFrameToCanvas` with sprite texture updates from `state.frame.grid`, highlight glow filters from `state.frame.winningCellKeys`, coin badges from `state.frame.lockedValues`, and reel/cell transition animations from `state.frame.transformation`. You can also pass a custom `scheduler` (`{ setTimeout, clearTimeout }`) for deterministic unit tests or game-loop-driven timers.

## Cascade multipliers

A base game can pay more with each winning grid of a cascade. `archive.math.cascadeMultipliers` holds the steps in order, such as `[1, 2, 3, 5]`, and is absent for games without them. The last step holds, the next paid spin starts again, and features do not use the list.

Each winning grid records a `variable-set` event with scope `spin` and id `cascade-multiplier` before its credits. Every `award-applied` amount already includes the step, so never multiply it again. Candidate amounts and coin credits are not multiplied. `verifyArchive` checks the steps and the credits against the list.

## Marker collect

A Collect action can name a marker. It runs only when the marker shows on the starting grid, and multiplies the coins it collects by the number of active marker cells on that grid. With no marker it selects and draws nothing, and the coins stay on the grid. Marker collect games have one paid grid, without features, repeats or alternate wagers.

Such a game declares the `scaled-collect` capability. `archive.math.markerCollects` holds each guarded action with its marker and coin table. Its `grid-transformed` event carries `subtotal`, the coin sum, and `markerCount`, so `collected` is their product. The following credit already includes the count, so never multiply it again. `verifyArchive` recomputes the count from the starting grid and the sum from the recorded draws, and checks the credit. In a marker game it also checks every recorded grid action, guarded or not, against its frozen settings and draws: order, selected cells, grid changes, held cells and amount. It also rejects a package that leaves out an action the grid, held cells and starting markers required, unless the hard cap ended the round first. It does not rerun the seed; Rust seeded replay checks the drawn values.

## Reel shift

A reel shift game credits the revealed grid first. If a marker is one stop above an eligible reel, all matching reels move down together and a second evaluation pays the resulting grid. The move uses no additional draws. A hard cap on the original grid ends the round before the shift.

The `reel-shift` capability requires `grid-transformations`. `archive.math.reelShift` retains the marker, eligible reel indices and frozen strips. The transformation gives `reelMoves` as ordered `[reel, originalStop, finalStop]` triples. All three indices are zero-based. The verifier checks the moves, windows and sequence of evaluations and credits against the frozen definition and recorded draws. Playback exposes the same triples, including when the visible symbols are identical.

## Symbol conversion

Free Spins collect markers from each revealed grid. Every three unlock the next of four symbol types and add two spins. All copies of the unlocked types show the destination symbol before that reveal is scored.

The `symbol-conversion` capability requires `feature-transitions`, `scoped-variables` and `grid-transformations`. `archive.math.symbolConversion` retains the marker, the ordered sources and the destination. Each feature spin records `conversion-progress` when it changes, then `spins-remaining` when a stage is crossed, then one `symbol-convert` transformation when cells change. `verifyArchive` recounts the markers and rebuilds every converted grid from the reveals. It does not check the reveals against the strips; Rust seeded replay does.

## Symbol drops

A symbol drop game pays its paylines, then removes every visible value symbol together. Each is worth its fixed value times the collectors visible on that board. The other symbols fall, and each reel fills from the stops above its previous top stop. This repeats until no symbol is due to leave. One draw per reel covers the whole round.

A winning run is known by the strip stops of its first three tiles. Each such trio earns only its longest run in a spin: a longer run is credited the difference, while its candidate keeps the full award, and a shorter or equal run is credited nothing.

The `symbol-drops` capability requires `grid-transformations`. `archive.math.symbolDrops` retains the collector, values, leave setting, strips, paylines and line awards. A drop records two `grid-transformed` operations, each named by `operation` and using that name as `action`, without draws or holds. `positions` lists only the cells whose symbol changed.

- `symbol-leave` empties the value cells and carries `subtotal`, `markerCount` (possibly zero) and `collected`. Any collection is credited as `grid-<sequence>.collection` before the fall. These fields do not need `scaled-collect`.
- `symbol-fall` collects nothing and carries `reelMoves` for moved reels only, as `[reel, previousTopStop, newTopStop]`. These do not need `reel-shift`.

Choose checks, labels and motion by `operation`: an author's own action may have either name. The verifier rebuilds every board, winning run, trio balance, count and drop up to the end of the round or the hard cap, and rejects anything missing, extra or changed.

## Visual Kit (`v9`): themes and symbol artwork

A `v9` archive adds `visual-kit.json` and its artwork in `assets/<sha256>.<png|webp|svg>`. A kit works with every kind of game, including alternate wagers, and never changes the math identity.

`verifyArchive` checks the canonical manifest, that its symbol IDs exist in some mode of the game, that the manifest and the archive list the same assets, and that each asset matches its digest, MIME type, and dimensions. PNG and WebP images must be static and have no trailing bytes. SVG must be in Emotiona's canonical sanitized form, without scripts, event handlers, styles, or external references.

The verified kit is `archive.visualKit`, which is `undefined` for earlier versions. `report.checks["visual-kit"]` holds its result. A kit failure reports `error.stage` as `"supplements"`.

Render artwork only through `<img src>`. Never insert SVG bytes into the page as markup, and never put artwork in an `<object>`, `<embed>`, or `<iframe>`.

```ts
import {
  createVisualKitObjectUrls,
  themeKitCssVars,
  type VerifiedVisualKit,
} from "@emotiona/consumer";

function mountKit(root: HTMLElement, visualKit: VerifiedVisualKit) {
  const { manifest } = visualKit;
  for (const [name, value] of Object.entries(
    themeKitCssVars(manifest.themeKit),
  )) {
    root.style.setProperty(name, value); // for example --tk-cell-bg
  }

  const { urls, revoke } = createVisualKitObjectUrls(visualKit);
  for (const { name, artwork } of manifest.symbols) {
    if (artwork === undefined) continue; // Draw the symbol's icon or name instead.
    const img = document.createElement("img");
    img.src = urls.get(artwork.assetId)!;
    img.alt = name;
    img.style.objectFit = artwork.fit ?? manifest.themeKit.defaultArtworkFit;
    root.append(img);
  }
  return revoke; // Call this when the kit leaves the page.
}
```

`createVisualKitObjectUrls` needs `img-src blob:` in a Content Security Policy. Without object URLs, for example in server-rendered HTML, use `assetToDataUri(asset)` with an asset from `visualKit.assets` and allow `img-src data:`.

## State-conditioned round-counter packages (`v10`) and paid-consumer host responsibilities

A `v10` archive (`archive.kind === "round-counter-package"`) carries a bounded `0..6` counter across paid rounds (converting at `7` via Mystery and resetting to `0`, discarding excess). It contains `manifest.json`, `definition.json`, `state-table.json`, `pool.ndjson`, and `events.ndjson` (version `2` stateful rounds).

- **Offline verification (`verifyArchive`)** verifies exact rational unit row sums (`sum(exitProbabilities) = 1/1`), exact group masses (`count / totalCombinations`), exact stationary weights (`pi^T * P = pi^T` on the recurrent class reachable from `0`, including periodic chains), `stationaryRtp`, `stationaryHitRate`, distinct-seed coverage per positive `(entry, exit, payout)` group, and cross-file ledger consistency between `pool.ndjson` and `events.ndjson` (version `2`, `snapshotId === mathHash`, `wager`, `seed`, `roundCounter.{entry,exit}`, and `total === payout`).
- **Two-stage unbiased sampling (`StatefulPoolSampler`)** samples for the player's current entry state (`0..6`) by first choosing a positive `(exit, payout)` group using its exact `BigInt` rational group mass and then choosing uniformly among the distinct retained seeds in that group. Independent-spin variance estimates (`computePoolStats`) are intentionally disabled; use `archive.stateTable.stationaryRtp`, `stationaryHitRate`, and per-state `meanReturn`.
- **Paid-consumer host responsibilities (`StatefulRoundHost` & `StatefulRoundStore`):**
  1. Persist the counter (`0..6`), wallet debit/credit, and settlement record inside a **single atomic transaction** (`StatefulRoundStore.runTransaction`) keyed by `(player, gameRevision, normalizedStake)` and original `roundId`. Start at `0` and restore on resume or when returning to an earlier stake.
  2. Reject stale `gameRevision` or stale `expectedEntryCounter` before debiting, drawing, or advancing state.
  3. Commit wager debit, payout settlement, and counter update atomically under the original `roundId`.
  4. Make retries idempotent under the original `roundId`: returning the exact original settlement without another debit, award, or counter advance, and rejecting conflicting parameters on an already-settled `roundId`.
  5. Roll back counter, wallet, and settlement completely if commit or round execution fails mid-flight.

```ts
import {
  InMemoryTransactionalRoundStore,
  StatefulRoundHost,
  verifyArchive,
} from "@emotiona/consumer";

const verified = verifyArchive(v10TarBytes);
if (!verified.ok || verified.archive.kind !== "round-counter-package") {
  throw new Error("Expected a verified v10 round-counter package");
}

// Production hosts implement StatefulRoundStore backed by a SQL/ACID transaction;
// InMemoryTransactionalRoundStore is a serializing transactional reference store.
const store = new InMemoryTransactionalRoundStore({
  defaultBalanceMicros: 100_000_000n,
});
const host = new StatefulRoundHost(verified.archive, store);

const entry = await host.getCounter(
  "player-1",
  verified.archive.mathHash,
  1_000_000n,
);
const settlement = await host.playRound({
  roundId: "spin-0001",
  playerId: "player-1",
  gameRevision: verified.archive.mathHash,
  normalizedStakeMicros: 1_000_000n,
  expectedEntryCounter: entry,
});
```

## Offline verification boundary

Every `verifyArchive` result includes `report.offlineBoundary` describing the exact cryptographic boundary:

- **Verified offline in TypeScript (`@emotiona/consumer`):**
  1. Strict POSIX USTAR framing, per-file byte limits, zero block padding, and 1024-byte zero trailer.
  2. SHA-256 digests and exact byte lengths for every archive entry.
  3. Canonical UTF-8 JSON/NDJSON syntax, sorted keys, `u32` numeric tokens, and evaluator-keyed record limits.
  4. All cryptographic SHA-256 identities (`mathHash`, `planHash`, `runHash`, `distributionHash`) and `checkpointSha256`.
  5. Exact `BigInt` rational distribution math (`totalMass = 1/1`), hit rate, RTP, conditional weights, and seed shortfall rules.
  6. Byte-exact `math-report.json` and `replay-evidence.json` supplement verification.
  7. Visual Kit manifest, symbol and asset references, content-addressed digests, and PNG, WebP, and canonical SVG artwork.
  8. Complete round event ledger invariants, running totals, capability bindings, and settlement consistency.
- **Rust release gate only (`libs/emotiona/export::read_run_package`):**
  - Deterministic producer RNG seed-to-event re-execution against the Rust evaluators remains the Rust release gate's responsibility.

## Paid round failure handling and idempotent refunds

Wallet debit, settlement, and refund accounting belong to the host integrating this package.

When a paid round cannot complete—for example, when an **Until no win** cascade still has a winning grid after fall 32 (`grid_repeat_limit`) or when a round reaches its step budget (`round_step_limit`)—a paid consumer must:

1. Log the original wager ID and the failure reason (together with the math hash and seed or session/spin reference).
2. Return the debited stake to the player's balance **exactly once** and pay **no award** (discarding any provisional credits from earlier falls).
3. Record the terminal failed settlement under the original wager ID so any duplicate delivery or retry with the same wager ID returns the exact same failure without issuing a second refund or performing a new draw.
