import { amount, array, ensure, index, object } from "./wire";
import {
  activeCells,
  adjacencies,
  candidateLimit,
  isActive,
  readCell,
  readLayout,
  readPatterns,
  topologyKinds,
  topologyWork,
} from "./topology";
import type { Layout } from "./topology";

export const winRulesVersion = 4;

export const betweenModes = ["sum", "highest", "priority"] as const;
export const stackingModes = ["highest", "additive-bonus", "product"] as const;
export const classicRuleKinds = ["line", "scatter", "count"] as const;
export const ruleKinds = [...classicRuleKinds, ...topologyKinds] as const;
export const directions = ["left-to-right", "right-to-left", "both"] as const;
export const withinModes = ["highest-per-path", "highest", "sum"] as const;
export const multiplierScopes = ["match", "substitution", "grid"] as const;

export function choice<const T extends string>(
  input: unknown,
  values: readonly T[],
): T {
  const value = values.find((value) => value === input);
  ensure(value !== undefined, "Invalid Win Rules option.");
  return value;
}

function ruleId(value: unknown) {
  ensure(
    typeof value === "string" && /^[A-Za-z0-9_.-]{1,64}$/u.test(value),
    "Invalid Win Rules ID.",
  );
  return value;
}

function bool(value: unknown) {
  ensure(typeof value === "boolean", "Expected a Win Rules checkbox value.");
  return value;
}

function integer(value: unknown, minimum: number, maximum: number) {
  ensure(
    typeof value === "number" &&
      Number.isInteger(value) &&
      value >= minimum &&
      value <= maximum,
    "A Win Rules number is outside its allowed range.",
  );
  return value;
}

function byId(a: string, b: string) {
  return a < b ? -1 : Number(a > b);
}

function unique<T>(values: T[], key: (value: T) => string) {
  ensure(
    new Set(values.map(key)).size === values.length,
    "Win Rules need unique IDs, symbols and award counts.",
  );
  return values;
}

type RuleDefinition = {
  readonly symbols: readonly string[];
  readonly lines: readonly { readonly rows: readonly number[] }[];
  readonly awards: readonly {
    readonly symbolId: string;
    readonly count: number;
    readonly amount: string;
  }[];
};

