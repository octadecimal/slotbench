import { Chip } from "@slotbench/ui/chip";
import { IconButton } from "@slotbench/ui/button";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  CSSProperties,
  FocusEvent,
  KeyboardEvent,
  PointerEvent,
} from "react";
import { useReducedMotion } from "../preferences/motion";
import { symbolVectors } from "./symbol-vectors";
import "./sign-in-carousel.css";

export const DEFAULT_SIGN_IN_CYCLE_MS = 5200;

export interface SignInCarouselSlide {
  readonly index: number;
  readonly number: string;
  readonly tabLabel: string;
  readonly eyebrow: string;
  readonly chip: string;
  readonly title: string;
  readonly description: string;
}

export const SIGN_IN_CAROUSEL_SLIDES: readonly SignInCarouselSlide[] = [
  {
    index: 0,
    number: "01",
    tabLabel: "Reels",
    eyebrow: "01 · Reels",
    chip: "3× Diamond · 10×",
    title: "Reels, paylines & features",
    description:
      "Build lines, ways, clusters, cascades, Free Spins & Hold & Spin.",
  },
  {
    index: 1,
    number: "02",
    tabLabel: "Targets",
    eyebrow: "02 · Targets",
    chip: "96.00% RTP",
    title: "Live payout targets",
    description: "Tune RTP, hit rate, and tiers with auto-balancing.",
  },
  {
    index: 2,
    number: "03",
    tabLabel: "Optimize",
    eyebrow: "03 · Optimize",
    chip: "Gen 32 · Δ 0.04%",
    title: "Genetic math search",
    description: "Evolve unlocked parameters while locks stay fixed.",
  },
  {
    index: 3,
    number: "04",
    tabLabel: "Generate",
    eyebrow: "04 · Generate",
    chip: "18.4k seeds/s",
    title: "Rust seed pool search",
    description: "Fill every payout vessel with real, diverse seeds.",
  },
  {
    index: 4,
    number: "05",
    tabLabel: "Export",
    eyebrow: "05 · Export",
    chip: "Verified",
    title: "Byte-verified export",
    description: "Re-verify every archive for exact client replay.",
  },
] as const;

const BUCKET_VARS = [
  "var(--color-bucket-0)",
  "var(--color-bucket-1)",
  "var(--color-bucket-2)",
  "var(--color-bucket-3)",
  "var(--color-bucket-4)",
] as const;

const REELS: readonly (readonly string[])[] = [
  ["🍋", "💎", "🔔"],
  ["⭐", "💎", "🍒"],
  ["🍒", "💎", "7️⃣"],
  ["🔔", "⭐", "🍋"],
  ["7️⃣", "🍒", "⭐"],
];

const REEL_FILLER = ["7️⃣", "🔔", "🍒", "🍋", "⭐", "🔔"] as const;

const TARGET_MIX: readonly {
  readonly label: string;
  readonly before: number;
  readonly after: number;
  readonly bucket: number;
}[] = [
  { label: "0×", before: 65, after: 61, bucket: 0 },
  { label: "<1×", before: 15, after: 15, bucket: 1 },
  { label: "1–5×", before: 17, after: 21, bucket: 2 },
  { label: "5–20×", before: 2.5, after: 2.5, bucket: 3 },
  { label: "20×+", before: 0.5, after: 0.5, bucket: 4 },
];

const HELIX_PATH_A = Array.from(
  { length: 201 },
  (_, k) =>
    `${k ? "L" : "M"}${k * 4} ${(40 + 26 * Math.sin((k * 4 * Math.PI) / 80)).toFixed(1)}`,
).join("");

const HELIX_PATH_B = Array.from(
  { length: 201 },
  (_, k) =>
    `${k ? "L" : "M"}${k * 4} ${(40 + 26 * Math.sin((k * 4 * Math.PI) / 80 + Math.PI)).toFixed(1)}`,
).join("");

