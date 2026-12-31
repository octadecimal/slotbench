import { segmentedClassName } from "@slotbench/ui/segmented";
import { Button } from "@slotbench/ui/button";
import { FeatureActions } from "./feature-editor/controls";
import { useState } from "react";
import { defaultDimensions } from "../round-contract/composed";
import type { GridDimensions } from "../round-contract/composed";
import {
  gridActions,
  gridActionsV8,
  maxGridActions,
  maxGridRepeats,
  maxGridWeight,
  maxUntilNoWinRepeats,
  repeatsV8,
} from "../round-contract/grid-effects";
import type {
  GridEffectActionV8,
  GridEffectsConfigV8,
} from "../round-contract/grid-effects";
import { classicWinRules } from "../round-contract/win-rules";
import {
  activeCells,
  fullLayoutFor,
  isActive,
} from "../round-contract/topology";
import type { Layout } from "../round-contract/topology";
import { formatAmount } from "../round-player/frame";
import { FeatureTest } from "./feature-test";
import { draftDimensions } from "../model/grid-dimensions";
import { StageInspector } from "../stage-kit/inspector-slot";
import { withoutGridEffects } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";

const labels = {
  mystery: "Mystery replacement",
  expand: "Expand on reel",
  hold: "Hold sticky cells",
  collect: "Collect weighted coins",
  remove: "Remove symbols",
  refill: "Refill empty cells",
} as const satisfies Record<(typeof gridActions)[number], string>;

const repeatLabels: Readonly<Record<(typeof repeatsV8)[number], string>> = {
  none: "No repeat (actions only)",
  respin: "Respin unheld cells",
  cascade: "Remove wins and cascade",
};

const views = ["Flow", "Rules", "Test"] as const;
type Edit = (label: string, change: (draft: LinesDraft) => unknown) => void;

function actionLabel(kind: GridEffectActionV8["kind"]): string {
  if (kind === "lock") return "Lock weighted coins";
  return labels[kind];
}

export function gridEffectsNeedsRefill(config: {
  readonly repeat: GridEffectsConfigV8["repeat"];
  readonly actions: readonly Pick<GridEffectActionV8, "kind">[];
}): boolean {
  return (
    config.repeat !== "none" ||
    config.actions.some(
      (action) => action.kind === "mystery" || action.kind === "refill",
    )
  );
}

export function normalizeGridEffectsForSave(
  config: GridEffectsConfigV8,
  symbols: readonly LinesSymbol[],
): GridEffectsConfigV8 {
  const needsRefill = gridEffectsNeedsRefill(config);
  const untilNoWin = config.repeat === "cascade" && config.untilNoWin === true;
  const limit = untilNoWin
    ? maxUntilNoWinRepeats
    : config.repeat === "none"
      ? 0
      : Math.max(1, Math.min(maxGridRepeats, config.limit));
  const refill = needsRefill
    ? config.refill && config.refill.length > 0
      ? config.refill
      : symbols.map(({ id }) => [id, 1] as [string, number])
    : undefined;
  return {
    repeat: config.repeat,
    limit,
    ...(untilNoWin && { untilNoWin: true }),
    ...(refill !== undefined && refill.length > 0 ? { refill } : {}),
    actions: config.actions,
  };
}

function centerActiveCell(
  dimensions: GridDimensions,
  layout: Layout,
): readonly [number, number] {
  const center: readonly [number, number] = [
    Math.floor(dimensions.reels / 2),
    Math.floor(dimensions.rows / 2),
  ];
  if (isActive(layout, center)) return center;
  return activeCells(layout)[0] ?? [0, 0];
}

export function enableGridEffects(draft: LinesDraft): LinesDraft {
  const dimensions = draftDimensions(draft);
  const layout = draft.winRules?.layout ?? fullLayoutFor(dimensions);
  const [column, row] = centerActiveCell(dimensions, layout);
  return {
    ...draft,
    ...(!draft.winRules && {
      winRules: classicWinRules,
      autoGridEffectsWinRules: true,
    }),
    gridEffects: {
      repeat: "respin",
      limit: 2,
      refill: draft.symbols
        .filter(({ enabled }) => enabled)
        .map(({ id }) => [id, 1]),
      actions: [
        {
          id: "hold-center",
          kind: "hold",
          select: { kind: "position", column, row },
        },
      ],
    },
  };
}