export function readWinRules(
  input: unknown,
  definition: RuleDefinition,
  topology: boolean,
  roundMultiplier = 1,
) {
  const wire = object(
    input,
    topology
      ? "between stack wilds multipliers rules layout"
      : "between stack wilds multipliers rules",
  );
  const layout = topology ? readLayout(wire.layout) : undefined;
  const cells = layout ? activeCells(layout).length : 15;
  const between = choice(wire.between, betweenModes);
  const stack = choice(wire.stack, stackingModes);
  const enabled = new Set(definition.symbols);
  const symbol = (input: unknown) => {
    const id = ruleId(input);
    ensure(
      enabled.has(id),
      "Remove references to disabled symbols in Win Rules first.",
    );
    return id;
  };
  const symbols = (input: unknown) =>
    unique(array(input, symbol), (id) => id).sort(byId);
  const wilds = unique(
    array(wire.wilds, (value) => {
      const entry = object(value, "symbolId excludes ownPay");
      return {
        symbolId: symbol(entry.symbolId),
        excludes: symbols(entry.excludes),
        ownPay: bool(entry.ownPay),
      };
    }),
    (entry) => entry.symbolId,
  ).sort((a, b) => byId(a.symbolId, b.symbolId));
  const multipliers = unique(
    array(wire.multipliers, (value) => {
      const entry = object(value, "symbolId factor scope");
      return {
        symbolId: symbol(entry.symbolId),
        factor: integer(entry.factor, 2, 16),
        scope: choice(entry.scope, multiplierScopes),
      };
    }),
    (entry) => entry.symbolId,
  ).sort((a, b) => byId(a.symbolId, b.symbolId));
  const rules = unique(
    array(wire.rules, (value) => {
      const rawKind =
        typeof value === "object" && value !== null && "kind" in value
          ? value.kind
          : undefined;
      const geometry = !topology
        ? ""
        : rawKind === "cluster"
          ? " adjacency"
          : rawKind === "pattern"
            ? " patterns"
            : "";
      const entry = object(
        value,
        "id kind direction minimum priority exclusive overlap within symbols awards" +
          geometry,
      );
      const kind = choice(entry.kind, topology ? ruleKinds : classicRuleKinds);
      const limit = kind === "line" || kind === "ways" ? 5 : cells;
      const minimum = integer(entry.minimum, 1, limit);
      const rule = {
        id: ruleId(entry.id),
        kind,
        direction: choice(entry.direction, directions),
        minimum,
        priority: integer(entry.priority, 0, 65535),
        exclusive: bool(entry.exclusive),
        overlap: bool(entry.overlap),
        within: choice(entry.within, withinModes),
        symbols: symbols(entry.symbols),
        awards: unique(
          array(entry.awards, (value) => {
            const award = object(value, "count amount");
            const payout = amount(award.amount);
            ensure(payout > 0n, "Enter a positive grid award.");
            return {
              count: integer(award.count, minimum, limit),
              amount: payout.toString(),
            };
          }),
          ({ count }) => String(count),
        ).sort((a, b) => a.count - b.count),
      };
      ensure(
        kind === "line"
          ? rule.awards.length === 0
          : rule.symbols.length > 0 &&
              (kind === "ways" || rule.direction === "left-to-right") &&
              rule.awards.length > 0,
        "Grid rules need qualifying symbols and awards. Line rules use the paytable.",
      );
      ensure(
        (kind === "pattern") === (entry.patterns !== undefined) &&
          (kind === "cluster") === (entry.adjacency !== undefined),
        "Patterns need geometry and clusters need explicit adjacency.",
      );
      if (layout && kind === "line")
        ensure(
          definition.lines.every(({ rows }) =>
            rows.every((row, reel) => isActive(layout, [reel, row])),
          ),
          "Enabled paylines must use active cells.",
        );
      return {
        ...rule,
        ...(kind === "cluster" && {
          adjacency: choice(entry.adjacency, adjacencies),
        }),
        ...(kind === "pattern" &&
          layout && {
            patterns: readPatterns(entry.patterns, layout, rule.awards),
          }),
      };
    }),
    (rule) => rule.id,
  ).sort((a, b) => b.priority - a.priority || byId(a.id, b.id));
  ensure(
    rules.length >= 1 && rules.length <= 8,
    "Configure one to eight win rules.",
  );
  const factor = (grid: boolean) =>
    BigInt(
      Math.max(
        1,
        ...multipliers
          .filter(({ scope }) => !grid || scope === "grid")
          .map(({ factor }) => factor),
      ),
    );
  const gridFactor = factor(true);
  const matchFactor = factor(false);
  const scale = (count: bigint) =>
    stack === "highest"
      ? matchFactor
      : stack === "product"
        ? matchFactor ** count * gridFactor ** (BigInt(cells) - count)
        : 1n +
          count * (matchFactor - 1n) +
          (BigInt(cells) - count) * (gridFactor - 1n);
  let work = 0;
  for (const rule of rules) {
    const awards =
      rule.kind === "line"
        ? definition.awards.filter(
            ({ symbolId, count }) =>
              count >= rule.minimum &&
              (rule.symbols.length === 0 || rule.symbols.includes(symbolId)),
          )
        : rule.awards;
    work +=
      layout &&
      (rule.kind === "ways" ||
        rule.kind === "pattern" ||
        rule.kind === "cluster")
        ? topologyWork(layout, rule)
        : awards.length *
          (rule.kind === "line"
            ? definition.lines.length * (rule.direction === "both" ? 2 : 1)
            : rule.symbols.length);
    for (const award of awards)
      amount(
        (
          BigInt(award.amount) *
          scale(BigInt(award.count)) *
          BigInt(roundMultiplier)
        ).toString(),
      );
  }
  ensure(work <= candidateLimit, "Win Rules exceed the 4000 candidate limit.");
  return {
    between,
    stack,
    wilds,
    multipliers,
    rules,
    ...(layout && { layout }),
  };
}