const HELIX_RUNGS = Array.from({ length: 40 }, (_, k) => {
  const x = k * 20 + 10;
  const angle = (x * Math.PI) / 80;
  const y1 = Number((40 + 26 * Math.sin(angle)).toFixed(1));
  const y2 = Number((40 - 26 * Math.sin(angle)).toFixed(1));
  const depth = Math.abs(Math.cos(angle));
  return {
    x,
    y1,
    y2,
    mut: k % 7 === 3,
    opacity: Number((0.25 + 0.6 * (1 - depth)).toFixed(2)),
    delayIndex: k % 5,
  };
});

const GENE_WEIGHTS = [
  0.9, 0.5, 0.7, 0.35, 0.8, 0.6, 0.45, 0.95, 0.55, 0.75, 0.4, 0.85, 0.65, 0.5,
  0.9, 0.6,
] as const;

const CHROMOSOMES: readonly {
  readonly label: string;
  readonly seed: number;
  readonly muts: readonly number[];
  readonly score: string;
}[] = [
  { label: "Elite", seed: 0, muts: [4, 7, 11], score: "99.4" },
  { label: "Parent A", seed: 5, muts: [1, 6], score: "94.1" },
  { label: "Parent B", seed: 9, muts: [10, 14], score: "91.8" },
];

const VESSEL_FILLS = [100, 81, 79, 55, 30] as const;

const MATRIX_PATTERN = [
  1, 0, 2, 0, 0, 3, 1, 0, 0, 2, 0, 1, 4, 0, 2, 0, 0, 1, 0, 3,
] as const;

const MATRIX_CELLS = Array.from(
  { length: 40 },
  (_, index) => MATRIX_PATTERN[index % MATRIX_PATTERN.length] ?? 0,
);

const EXPORT_CHECKS: readonly {
  readonly label: string;
  readonly value: string;
}[] = [
  { label: "Probability mass", value: "1.0000" },
  { label: "Pool RTP match", value: "96.00%" },
  { label: "Byte-exact replay", value: "10,000 of 10,000" },
];

const REPLAY_STEPS = [
  "#04812",
  "Base 2×",
  "Free Spins +3×",
  "5× total",
] as const;

function cssVar(vars: Record<string, string | number>): CSSProperties {
  return vars;
}

function normalizeCycleMs(cycleMs: number | undefined): number {
  if (cycleMs === undefined || !Number.isFinite(cycleMs) || cycleMs < 2) {
    return DEFAULT_SIGN_IN_CYCLE_MS;
  }
  return Math.floor(cycleMs);
}

function isFocusVisibleTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  try {
    return target.matches(":focus-visible");
  } catch {
    return false;
  }
}

