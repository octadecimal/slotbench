import { Button } from "@slotbench/ui/button";
import { useState } from "react";
import type { LinesDraft } from "../model/lines-draft";
import { draftDimensions } from "../model/lines-draft";
import { multiplier } from "../model/paytable-model";
import { awardUnits } from "../round-contract/resolution-exact";
import type { GridEffectsConfigV8 } from "../round-contract/grid-effects";
import {
  maxSymbolDrops,
  symbolDropCount,
  type SymbolDropsConfig,
} from "../round-contract/symbol-drops";
import { activeCells } from "../round-contract/topology";
import { classicWinRules } from "../round-contract/win-rules";

export type SymbolDropsView = "Win Rules" | "Paylines" | "Paytable" | "Reels";

interface Blocker {
  readonly message: string;
  readonly view?: SymbolDropsView;
}

const maxValue = 1_000_000_000_000n;

const enabledIds = (draft: LinesDraft) =>
  draft.symbols.filter(({ enabled }) => enabled).map(({ id }) => id);

const hasAward = (draft: LinesDraft, symbol: string) =>
  draft.awards.some((award) => award.symbolId === symbol);

/** Everything the game still needs before it can use these settings. */
function symbolDropsBlockers(
  draft: LinesDraft,
  config: GridEffectsConfigV8,
  drops: SymbolDropsConfig | undefined,
): readonly Blocker[] {
  const blockers: Blocker[] = [];
  const add = (message: string, view?: SymbolDropsView) =>
    blockers.push({ message, ...(view && { view }) });
  const dimensions = draftDimensions(draft);

  if (
    draft.source === "independent" ||
    draft.freeSpins ||
    draft.holdSpin ||
    draft.activeWagerModeId !== undefined ||
    draft.wagerModes?.some(({ enabled }) => enabled)
  ) {
    add(
      "Symbol drops requires cyclic reels on an ordinary paid spin without features.",
    );
  }
  if (
    config.repeat !== "none" ||
    config.actions.length > 0 ||
    config.roundCounter ||
    config.reelShift
  ) {
    add(
      "Set Repeat behavior to No repeat and turn off other grid actions first.",
    );
  }
  if (dimensions.reels < 3) add("The grid needs at least three reels.");
  const layout = draft.winRules?.layout;
  if (
    layout &&
    activeCells(layout).length !== dimensions.reels * dimensions.rows
  ) {
    add("Every grid cell must be active.");
  }

  const rules = draft.winRules ?? classicWinRules;
  const [rule, ...others] = rules.rules;
  if (rule?.kind === "line" && rule.minimum === 1) {
    add(
      "Classic Win Rules start at one match. Set the minimum to 3 and remove awards for one or two matches.",
      "Win Rules",
    );
  }
  if (
    others.length > 0 ||
    rule?.kind !== "line" ||
    rule.direction !== "left-to-right" ||
    (rule.minimum !== 1 && rule.minimum !== 3) ||
    rule.within !== "highest-per-path" ||
    !rule.overlap ||
    rule.exclusive
  ) {
    add(
      "Use one left-to-right Line rule with a minimum of three, the highest award per line, overlap and no exclusivity.",
      "Win Rules",
    );
  }
  if (rules.wilds.length > 0 || rules.multipliers.length > 0) {
    add("Remove wilds and symbol multipliers.", "Win Rules");
  }
  if (
    draft.lines.some(
      (line) => line.enabled !== false && new Set(line.rows).size > 1,
    )
  ) {
    add("Use only paylines that stay on one row.", "Paylines");
  }
  if (draft.awards.some(({ count }) => count < 3)) {
    add("Remove awards for one or two matches.", "Paytable");
  }
  if (
    draft.awards.some((award) =>
      draft.awards.some(
        (other) =>
          other.symbolId === award.symbolId &&
          other.count > award.count &&
          Number(other.multiplier) < Number(award.multiplier),
      ),
    )
  ) {
    add("An award may not fall as a run grows.", "Paytable");
  }

  if (!drops) {
    const enabled = enabledIds(draft);
    if (enabled.length < 2 || enabled.every((id) => hasAward(draft, id))) {
      add(
        "Value symbols have no line awards. Keep at least one enabled symbol without awards, besides the collector.",
        "Paytable",
      );
    }
    return blockers;
  }
  const isValue = (symbol: string) =>
    drops.values.some(([value]) => value === symbol);
  if (drops.values.some(([symbol]) => hasAward(draft, symbol))) {
    add("Value symbols cannot have line awards.", "Paytable");
  }
  for (const [reel, strip] of draft.strips.entries()) {
    if (strip.filter((symbol) => !isValue(symbol)).length < dimensions.rows) {
      add(
        `Reel ${reel + 1} needs at least ${dimensions.rows} stops that stay.`,
        "Reels",
      );
      continue;
    }
    for (let stop = 0; stop < strip.length; stop += 1) {
      const count = symbolDropCount(strip, isValue, stop, dimensions.rows);
      if (count > maxSymbolDrops) {
        add(
          `Reel ${reel + 1} from stop ${stop + 1} would drop ${count} times. The limit is ${maxSymbolDrops}.`,
          "Reels",
        );
        break;
      }
    }
  }
  return blockers;
}