export function readWinRulesV8(
  input: unknown,
  definition: RuleDefinition,
  dimensions: { readonly reels: number; readonly rows: number },
  layout: Layout | undefined,
  roundMultiplier = 1,
) {
  const wire = object(input, "between stack wilds multipliers rules");
  const cells = layout
    ? activeCells(layout).length
    : dimensions.reels * dimensions.rows;
  const between = choice(wire.between, betweenModes);
  const stack = choice(wire.stack, stackingModes);
  const enabled = new Set(definition.symbols);
  const symbol = (value: unknown) => {
    const id = ruleId(value);
    ensure(
      enabled.has(id),
      "Remove references to disabled symbols in Win Rules first.",
    );
    return id;
  };
  const symbols = (value: unknown) =>
    unique(array(value, symbol), (id) => id).sort(byId);
  const wilds = unique(
    array(wire.wilds, (value) => {
      const entry = object(value, "symbolId excludes ownPay");
      return {
        symbolId: symbol(entry.symbolId),
        excludes: symbols(entry.excludes),
        ownPay: bool(entry.ownPay),
      };
    }),
    (entry) => entry.symbolId,
  ).sort((a, b) => byId(a.symbolId, b.symbolId));
  const multipliers = unique(
    array(wire.multipliers, (value) => {
      const entry = object(value, "symbolId factor scope");
      return {
        symbolId: symbol(entry.symbolId),
        factor: integer(entry.factor, 2, 16),
        scope: choice(entry.scope, multiplierScopes),
      };
    }),
    (entry) => entry.symbolId,
  ).sort((a, b) => byId(a.symbolId, b.symbolId));
  const rules = unique(
    array(wire.rules, (value) => {
      const rawKind =
        typeof value === "object" && value !== null && "kind" in value
          ? value.kind
          : undefined;
      const geometry =
        rawKind === "cluster"
          ? " adjacency"
          : rawKind === "pattern"
            ? " patterns"
            : "";
      const hasPayOnce =
        rawKind === "ways" &&
        typeof value === "object" &&
        value !== null &&
        "payOnce" in value &&
        value.payOnce !== undefined;
      const entry = object(
        value,
        "id kind direction minimum priority exclusive overlap within symbols awards" +
          geometry +
          (hasPayOnce ? " payOnce" : ""),
      );
      const kind = choice(entry.kind, ruleKinds);
      const payOnce = hasPayOnce ? bool(entry.payOnce) : false;
      const limit =
        kind === "line" || kind === "ways" ? dimensions.reels : cells;
      const minimum = integer(entry.minimum, 1, limit);
      const rule = {
        id: ruleId(entry.id),
        kind,
        direction: choice(entry.direction, directions),
        minimum,
        priority: integer(entry.priority, 0, 65535),
        exclusive: bool(entry.exclusive),
        overlap: bool(entry.overlap),
        within: choice(entry.within, withinModes),
        symbols: symbols(entry.symbols),
        awards: unique(
          array(entry.awards, (awardVal) => {
            const award = object(awardVal, "count amount");
            const payout = amount(award.amount);
            ensure(payout > 0n, "Enter a positive grid award.");
            return {
              count: integer(award.count, minimum, limit),
              amount: payout.toString(),
            };
          }),
          ({ count }) => String(count),
        ).sort((a, b) => a.count - b.count),
      };
      ensure(
        kind === "line"
          ? rule.awards.length === 0
          : rule.symbols.length > 0 &&
              (kind === "ways" || rule.direction === "left-to-right") &&
              rule.awards.length > 0,
        "Grid rules need qualifying symbols and awards. Line rules use the paytable.",
      );
      ensure(
        (kind === "pattern") === (entry.patterns !== undefined) &&
          (kind === "cluster") === (entry.adjacency !== undefined),
        "Patterns need geometry and clusters need explicit adjacency.",
      );
      if (layout && kind === "line")
        ensure(
          definition.lines.every(({ rows }) =>
            rows.every((row, reel) => isActive(layout, [reel, row])),
          ),
          "Enabled paylines must use active cells.",
        );
      return {
        ...rule,
        ...(kind === "cluster" && {
          adjacency: choice(entry.adjacency, adjacencies),
        }),
        ...(kind === "pattern" && {
          patterns: readPatterns(
            entry.patterns,
            layout,
            rule.awards,
            dimensions,
          ),
        }),
        ...(payOnce && { payOnce: true as const }),
      };
    }),
    (rule) => rule.id,
  ).sort((a, b) => b.priority - a.priority || byId(a.id, b.id));
  ensure(
    rules.length >= 1 && rules.length <= 8,
    "Configure one to eight win rules.",
  );

  const hasPayOnce = rules.some((rule) => rule.payOnce === true);
  if (hasPayOnce) {
    ensure(
      dimensions.reels >= 3,
      "Pay once per symbol requires at least three reels.",
    );
    ensure(
      between === "sum",
      "Pay once per symbol requires summing across rules.",
    );
    ensure(
      wilds.length === 0,
      "Pay once per symbol does not allow wild symbols.",
    );
    ensure(
      multipliers.length === 0,
      "Pay once per symbol does not allow symbol multipliers.",
    );
    const seenSymbols = new Set<string>();
    for (const rule of rules) {
      ensure(
        rule.kind === "ways" && rule.payOnce === true,
        "Pay once per symbol cannot be combined with conflicting rules.",
      );
      ensure(
        rule.direction === "left-to-right",
        "Pay once per symbol requires left-to-right Ways.",
      );
      ensure(
        rule.minimum === 3,
        "Pay once per symbol requires minimum 3 consecutive reels.",
      );
      ensure(
        rule.within === "sum",
        "Pay once per symbol requires summing within rules.",
      );
      ensure(
        rule.overlap && !rule.exclusive,
        "Pay once per symbol requires overlap allowed and no exclusivity.",
      );
      ensure(
        rule.awards.length === dimensions.reels - 2 &&
          rule.awards.every((award, idx) => award.count === idx + 3),
        "Pay once per symbol requires one positive award for each span from 3 through reel count.",
      );
      for (const sym of rule.symbols) {
        ensure(
          !seenSymbols.has(sym),
          "Pay once per symbol rules must use disjoint symbol groups.",
        );
        seenSymbols.add(sym);
      }
    }
  }

  const allOverlap = rules.every((rule) => rule.overlap);
  const canCollapseWays = (rule: (typeof rules)[number]) => {
    if (rule.kind !== "ways" || !allOverlap) return false;
    if (rule.within === "sum" || rule.within === "highest") return true;
    const qualifying = rule.symbols.filter((sym) => {
      const w = wilds.find((item) => item.symbolId === sym);
      return !w || w.ownPay;
    });
    if (qualifying.length <= 1 || wilds.length === 0) return true;
    let sharedMask: string | undefined;
    for (const wild of wilds) {
      const mask = qualifying.map((sym) => !wild.excludes.includes(sym));
      const count = mask.filter(Boolean).length;
      if (count <= 1) continue;
      if (
        wild.ownPay &&
        qualifying.includes(wild.symbolId) &&
        multipliers.some(
          (m) => m.symbolId === wild.symbolId && m.scope === "substitution",
        )
      ) {
        return false;
      }
      const key = mask.map(Number).join("");
      if (sharedMask === undefined) sharedMask = key;
      else if (sharedMask !== key) return false;
    }
    return true;
  };

  const factor = (grid: boolean) =>
    BigInt(
      Math.max(
        1,
        ...multipliers
          .filter(({ scope }) => !grid || scope === "grid")
          .map(({ factor }) => factor),
      ),
    );
  const gridFactor = factor(true);
  const matchFactor = factor(false);
  const maxU64 = (1n << 64n) - 1n;
  const maxBudget = maxU64 / BigInt(roundMultiplier);
  const scale = (count: bigint) =>
    stack === "highest"
      ? matchFactor
      : stack === "product"
        ? matchFactor ** count * gridFactor ** (BigInt(cells) - count)
        : 1n +
          count * (matchFactor - 1n) +
          (BigInt(cells) - count) * (gridFactor - 1n);

  const reelSizes = layout
    ? layout.heights.map(
        (height, reel) =>
          height - layout.inactive.filter(([column]) => column === reel).length,
      )
    : Array.from({ length: dimensions.reels }, () => dimensions.rows);

  let work = 0;
  for (const rule of rules) {
    const awards =
      rule.kind === "line"
        ? definition.awards.filter(
            ({ symbolId, count }) =>
              count >= rule.minimum &&
              (rule.symbols.length === 0 || rule.symbols.includes(symbolId)),
          )
        : rule.awards;
    work +=
      rule.kind === "ways" || rule.kind === "pattern" || rule.kind === "cluster"
        ? topologyWork(layout, rule, dimensions, canCollapseWays(rule))
        : awards.length *
          (rule.kind === "line"
            ? definition.lines.length * (rule.direction === "both" ? 2 : 1)
            : rule.symbols.length);
    for (const award of awards) {
      let maxWays = 1n;
      if (rule.kind === "ways" && !rule.payOnce) {
        const dirs =
          rule.direction === "both"
            ? [reelSizes, [...reelSizes].reverse()]
            : rule.direction === "right-to-left"
              ? [[...reelSizes].reverse()]
              : [reelSizes];
        for (const sizes of dirs) {
          const prod = sizes
            .slice(0, award.count)
            .reduce((acc, size) => acc * BigInt(size), 1n);
          if (prod > maxWays) maxWays = prod;
        }
      }
      const total = BigInt(award.amount) * scale(BigInt(award.count)) * maxWays;
      ensure(
        total <= maxBudget,
        "A multiplied award can exceed the exact payout limit.",
      );
    }
  }
  ensure(work <= candidateLimit, "Win Rules exceed the 4000 candidate limit.");
  return {
    between,
    stack,
    wilds,
    multipliers,
    rules,
  };
}