const SceneReels = memo(function SceneReels() {
  return (
    <div className="car-sc-reels">
      {REELS.map((col, colIndex) => {
        const strip = [
          ...col,
          ...REEL_FILLER.slice(colIndex % 3),
          ...REEL_FILLER.slice(0, colIndex % 3),
        ];
        return (
          <div key={colIndex} className="car-rl">
            <div className="car-rl-s" style={cssVar({ "--i": colIndex })}>
              {strip.map((symbol, rowIndex) => {
                const stateClass =
                  rowIndex < 3
                    ? rowIndex === 1 && colIndex < 3
                      ? "ui-tile w"
                      : "ui-tile d"
                    : "ui-tile";
                return (
                  <div key={rowIndex} className={stateClass}>
                    <svg
                      className="car-glyph"
                      viewBox="0 0 48 48"
                      aria-hidden="true"
                    >
                      {symbolVectors[symbol]}
                    </svg>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      <Chip className="ui-chip-win car-rl-pill">10×</Chip>
    </div>
  );
});

const SceneTargets = memo(function SceneTargets() {
  return (
    <div className="car-sc-targets">
      <div className="car-tstack">
        {TARGET_MIX.map((row) => (
          <i
            key={row.label}
            style={cssVar({
              "--a": row.before,
              "--b": row.after,
              background: BUCKET_VARS[row.bucket] ?? BUCKET_VARS[0],
            })}
          />
        ))}
      </div>
      {TARGET_MIX.map((row, index) => {
        const beforePct = `${Math.max(2, row.before / 0.65)}%`;
        const afterPct = `${Math.max(2, row.after / 0.65)}%`;
        const color = BUCKET_VARS[row.bucket] ?? BUCKET_VARS[0];
        return (
          <div key={row.label} className="car-trow">
            <b>{row.label}</b>
            <div className="car-ttrack">
              <i
                style={cssVar({
                  "--a": beforePct,
                  "--b": afterPct,
                  background: color,
                })}
              />
              {index === 2 && (
                <u
                  style={cssVar({
                    "--a": `${row.before / 0.65}%`,
                    "--b": `${row.after / 0.65}%`,
                  })}
                />
              )}
            </div>
            <span className="car-tval">
              {row.before === row.after ? (
                `${row.before.toFixed(1)}%`
              ) : (
                <>
                  <s>{row.before.toFixed(1)}%</s>
                  <em>{row.after.toFixed(1)}%</em>
                </>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
});

const SceneGenetic = memo(function SceneGenetic() {
  return (
    <div className="car-sc-ga">
      <svg
        className="car-helix"
        viewBox="0 0 480 80"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <g className="car-helix-g">
          {HELIX_RUNGS.map((rung) => (
            <g key={rung.x}>
              <line
                x1={rung.x}
                x2={rung.x}
                y1={rung.y1}
                y2={rung.y2}
                className={rung.mut ? "mut" : undefined}
                style={cssVar({
                  opacity: rung.opacity,
                  "--i": rung.delayIndex,
                })}
              />
              <circle cx={rung.x} cy={rung.y1} r="2.6" className="a" />
              <circle cx={rung.x} cy={rung.y2} r="2.6" className="b" />
            </g>
          ))}
          <path d={HELIX_PATH_A} className="sa" />
          <path d={HELIX_PATH_B} className="sb" />
        </g>
      </svg>
      <div className="car-chroms">
        {CHROMOSOMES.map((chrom) => (
          <div key={chrom.label} className="car-chrom">
            <b>{chrom.label}</b>
            <div className="car-genes">
              {Array.from({ length: 16 }, (_, k) => {
                const locked = k === 2 || k === 9 || k === 13;
                const mutIndex = chrom.muts.indexOf(k);
                const weight =
                  GENE_WEIGHTS[(k + chrom.seed) % GENE_WEIGHTS.length] ?? 0.6;
                return (
                  <i
                    key={k}
                    className={locked ? "lk" : mutIndex >= 0 ? "mu" : undefined}
                    style={cssVar({ "--v": weight, "--i": mutIndex })}
                  />
                );
              })}
            </div>
            <span>{chrom.score}</span>
          </div>
        ))}
      </div>
    </div>
  );
});

const SceneGenerate = memo(function SceneGenerate() {
  return (
    <div className="car-sc-gen">
      <div className="car-vessels">
        {VESSEL_FILLS.map((fill, index) => {
          const color = BUCKET_VARS[index] ?? BUCKET_VARS[0];
          const label = TARGET_MIX[index]?.label ?? "";
          return (
            <div key={label} className="car-vessel">
              <div className="car-tube">
                <i
                  className="car-fillup"
                  style={{ height: `${fill}%`, background: color }}
                />
                {[0, 1, 2].map((drop) => (
                  <em
                    key={drop}
                    className="car-seed"
                    style={cssVar({
                      left: `${24 + drop * 26}%`,
                      "--d": `${(index * 0.23 + drop * 0.41).toFixed(2)}s`,
                    })}
                  />
                ))}
              </div>
              <span className="ui-label car-vessel-lbl">{label}</span>
            </div>
          );
        })}
      </div>
      <div className="car-gen-side">
        <div className="car-matrix">
          {MATRIX_CELLS.map((bucket, index) => (
            <i
              key={index}
              className={bucket ? "k" : undefined}
              style={cssVar({
                "--i": index,
                ...(bucket
                  ? { background: BUCKET_VARS[bucket] ?? BUCKET_VARS[0] }
                  : {}),
              })}
            />
          ))}
        </div>
        <div className="car-gen-meter">
          <div className="ui-progress car-gen-bar">
            <i className="car-gen-prog" />
          </div>
          <span className="ui-label">6,169 of 10,000 seeds</span>
        </div>
      </div>
    </div>
  );
});

const SceneExport = memo(function SceneExport() {
  return (
    <div className="car-sc-exp">
      {EXPORT_CHECKS.map((check, index) => (
        <div
          key={check.label}
          className="car-xrow"
          style={cssVar({ "--i": index })}
        >
          <svg
            className="car-tick"
            style={cssVar({ "--i": index })}
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="M7 12.5l3.5 3.5L17 8.5" />
          </svg>
          <b>{check.label}</b>
          <span className="car-sp" />
          <span className="car-xval">{check.value}</span>
        </div>
      ))}
      <div className="car-replay">
        {REPLAY_STEPS.map((step, index) => (
          <Fragment key={step}>
            {index > 0 && <i style={cssVar({ "--i": index })} />}
            <span
              className={index === REPLAY_STEPS.length - 1 ? "end" : undefined}
              style={cssVar({ "--i": index })}
            >
              {step}
            </span>
          </Fragment>
        ))}
      </div>
    </div>
  );
});

function PauseIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 5v14M16 5v14" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M8 5l11 7-11 7z" />
    </svg>
  );
}

function renderScene(index: number, sceneKey: string | number) {
  switch (index) {
    case 0:
      return <SceneReels key={sceneKey} />;
    case 1:
      return <SceneTargets key={sceneKey} />;
    case 2:
      return <SceneGenetic key={sceneKey} />;
    case 3:
      return <SceneGenerate key={sceneKey} />;
    default:
      return <SceneExport key={sceneKey} />;
  }
}

export interface SignInCarouselProps {
  readonly cycleMs?: number | undefined;
}

interface SlideState {
  active: number;
  cycle: number;
  previous: { index: number; cycle: number } | null;
}

function startSlide(slide: SlideState, active: number): SlideState {
  return {
    active,
    cycle: slide.cycle + 1,
    previous:
      active === slide.active
        ? slide.previous
        : { index: slide.active, cycle: slide.cycle },
  };
}

export function SignInCarousel({ cycleMs }: SignInCarouselProps) {
  const safeCycleMs = normalizeCycleMs(cycleMs);
  const baseId = useId();
  const panelId = `${baseId}-panel`;
  const reducedReasonId = `${baseId}-reduced-reason`;
  const tabId = (index: number) => `${baseId}-tab-${index}`;

  const [slideState, setSlideState] = useState<SlideState>({
    active: 0,
    cycle: 0,
    previous: null,
  });
  const [livePolite, setLivePolite] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focusedWithin, setFocusedWithin] = useState(false);
  const [docHidden, setDocHidden] = useState(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );
  const reducedMotion = useReducedMotion();

  const rootRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const leavingSlide = useRef<HTMLDivElement>(null);
  const remainingMsRef = useRef(safeCycleMs);
  const startedAtRef = useRef<number | null>(null);
  const prevReducedRef = useRef(reducedMotion);
  const prevHiddenRef = useRef(docHidden);

  const stopped = userPaused || reducedMotion;
  const autoPaused = stopped || hovered || focusedWithin || docHidden;
  const previous = stopped ? null : slideState.previous;

  useEffect(() => {
    if (!previous) return;
    const element = leavingSlide.current;
    const fade = element
      ?.getAnimations?.()
      .find(
        (animation) =>
          "transitionProperty" in animation &&
          animation.transitionProperty === "opacity",
      );
    const finish = () =>
      setSlideState((state) =>
        state.previous === previous ? { ...state, previous: null } : state,
      );
    if (fade) void fade.finished.then(finish, finish);
    else finish();
  }, [previous]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      setDocHidden(document.hidden);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Restart the active slide cleanly when returning from a hidden tab or when
  // reduced motion turns off while unpaused, so no half-finished scene remains.
  useEffect(() => {
    const wasHidden = prevHiddenRef.current;
    const wasReduced = prevReducedRef.current;
    prevHiddenRef.current = docHidden;
    prevReducedRef.current = reducedMotion;

    if (docHidden || reducedMotion) {
      startedAtRef.current = null;
      remainingMsRef.current = safeCycleMs;
      return;
    }

    if ((wasHidden || wasReduced) && !userPaused) {
      startedAtRef.current = null;
      remainingMsRef.current = safeCycleMs;
      setLivePolite(false);
      setSlideState((current) => ({
        ...current,
        cycle: current.cycle + 1,
        previous: wasReduced ? null : current.previous,
      }));
    }
  }, [docHidden, reducedMotion, userPaused, safeCycleMs]);

  useEffect(() => {
    if (autoPaused) {
      if (startedAtRef.current !== null) {
        remainingMsRef.current = stopped
          ? safeCycleMs
          : Math.max(
              1,
              remainingMsRef.current - (Date.now() - startedAtRef.current),
            );
        startedAtRef.current = null;
      } else if (stopped) {
        remainingMsRef.current = safeCycleMs;
      }
      return;
    }

    const delay = Math.max(1, remainingMsRef.current);
    startedAtRef.current = Date.now();
    const timerId = window.setTimeout(() => {
      startedAtRef.current = null;
      remainingMsRef.current = safeCycleMs;
      setLivePolite(false);
      setSlideState((current) =>
        startSlide(
          current,
          (current.active + 1) % SIGN_IN_CAROUSEL_SLIDES.length,
        ),
      );
    }, delay);

    return () => {
      window.clearTimeout(timerId);
      if (startedAtRef.current !== null) {
        remainingMsRef.current = Math.max(
          1,
          remainingMsRef.current - (Date.now() - startedAtRef.current),
        );
        startedAtRef.current = null;
      }
    };
  }, [autoPaused, stopped, slideState.cycle, safeCycleMs]);

  const selectSlide = useCallback(
    (nextIndex: number) => {
      const count = SIGN_IN_CAROUSEL_SLIDES.length;
      const target = ((nextIndex % count) + count) % count;
      startedAtRef.current = null;
      remainingMsRef.current = safeCycleMs;
      setLivePolite(true);
      setSlideState((current) => startSlide(current, target));
    },
    [safeCycleMs],
  );

  const handleTogglePause = useCallback(() => {
    if (reducedMotion) return;
    startedAtRef.current = null;
    remainingMsRef.current = safeCycleMs;
    setUserPaused((current) => {
      const next = !current;
      if (!next) {
        // Unpausing from a click or key press inside the carousel should resume
        // visibly right away and replay the active slide cleanly from 0.
        setHovered(false);
        setFocusedWithin(false);
        setLivePolite(false);
        setSlideState((state) => ({
          active: state.active,
          cycle: state.cycle + 1,
          previous: null,
        }));
      }
      return next;
    });
  }, [reducedMotion, safeCycleMs]);

  const handlePointerEnter = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "mouse") setHovered(true);
  }, []);

  const handlePointerLeave = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "mouse") setHovered(false);
  }, []);

  const handleFocusCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    setFocusedWithin(isFocusVisibleTarget(event.target));
  }, []);

  const handleBlurCapture = useCallback((event: FocusEvent<HTMLElement>) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !rootRef.current?.contains(event.relatedTarget)
    ) {
      setFocusedWithin(false);
    }
  }, []);

  const handleTabKeyDown = useCallback(
    (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
      const count = SIGN_IN_CAROUSEL_SLIDES.length;
      let target: number | null = null;
      if (event.key === "ArrowRight") target = (index + 1) % count;
      else if (event.key === "ArrowLeft") target = (index - 1 + count) % count;
      else if (event.key === "Home") target = 0;
      else if (event.key === "End") target = count - 1;
      if (target !== null) {
        event.preventDefault();
        selectSlide(target);
        tabRefs.current[target]?.focus();
      }
    },
    [selectSlide],
  );

  const currentSlide =
    SIGN_IN_CAROUSEL_SLIDES[slideState.active] ?? SIGN_IN_CAROUSEL_SLIDES[0]!;
  const tempPaused = !stopped && autoPaused;
  const rootClasses = [
    "sign-in-carousel",
    stopped ? "is-stopped" : "",
    tempPaused ? "is-temp-paused" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section
      ref={rootRef}
      className={rootClasses}
      aria-roledescription="carousel"
      aria-label="Emotiona Studio feature highlights"
      data-paused={String(autoPaused)}
      data-stopped={String(stopped)}
      style={
        safeCycleMs !== DEFAULT_SIGN_IN_CYCLE_MS
          ? cssVar({ "--car-cycle-ms": `${safeCycleMs}ms` })
          : undefined
      }
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocusCapture={handleFocusCapture}
      onBlurCapture={handleBlurCapture}
    >
      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={tabId(slideState.active)}
      >
        <div className="car-h">
          <span className="ui-eyebrow">{currentSlide.eyebrow}</span>
          <span className="car-sp" />
          <Chip>{currentSlide.chip}</Chip>
        </div>

        <div className="car-stage" aria-hidden="true">
          {SIGN_IN_CAROUSEL_SLIDES.map((slide) => {
            const active = slide.index === slideState.active;
            const leaving = slide.index === previous?.index;
            return (
              <div
                key={slide.index}
                ref={leaving ? leavingSlide : undefined}
                className={
                  "car-slide" + (active ? " on" : leaving ? " leaving" : "")
                }
                data-slide={slide.index}
              >
                {renderScene(
                  slide.index,
                  active ? slideState.cycle : leaving ? previous.cycle : "idle",
                )}
              </div>
            );
          })}
        </div>

        <div className="car-f">
          <div
            className="car-caption"
            aria-live={livePolite ? "polite" : "off"}
            aria-atomic="true"
          >
            <b className="ui-heading">{currentSlide.title}</b>
            <span className="ui-label car-desc">
              {currentSlide.description}
            </span>
          </div>
          <IconButton
            type="button"
            variant="secondary"
            className="car-pause"
            label={stopped ? "Play carousel" : "Pause carousel"}
            aria-describedby={reducedMotion ? reducedReasonId : undefined}
            disabled={reducedMotion}
            title={
              reducedMotion
                ? "Playback is disabled because reduced motion is enabled."
                : stopped
                  ? "Play carousel"
                  : "Pause carousel"
            }
            onClick={handleTogglePause}
          >
            {stopped ? <PlayIcon /> : <PauseIcon />}
          </IconButton>
          {reducedMotion && (
            <span id={reducedReasonId} className="sr-only">
              Playback is disabled because reduced motion is enabled.
            </span>
          )}
        </div>
      </div>

      <div className="car-tabs" role="tablist" aria-label="Feature highlights">
        {SIGN_IN_CAROUSEL_SLIDES.map((slide) => {
          const selected = slide.index === slideState.active;
          return (
            <button
              key={slide.index}
              ref={(node) => {
                tabRefs.current[slide.index] = node;
              }}
              id={tabId(slide.index)}
              type="button"
              role="tab"
              className={selected ? "car-tab on" : "car-tab"}
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectSlide(slide.index)}
              onKeyDown={(event) => handleTabKeyDown(slide.index, event)}
            >
              <span className="car-tab-num">{slide.number}</span>{" "}
              {slide.tabLabel}
              <i
                key={selected ? slideState.cycle : "idle"}
                className="car-tab-progress"
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
    </section>
  );
}