function Blockers({
  blockers,
  onOpenView,
  alert = false,
}: {
  blockers: readonly Blocker[];
  onOpenView: ((view: SymbolDropsView) => void) | undefined;
  alert?: boolean;
}) {
  const views = [...new Set(blockers.flatMap(({ view }) => view ?? []))];
  if (blockers.length === 0) return null;
  return (
    <div role={alert ? "alert" : "note"}>
      <ul className="studio-note">
        {blockers.map(({ message }) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
      <div className="studio-preview-actions">
        {onOpenView &&
          views.map((view) => (
            <Button
              key={view}
              type="button"
              variant="secondary"
              onClick={() => onOpenView(view)}
            >
              Open {view}
            </Button>
          ))}
      </div>
    </div>
  );
}

function ValueInput({
  symbol,
  name,
  amount,
  onCommit,
}: {
  symbol: string;
  name: string;
  amount: string;
  onCommit: (symbol: string, text: string) => void;
}) {
  const saved = multiplier(BigInt(amount));
  const [text, setText] = useState(saved);
  const commit = () => {
    if (text !== saved) onCommit(symbol, text);
  };
  return (
    <label>
      Value of {name} (× wager)
      <input
        className="studio-reel-shift-control"
        inputMode="decimal"
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
    </label>
  );
}

function valueUnits(text: string): string | undefined {
  try {
    const units = BigInt(awardUnits([text.trim()], "exact"));
    return units >= 1n && units <= maxValue ? units.toString() : undefined;
  } catch {
    return undefined;
  }
}

const sortValues = (values: SymbolDropsConfig["values"]) =>
  [...values].sort(([left], [right]) => (left < right ? -1 : 1));

export function SymbolDropsFields({
  value,
  config,
  change,
  onOpenView,
}: {
  value: LinesDraft;
  config: GridEffectsConfigV8;
  change: (label: string, next: GridEffectsConfigV8) => void;
  onOpenView: ((view: SymbolDropsView) => void) | undefined;
}) {
  const [rejected, setRejected] = useState<readonly Blocker[]>([]);
  const drops = config.symbolDrops;
  const symbols = value.symbols.filter(({ enabled }) => enabled);
  const nameOf = (id: string) =>
    symbols.find((symbol) => symbol.id === id)?.name ?? id;

  function save(label: string, next: SymbolDropsConfig) {
    const blockers = symbolDropsBlockers(value, config, next);
    setRejected(blockers);
    if (blockers.length === 0) {
      change(label, { ...config, symbolDrops: next });
    }
  }

  function enable() {
    // Start from the first pair that every reel allows.
    const candidates = symbols
      .filter(({ id }) => !hasAward(value, id))
      .flatMap((plain) =>
        symbols
          .filter(({ id }) => id !== plain.id)
          .map((collector): SymbolDropsConfig => ({
            collector: collector.id,
            values: [[plain.id, "1000000"]],
          })),
      )
      .map((drops) => ({
        drops,
        blockers: symbolDropsBlockers(value, config, drops),
      }));
    const chosen =
      candidates.find(({ blockers }) => blockers.length === 0) ?? candidates[0];
    if (!chosen) return;
    setRejected(chosen.blockers);
    if (chosen.blockers.length === 0) {
      change("Enable symbol drops", {
        repeat: "none",
        limit: 0,
        actions: [],
        symbolDrops: chosen.drops,
      });
    }
  }

  const chosen = new Set(drops?.values.map(([symbol]) => symbol));
  const free = symbols.filter(
    ({ id }) =>
      !chosen.has(id) && id !== drops?.collector && !hasAward(value, id),
  );

  function editValue(symbol: string, text: string) {
    if (!drops) return;
    const units = valueUnits(text);
    if (units === undefined) {
      setRejected([{ message: "Enter a value from 0.000001× to 1000000×." }]);
      return;
    }
    save("Change symbol drop value", {
      ...drops,
      values: drops.values.map(
        ([id, amount]) => [id, id === symbol ? units : amount] as const,
      ),
    });
  }

  const blockers = drops ? [] : symbolDropsBlockers(value, config, undefined);

  return (
    <fieldset className="studio-feature-card">
      <legend>Symbol drops</legend>
      <p className="studio-note">
        After each board pays, every collector collects the value of each value
        symbol in view. The value symbols leave, the rest fall and each reel’s
        next stops enter from above. A run with the same first three tiles pays
        only what it adds.
      </p>
      {drops ? (
        <div className="studio-reel-shift-fields">
          <label>
            Collector
            <select
              className="studio-reel-shift-control"
              value={drops.collector}
              onChange={(event) =>
                save("Change symbol drop collector", {
                  ...drops,
                  collector: event.currentTarget.value,
                })
              }
            >
              {symbols
                .filter(({ id }) => !chosen.has(id))
                .map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
            </select>
          </label>
          {drops.values.map(([symbol, amount], index) => (
            <div key={symbol} className="studio-reel-shift-reels">
              <label>
                Value symbol {index + 1}
                <select
                  className="studio-reel-shift-control"
                  value={symbol}
                  onChange={(event) =>
                    save("Change value symbol", {
                      ...drops,
                      values: sortValues(
                        drops.values.map(
                          ([id, kept]) =>
                            [
                              id === symbol ? event.currentTarget.value : id,
                              kept,
                            ] as const,
                        ),
                      ),
                    })
                  }
                >
                  <option value={symbol}>{nameOf(symbol)}</option>
                  {free.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <ValueInput
                key={amount}
                symbol={symbol}
                name={nameOf(symbol)}
                amount={amount}
                onCommit={editValue}
              />
              <Button
                type="button"
                variant="secondary"
                aria-label={`Remove value symbol ${nameOf(symbol)}`}
                disabled={drops.values.length === 1}
                onClick={() =>
                  save("Remove value symbol", {
                    ...drops,
                    values: drops.values.filter(([id]) => id !== symbol),
                  })
                }
              >
                Remove
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            disabled={drops.values.length >= 8 || free.length === 0}
            onClick={() => {
              const added = free[0];
              if (added) {
                save("Add value symbol", {
                  ...drops,
                  values: sortValues([...drops.values, [added.id, "1000000"]]),
                });
              }
            }}
          >
            Add value symbol
          </Button>
          <label>
            When value symbols leave
            <select
              className="studio-reel-shift-control"
              value={drops.leave ?? "always"}
              onChange={(event) =>
                save("Change when value symbols leave", {
                  collector: drops.collector,
                  values: drops.values,
                  ...(event.currentTarget.value === "collected" && {
                    leave: "collected" as const,
                  }),
                })
              }
            >
              <option value="always">Always</option>
              <option value="collected">Only when collected</option>
            </select>
          </label>
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              change("Disable symbol drops", {
                repeat: "none",
                limit: 0,
                actions: [],
              })
            }
          >
            Disable symbol drops
          </Button>
        </div>
      ) : (
        <>
          <Blockers blockers={blockers} onOpenView={onOpenView} />
          <Button
            type="button"
            variant="secondary"
            disabled={blockers.length > 0}
            onClick={enable}
          >
            Enable symbol drops
          </Button>
        </>
      )}
      <Blockers blockers={rejected} onOpenView={onOpenView} alert />
    </fieldset>
  );
}