export type WinRulesV8 = ReturnType<typeof readWinRulesV8>;
export type WinRules = Omit<ReturnType<typeof readWinRules>, "rules"> & {
  rules: WinRulesV8["rules"];
};
export function hasPayOnceWinRules(winRules: unknown): boolean {
  if (
    typeof winRules !== "object" ||
    winRules === null ||
    !("rules" in winRules)
  )
    return false;
  const { rules } = winRules;
  if (!Array.isArray(rules)) return false;
  return rules.some(
    (rule: unknown) =>
      typeof rule === "object" &&
      rule !== null &&
      "payOnce" in rule &&
      rule.payOnce === true,
  );
}
export function isPayOnceWinRules(
  winRules:
    | {
        readonly rules: readonly { readonly payOnce?: boolean }[];
      }
    | undefined,
): boolean {
  return (
    winRules !== undefined &&
    winRules.rules.length > 0 &&
    winRules.rules.every((rule) => rule.payOnce === true)
  );
}
export function winRulesWorkFor(
  winRules: WinRulesV8,
  definition: RuleDefinition,
  dimensions: { readonly reels: number; readonly rows: number },
  layout: Layout | undefined,
): number {
  const ownPay = (symbolId: string) => {
    const wild = winRules.wilds.find((w) => w.symbolId === symbolId);
    return wild === undefined ? true : wild.ownPay;
  };
  const highestPerPathWaysCollapsible = (rule: WinRulesV8["rules"][number]) => {
    const qualifying = rule.symbols.filter(ownPay);
    if (qualifying.length <= 1 || winRules.wilds.length === 0) return true;
    let sharedMask: boolean[] | null = null;
    for (const wild of winRules.wilds) {
      const matchesVec = qualifying.map((sym) => !wild.excludes.includes(sym));
      const count = matchesVec.filter(Boolean).length;
      if (count >= 2) {
        if (sharedMask === null) {
          sharedMask = matchesVec;
        } else if (
          sharedMask.length !== matchesVec.length ||
          sharedMask.some((v, i) => v !== matchesVec[i])
        ) {
          return false;
        }
        if (
          wild.ownPay &&
          qualifying.includes(wild.symbolId) &&
          winRules.multipliers.some(
            (m) => m.symbolId === wild.symbolId && m.scope === "substitution",
          )
        ) {
          return false;
        }
      }
    }
    return true;
  };
  const allRulesOverlap = winRules.rules.every((r) => r.overlap);
  const canCollapseWays = (rule: WinRulesV8["rules"][number]) => {
    if (rule.kind !== "ways" || !allRulesOverlap) return false;
    if (rule.within === "sum" || rule.within === "highest") return true;
    return highestPerPathWaysCollapsible(rule);
  };
  let work = 0;
  for (const rule of winRules.rules) {
    const awards =
      rule.kind === "line"
        ? definition.awards.filter(
            ({ symbolId, count }) =>
              count >= rule.minimum &&
              (rule.symbols.length === 0 || rule.symbols.includes(symbolId)),
          )
        : rule.awards;
    work +=
      rule.kind === "ways" || rule.kind === "pattern" || rule.kind === "cluster"
        ? topologyWork(layout, rule, dimensions, canCollapseWays(rule))
        : awards.length *
          (rule.kind === "line"
            ? definition.lines.length * (rule.direction === "both" ? 2 : 1)
            : rule.symbols.length);
  }
  return Math.max(1, work);
}
export const classicWinRules: WinRules = {
  between: "sum",
  stack: "highest",
  wilds: [],
  multipliers: [],
  rules: [
    {
      id: "rule-1",
      kind: "line",
      direction: "left-to-right",
      minimum: 1,
      priority: 0,
      exclusive: false,
      overlap: true,
      within: "highest-per-path",
      symbols: [],
      awards: [],
    },
  ],
};