export function defaultFeatureGridEffects(
  draft: LinesDraft,
): GridEffectsConfigV8 {
  const dimensions = draftDimensions(draft);
  const layout = draft.winRules?.layout ?? fullLayoutFor(dimensions);
  const wildSymbol = draft.winRules?.wilds[0]?.symbolId;
  const [column, row] = centerActiveCell(dimensions, layout);
  return {
    repeat: "none",
    limit: 0,
    actions: [
      {
        id: "sticky-hold",
        kind: "hold",
        select: wildSymbol
          ? { kind: "symbol", id: wildSymbol }
          : { kind: "position", column, row },
        scope: "feature",
      },
    ],
  };
}

function RepeatRules({
  config,
  symbols,
  save,
}: {
  config: GridEffectsConfigV8;
  symbols: readonly LinesSymbol[];
  save: (config: GridEffectsConfigV8) => void;
}) {
  const [repeat, setRepeat] = useState<GridEffectsConfigV8["repeat"]>(
    config.repeat,
  );
  const [untilNoWin, setUntilNoWin] = useState<boolean>(
    config.repeat === "cascade" && config.untilNoWin === true,
  );
  const [limit, setLimit] = useState<number>(
    config.repeat === "none"
      ? 0
      : config.repeat === "cascade" && config.untilNoWin === true
        ? maxUntilNoWinRepeats
        : Math.max(1, Math.min(maxGridRepeats, config.limit)),
  );
  const needsRefill = gridEffectsNeedsRefill({
    repeat,
    actions: config.actions,
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const activeUntilNoWin = repeat === "cascade" && untilNoWin;
        const nextLimit = activeUntilNoWin
          ? maxUntilNoWinRepeats
          : repeat === "none"
            ? 0
            : Number(fields.get("limit"));
        const nextRefill = needsRefill
          ? symbols
              .map(
                ({ id }) =>
                  [id, Number(fields.get(`weight-${id}`))] as [string, number],
              )
              .filter(([, weight]) => weight > 0)
          : undefined;
        const nextConfig: GridEffectsConfigV8 = {
          repeat,
          limit: nextLimit,
          ...(activeUntilNoWin && { untilNoWin: true }),
          ...(nextRefill !== undefined ? { refill: nextRefill } : {}),
          actions: config.actions,
        };
        save(nextConfig);
      }}
    >
      <div className="studio-feature-fields">
        <label>
          Repeat behavior
          <select
            name="repeat"
            value={repeat}
            onChange={(event) => {
              const next = repeatsV8.find(
                (item) => item === event.currentTarget.value,
              );
              if (!next) return;
              setRepeat(next);
              if (next !== "cascade") {
                setUntilNoWin(false);
                setLimit((current) =>
                  next === "none"
                    ? 0
                    : Math.max(1, Math.min(maxGridRepeats, current || 2)),
                );
              } else {
                setLimit((current) =>
                  untilNoWin
                    ? maxUntilNoWinRepeats
                    : Math.max(1, Math.min(maxGridRepeats, current || 2)),
                );
              }
            }}
          >
            {repeatsV8.map((option) => (
              <option key={option} value={option}>
                {repeatLabels[option]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Repeat limit
          <input
            name="limit"
            type="number"
            min={repeat === "none" ? 0 : 1}
            max={
              repeat === "none"
                ? 0
                : repeat === "cascade" && untilNoWin
                  ? maxUntilNoWinRepeats
                  : maxGridRepeats
            }
            value={
              repeat === "none"
                ? 0
                : repeat === "cascade" && untilNoWin
                  ? maxUntilNoWinRepeats
                  : limit
            }
            disabled={repeat === "none" || (repeat === "cascade" && untilNoWin)}
            onChange={(event) => setLimit(Number(event.currentTarget.value))}
            required={
              repeat !== "none" && !(repeat === "cascade" && untilNoWin)
            }
          />
        </label>
      </div>
      {repeat === "cascade" && (
        <div className="studio-feature-fields">
          <label>
            <input
              type="checkbox"
              name="untilNoWin"
              checked={untilNoWin}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setUntilNoWin(checked);
                setLimit(
                  checked
                    ? maxUntilNoWinRepeats
                    : Math.min(maxGridRepeats, limit || 2),
                );
              }}
            />{" "}
            Until no win (32-fall safety bound)
          </label>
        </div>
      )}
      <p className="studio-feature-notice">
        {repeat === "none"
          ? "Actions run once before Win Rules with no repeat loop."
          : repeat === "cascade" && untilNoWin
            ? "Cascades continue until a losing grid, up to a 32-fall safety bound. A losing grid after fall 32 settles normally; a further win after fall 32 fails the round without crediting that win or drawing again. Requires Pay once per symbol Win Rules and excludes Hold and Lock actions."
            : "Cascades stop when no unheld winning cells remain or at the repeat limit, settling the spin cleanly."}
      </p>
      {needsRefill && (
        <>
          <h3>Replacement and refill weights</h3>
          <div className="studio-feature-weights">
            {symbols.map(({ id, name }) => (
              <label key={id}>
                {name} weight
                <input
                  name={`weight-${id}`}
                  type="number"
                  min={0}
                  max={maxGridWeight}
                  defaultValue={
                    config.refill?.find(([symbol]) => symbol === id)?.[1] ??
                    (config.refill ? 0 : 1)
                  }
                  required
                />
              </label>
            ))}
          </div>
        </>
      )}
      <div className="studio-preview-actions">
        <Button type="submit" variant="primary" wrap>
          Apply repeat and weights
        </Button>
      </div>
    </form>
  );
}

function ActionForm({
  action,
  symbols,
  dimensions = defaultDimensions,
  allowFeatureScope,
  allowLock = false,
  defaultLockSymbolId,
  save,
}: {
  action: GridEffectActionV8;
  symbols: readonly LinesSymbol[];
  dimensions?: GridDimensions;
  allowFeatureScope: boolean;
  allowLock?: boolean;
  defaultLockSymbolId?: string;
  save: (action: GridEffectActionV8) => void;
}) {
  const availableKinds: readonly GridEffectActionV8["kind"][] = allowLock
    ? gridActionsV8
    : gridActions;
  const editableKind: GridEffectActionV8["kind"] =
    action.kind === "lock" && !allowLock ? "hold" : action.kind;
  const [kind, setKind] = useState<GridEffectActionV8["kind"]>(editableKind);
  const [select, setSelect] = useState(action.select.kind);
  const [holdScope, setHoldScope] = useState<"spin" | "feature">(
    allowFeatureScope && action.kind === "hold" && action.scope === "feature"
      ? "feature"
      : "spin",
  );
  const [coins, setCoins] = useState(
    () =>
      action.values ??
      ([
        ["1000000", 3],
        ["2000000", 2],
        ["5000000", 1],
      ] as [string, number][]),
  );
  const initial = action.select;
  function updateCoin(
    index: number,
    update: (coin: [string, number]) => [string, number],
  ) {
    setCoins(
      coins.map((coin, position) => (position === index ? update(coin) : coin)),
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const symbol = fields.get("symbol");
        const selection =
          select === "symbol"
            ? {
                kind: select,
                id:
                  typeof symbol === "string"
                    ? symbol
                    : (defaultLockSymbolId ?? symbols[0]?.id ?? ""),
              }
            : select === "position"
              ? {
                  kind: select,
                  column: Number(fields.get("column")) - 1,
                  row: Number(fields.get("row")) - 1,
                }
              : { kind: select };
        save({
          id: action.id,
          kind,
          select: selection,
          ...((kind === "collect" || kind === "lock") && { values: coins }),
          ...(kind === "lock" && { scope: "feature" as const }),
          ...(kind === "hold" &&
            allowFeatureScope &&
            holdScope === "feature" && { scope: "feature" as const }),
        });
      }}
    >
      <div className="studio-feature-fields">
        <label>
          Action
          <select
            value={kind}
            onChange={(event) => {
              const next = availableKinds.find(
                (item) => item === event.target.value,
              );
              if (!next) return;
              setKind(next);
              if (next === "refill" && select === "symbol") setSelect("all");
              if (next === "lock") setSelect("symbol");
            }}
          >
            {availableKinds.map((item) => (
              <option key={item} value={item}>
                {actionLabel(item)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Select cells
          <select
            value={select}
            onChange={(event) => {
              const next = (
                ["all", "random", "position", "symbol"] as const
              ).find((item) => item === event.target.value);
              if (next) setSelect(next);
            }}
          >
            <option value="all">All eligible cells</option>
            <option value="random">One random eligible cell</option>
            <option value="position">Specific cell</option>
            {kind !== "refill" && (
              <option value="symbol">Matching symbol</option>
            )}
          </select>
        </label>
        {kind === "hold" && allowFeatureScope && (
          <label>
            Hold duration
            <select
              name="scope"
              value={holdScope}
              onChange={(event) =>
                setHoldScope(
                  event.currentTarget.value === "feature" ? "feature" : "spin",
                )
              }
            >
              <option value="spin">This spin only</option>
              <option value="feature">
                {allowLock
                  ? "Sticky across Hold & Spin"
                  : "Sticky across Free Spins"}
              </option>
            </select>
          </label>
        )}
        {select === "symbol" && (
          <label>
            Matching symbol
            <select
              name="symbol"
              defaultValue={
                initial.kind === "symbol"
                  ? initial.id
                  : (defaultLockSymbolId ?? symbols[0]?.id)
              }
            >
              {symbols.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {select === "position" && (
          <>
            <label>
              Column
              <input
                name="column"
                type="number"
                min={1}
                max={dimensions.reels}
                defaultValue={
                  initial.kind === "position"
                    ? Math.min(dimensions.reels, initial.column + 1)
                    : 1
                }
                required
              />
            </label>
            <label>
              Row
              <input
                name="row"
                type="number"
                min={1}
                max={dimensions.rows}
                defaultValue={
                  initial.kind === "position"
                    ? Math.min(dimensions.rows, initial.row + 1)
                    : 1
                }
                required
              />
            </label>
          </>
        )}
      </div>
      {kind === "hold" && !allowFeatureScope && (
        <p className="studio-feature-notice">
          Base game holds stay fixed across repeats on the current spin.
        </p>
      )}
      {(kind === "collect" || kind === "lock") && (
        <>
          <p className="studio-feature-notice">
            {kind === "lock"
              ? "Each matching unheld coin locks for the duration of Hold & Spin, resets the respin counter, and settles on exit. Enter values in millionths of the paid wager (1,000,000 = 1×)."
              : "Each selected coin is removed and credits one weighted value. Enter values in millionths of the paid wager (1,000,000 = 1×)."}
          </p>
          {coins.map(([value, weight], index) => (
            <div className="studio-feature-fields" key={index}>
              <label>
                Coin {index + 1} value
                <input
                  type="number"
                  value={value}
                  min={1}
                  max={1_000_000_000_000}
                  required
                  onChange={(event) =>
                    updateCoin(index, ([, weight]) => [
                      event.target.value,
                      weight,
                    ])
                  }
                />
              </label>
              <label>
                Coin {index + 1} weight
                <input
                  type="number"
                  value={weight || ""}
                  min={1}
                  max={maxGridWeight}
                  required
                  onChange={(event) =>
                    updateCoin(index, ([value]) => [
                      value,
                      Number(event.target.value),
                    ])
                  }
                />
              </label>
            </div>
          ))}
          <div className="studio-preview-actions">
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={coins.length >= 8}
              onClick={() => setCoins([...coins, ["", 1]])}
            >
              Add coin value
            </Button>
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={coins.length <= 1}
              onClick={() => setCoins(coins.slice(0, -1))}
            >
              Remove last coin value
            </Button>
          </div>
        </>
      )}
      <div className="studio-preview-actions">
        <Button type="submit" wrap>
          Apply action
        </Button>
      </div>
    </form>
  );
}

export function GridEffectsConfigForm({
  config,
  symbols,
  dimensions = defaultDimensions,
  allowFeatureScope,
  allowLock = false,
  requiredLockSymbolId,
  onRestoreDefaultLock,
  onSave,
}: {
  config: GridEffectsConfigV8;
  symbols: readonly LinesSymbol[];
  dimensions?: GridDimensions;
  allowFeatureScope: boolean;
  allowLock?: boolean;
  requiredLockSymbolId?: string;
  onRestoreDefaultLock?: () => void;
  onSave: (label: string, next: GridEffectsConfigV8) => void;
}) {
  function commit(label: string, next: GridEffectsConfigV8) {
    onSave(label, normalizeGridEffectsForSave(next, symbols));
  }
  function move(index: number, offset: number) {
    const actions = config.actions.slice();
    const previous = actions[index];
    const next = actions[index + offset];
    if (!previous || !next) return;
    actions[index + offset] = previous;
    actions[index] = next;
    commit("Reorder grid actions", { ...config, actions });
  }

  const totalLocks = config.actions.filter(
    (action) => action.kind === "lock",
  ).length;
  const triggerLocks = requiredLockSymbolId
    ? config.actions.filter(
        (action) =>
          action.kind === "lock" &&
          action.select.kind === "symbol" &&
          action.select.id === requiredLockSymbolId,
      ).length
    : 0;
  const lockConstraintViolated =
    requiredLockSymbolId !== undefined &&
    (totalLocks !== 1 || triggerLocks !== 1);
  const requiredSymbolName = requiredLockSymbolId
    ? (symbols.find(({ id }) => id === requiredLockSymbolId)?.name ??
      requiredLockSymbolId)
    : "";

  return (
    <>
      {lockConstraintViolated && (
        <div className="studio-feature-warning" role="alert">
          Hold &amp; Spin requires exactly one Lock weighted coins action
          targeting {requiredSymbolName}.
          {onRestoreDefaultLock && (
            <div className="studio-preview-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={onRestoreDefaultLock}
              >
                Restore default Lock action
              </Button>
            </div>
          )}
        </div>
      )}
      <RepeatRules
        key={JSON.stringify([
          config.repeat,
          config.limit,
          config.untilNoWin ?? false,
          config.refill,
          config.actions.map((a) => a.kind),
        ])}
        config={config}
        symbols={symbols}
        save={(next) => commit("Edit grid repeat and weights", next)}
      />
      <h3>Ordered grid actions</h3>
      <p className="studio-feature-notice">
        {allowLock
          ? `Actions run in order before Win Rules. Keep exactly one Lock weighted coins action targeting ${requiredSymbolName || "the Hold & Spin trigger symbol"}.`
          : allowFeatureScope
            ? "Actions run in order before Win Rules, including after each refill or respin. Feature-scoped holds persist across Free Spins."
            : "Actions run in order before Win Rules, including after each refill or respin. Sticky cells stay fixed for this spin."}
      </p>
      <ol className="studio-grid-effect-actions">
        {config.actions.map((action, index) => (
          <li key={action.id}>
            <fieldset>
              <legend>
                {index + 1}. {actionLabel(action.kind)}
                {action.kind === "lock"
                  ? " (Hold & Spin)"
                  : action.kind === "hold" && action.scope === "feature"
                    ? allowLock
                      ? " (Sticky across Hold & Spin)"
                      : " (Sticky across Free Spins)"
                    : ""}
              </legend>
              <ActionForm
                key={JSON.stringify([
                  action,
                  dimensions.reels,
                  dimensions.rows,
                  allowFeatureScope,
                  allowLock,
                ])}
                action={action}
                symbols={symbols}
                dimensions={dimensions}
                allowFeatureScope={allowFeatureScope}
                allowLock={allowLock}
                {...(requiredLockSymbolId !== undefined && {
                  defaultLockSymbolId: requiredLockSymbolId,
                })}
                save={(next) =>
                  commit("Edit grid action", {
                    ...config,
                    actions: config.actions.map((item) =>
                      item.id === action.id ? next : item,
                    ),
                  })
                }
              />
              <div className="studio-preview-actions">
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  disabled={index === 0}
                  aria-label={`Move action ${index + 1} up`}
                  onClick={() => move(index, -1)}
                >
                  Move up
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  disabled={index === config.actions.length - 1}
                  aria-label={`Move action ${index + 1} down`}
                  onClick={() => move(index, 1)}
                >
                  Move down
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  aria-label={`Remove action ${index + 1}`}
                  onClick={() =>
                    commit("Remove grid action", {
                      ...config,
                      actions: config.actions.filter(
                        (item) => item.id !== action.id,
                      ),
                    })
                  }
                >
                  Remove action
                </Button>
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
      <div className="studio-preview-actions">
        <Button
          type="button"
          wrap
          disabled={config.actions.length >= maxGridActions}
          onClick={() =>
            commit("Add grid action", {
              ...config,
              actions: [
                ...config.actions,
                {
                  id: `action-${crypto.randomUUID()}`,
                  kind: "mystery",
                  select: { kind: "random" },
                },
              ],
            })
          }
        >
          Add action
        </Button>
      </div>
    </>
  );
}

export function GridEffectsEditor({
  value,
  config,
  edit,
  revisionId,
  onEnableFreeSpins,
  onEnableHoldSpin,
}: {
  value: LinesDraft;
  config: GridEffectsConfigV8;
  edit: Edit;
  revisionId: number;
  onEnableFreeSpins?: () => void;
  onEnableHoldSpin?: () => void;
}) {
  const [view, setView] = useState<(typeof views)[number]>("Flow");
  const symbols = value.symbols.filter(({ enabled }) => enabled);
  function change(label: string, next: GridEffectsConfigV8) {
    edit(label, (current) => ({ ...current, gridEffects: next }));
  }

  return (
    <>
      <StageInspector title="Inspector">
        <div className="studio-feature-inspector">
          <h2>Grid effects</h2>
          <p>
            Actions run in order before Win Rules, including after each refill
            or respin.
          </p>
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>Repeat behavior</span>
              <b>
                {config.repeat === "cascade"
                  ? config.untilNoWin
                    ? "Cascade (until no win)"
                    : "Cascade"
                  : config.repeat === "respin"
                    ? "Respin"
                    : "None"}
              </b>
            </div>
            <div className="studio-feature-row">
              <span>{config.untilNoWin ? "Safety bound" : "Repeat limit"}</span>
              <b>{config.limit}</b>
            </div>
            <div className="studio-feature-row">
              <span>Ordered actions</span>
              <b>{config.actions.length}</b>
            </div>
          </div>
          {view !== "Rules" && (
            <Button
              type="button"
              variant="secondary"
              wrap
              className="studio-preview-full"
              onClick={() => setView("Rules")}
            >
              Edit grid rules
            </Button>
          )}
          {view !== "Test" && (
            <Button
              type="button"
              variant="secondary"
              wrap
              className="studio-preview-full"
              onClick={() => setView("Test")}
            >
              Test round →
            </Button>
          )}
        </div>
      </StageInspector>

      <div className="studio-feature-head">
        <h2>Grid effects</h2>
        <div
          className={segmentedClassName()}
          role="group"
          aria-label="Feature views"
        >
          {views.map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={view === name}
              onClick={() => setView(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {view === "Flow" && (
        <>
          <ol className="studio-grid-effect-flow" aria-label="Grid effect flow">
            <li>Reveal starting grid</li>
            {config.actions.map((action) => (
              <li key={action.id}>
                {actionLabel(action.kind)}
                {action.kind === "hold" && action.scope === "feature"
                  ? " (Free Spins)"
                  : ""}
                {action.values &&
                  ` (${action.values.map(([amount]) => formatAmount(BigInt(amount))).join(", ")})`}
              </li>
            ))}
            <li>Evaluate and credit Win Rules</li>
            <li>
              {config.repeat === "cascade"
                ? config.untilNoWin
                  ? `Remove accepted wins, drop and refill until no win · safety bound ${config.limit}`
                  : `Remove accepted wins, drop and refill · up to ${config.limit}`
                : config.repeat === "respin"
                  ? `Respin unheld cells · up to ${config.limit}`
                  : "No repeat · settle spin"}
            </li>
            <li>Settle round</li>
          </ol>
          <div className="studio-preview-actions">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setView("Rules")}
            >
              Edit grid rules
            </Button>
          </div>
        </>
      )}
      {view === "Rules" && (
        <GridEffectsConfigForm
          config={config}
          symbols={symbols}
          dimensions={draftDimensions(value)}
          allowFeatureScope={false}
          onSave={change}
        />
      )}
      {view === "Test" && <FeatureTest key={revisionId} value={value} />}
      <FeatureActions
        canEnable={symbols.length > 0}
        onEnableFreeSpins={onEnableFreeSpins}
        onEnableHoldSpin={onEnableHoldSpin}
        disable={[
          {
            label: "Disable Grid effects",
            onClick: () => edit("Disable Grid Effects", withoutGridEffects),
          },
        ]}
      />
    </>
  );
}