export const readWinPosition = readCell;

const dispositions = [
  "accepted",
  "duplicate",
  "stable-tie",
  "lower-award",
  "exclusive",
  "overlap",
  "other-rule",
] as const;

export function readWinCandidates(
  input: unknown,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
) {
  ensure(
    Array.isArray(input) && input.length <= candidateLimit,
    "Invalid Win Rules trace.",
  );
  const maxCells = dimensions.reels * dimensions.rows;
  return unique(
    array(input, (value) => {
      const hasWays =
        typeof value === "object" &&
        value !== null &&
        "ways" in value &&
        value.ways !== undefined;
      const entry = object(
        value,
        `id ruleId lineId symbolId positions base bonuses multiplier amount disposition${hasWays ? " ways" : ""}`,
      );
      const positions = unique(
        array(entry.positions, (pos) => readCell(pos, dimensions)),
        (position) => position.join(),
      );
      ensure(
        positions.length > 0 && positions.length <= maxCells,
        "Invalid win positions.",
      );
      const base = amount(entry.base);
      const multiplier = amount(entry.multiplier);
      const payout = amount(entry.amount);
      ensure(
        base > 0n && multiplier >= 1n && base * multiplier === payout,
        "Invalid multiplied award.",
      );
      const bonuses = unique(
        array(entry.bonuses, (value) => {
          const bonus = object(value, "position factor");
          return {
            position: readCell(bonus.position, dimensions),
            factor: integer(bonus.factor, 2, 16),
          };
        }),
        ({ position }) => position.join(),
      );
      const ways = hasWays ? index(entry.ways) : undefined;
      if (ways !== undefined) ensure(ways >= 1, "Invalid ways count.");
      return {
        id: ruleId(entry.id),
        ruleId: ruleId(entry.ruleId),
        lineId: entry.lineId === null ? null : ruleId(entry.lineId),
        symbolId: ruleId(entry.symbolId),
        positions,
        base,
        bonuses,
        multiplier,
        amount: payout,
        disposition: choice(entry.disposition, dispositions),
        ...(ways !== undefined && { ways }),
      };
    }),
    ({ id }) => id,
  );
}

export type WinCandidate = ReturnType<typeof readWinCandidates>[number];

export const dispositionLabel = {
  accepted: "Paid",
  duplicate: "Same match in both directions",
  "stable-tie": "Equal award, stable tie-break",
  "lower-award": "Lower award",
  exclusive: "Excluded by another rule",
  overlap: "Shares positions with a higher-ranked win",
  "other-rule": "Another rule won round resolution",
} satisfies Record<WinCandidate["disposition"], string>;
