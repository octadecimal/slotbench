import { createReadyEffect } from "@slotbench/animatica-document";
import { resolvePlace, type Clip, type MotionDocument } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { Button } from "@slotbench/ui/button";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  createLivePicture,
  type LivePictureController,
} from "./live-picture.ts";

interface BenchRow {
  readonly key: string;
  readonly label: string;
  readonly lowFps: number;
  readonly avgFps: number;
}

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

const CASES: ReadonlyArray<{
  readonly key: string;
  readonly label: string;
  readonly count: 1 | 5 | 15;
  readonly lit: boolean;
}> = [
  { key: "15-lit", label: "15 places · lit", count: 15, lit: true },
  { key: "15-off", label: "15 places · off", count: 15, lit: false },
  { key: "5-lit", label: "5 places · lit", count: 5, lit: true },
  { key: "5-off", label: "5 places · off", count: 5, lit: false },
  { key: "1-lit", label: "1 place · lit", count: 1, lit: true },
  { key: "1-off", label: "1 place · off", count: 1, lit: false },
];

const WARMUP_MS = 500;
const MEASURE_MS = 4000;
const RATE_MS = 2000;

function buildLitMotion(count: 1 | 5 | 15): {
  readonly motion: MotionDocument;
  readonly ids: ReadonlySet<string>;
} {
  const clips: Clip[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < count; i += 1) {
    const column = i % 5;
    const row = Math.floor(i / 5);
    const place = { kind: "reel" as const, column, row };
    const glow = createReadyEffect("glow", `b-glow-${i.toString()}`, "idle");
    const sheen = createReadyEffect("sheen", `b-sheen-${i.toString()}`, "idle");
    clips.push({ ...glow, place, length: null });
    clips.push({ ...sheen, place, length: null });
    ids.add(glow.id);
    ids.add(sheen.id);
  }
  return { motion: { schemaVersion: 1, rigs: [], clips }, ids };
}

export function BenchPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<LivePictureController | null>(null);
  const [status, setStatus] = useState<string>("Loading Pocket Lines…");
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [hiddenAbort, setHiddenAbort] = useState(false);
  const [gpuTimer, setGpuTimer] = useState<boolean | null>(null);
  const [sizeInfo, setSizeInfo] = useState<{
    readonly placeCss: string;
    readonly canvasPx: string;
  } | null>(null);
  const [hz, setHz] = useState<number | null>(null);
  const [rows, setRows] = useState<readonly BenchRow[]>([]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let ctrl: LivePictureController | null = null;

    void (async () => {
      const [sceneRes, manifestRes] = await Promise.all([
        fetch("./bench-pocket/scene.json", { cache: "no-store" }),
        fetch("./bench-pocket/assets/manifest.json", { cache: "no-store" }),
      ]);
      const sceneJson: unknown = await sceneRes.json();
      const manifestJson: unknown = await manifestRes.json();
      const scene = BuiltScene.parse(sceneJson);
      const manifest = manifestSchema.parse(manifestJson);
      if (cancelled) return;

      const cache = new Map<string, Promise<Uint8Array>>();
      const loadPicture = (id: string): Promise<Uint8Array> => {
        const hit = cache.get(id);
        if (hit) return hit;
        const file = manifest.images[id]?.levels[0]?.file;
        const pending = file
          ? fetch(`./bench-pocket/assets/${file}`).then(async (r) => {
              if (!r.ok) throw new Error(`Missing asset ${file}`);
              return new Uint8Array(await r.arrayBuffer());
            })
          : Promise.reject(new Error(`Unknown picture ${id}`));
        cache.set(id, pending);
        return pending;
      };

      const layout = scene.layouts.portrait ? "portrait" : "landscape";
      ctrl = await createLivePicture({
        container: host,
        scene,
        motion: undefined,
        playableClipIds: new Set(),
        playableIdleClipIds: new Set(),
        pictureLabels: new Map(),
        layout,
        playing: true,
        loadPicture,
      });
      if (cancelled) {
        ctrl.destroy();
        return;
      }
      controllerRef.current = ctrl;
      const canvas = ctrl.getCanvas();
      const gl = canvas.getContext("webgl2");
      setGpuTimer(Boolean(gl?.getExtension("EXT_disjoint_timer_query_webgl2")));

      const resolved = resolvePlace(
        scene,
        { kind: "reel", column: 0, row: 0 },
        undefined,
        layout,
      );
      const layoutSize =
        layout === "portrait" && scene.layouts.portrait
          ? scene.layouts.portrait.size
          : scene.layouts.landscape.size;
      if (resolved.kind === "placed" && canvas.clientWidth > 0) {
        const scale = canvas.clientWidth / layoutSize.width;
        const pw = Math.round(resolved.box.width * scale);
        const ph = Math.round(resolved.box.height * scale);
        setSizeInfo({
          placeCss: `${pw.toString()} × ${ph.toString()} px`,
          canvasPx: `${canvas.width.toString()} × ${canvas.height.toString()} px`,
        });
      }
      setReady(true);
      setStatus("Ready to measure");
    })().catch((err: unknown) => {
      if (!cancelled) {
        setStatus(
          err instanceof Error ? err.message : "Could not load Pocket Lines.",
        );
      }
    });

    return () => {
      cancelled = true;
      ctrl?.destroy();
      controllerRef.current = null;
    };
  }, []);

  const runAll = async () => {
    const ctrl = controllerRef.current;
    if (!ctrl || !ready || running) return;
    setRunning(true);
    setHiddenAbort(false);
    setRows([]);
    setHz(null);

    let aborted = false;
    const onVis = () => {
      if (document.hidden) aborted = true;
    };
    document.addEventListener("visibilitychange", onVis);

    const waitFrames = (durationMs: number): Promise<readonly number[]> =>
      new Promise((resolve) => {
        const timestamps: number[] = [];
        const start = performance.now();
        const step = (now: number) => {
          if (aborted || document.hidden) {
            aborted = true;
            resolve([]);
            return;
          }
          timestamps.push(now);
          if (now - start >= durationMs) {
            resolve(timestamps);
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

    try {
      setStatus("Measuring screen rate…");
      const rateStamps = await waitFrames(RATE_MS);
      if (aborted || rateStamps.length < 2) {
        setHiddenAbort(true);
        setStatus("Tab was hidden during the run. Run again.");
        return;
      }
      const rawRate =
        ((rateStamps.length - 1) * 1000) /
        (rateStamps[rateStamps.length - 1]! - rateStamps[0]!);
      const measuredHz = Math.round(rawRate);
      setHz(measuredHz);

      const results: BenchRow[] = [];
      for (const c of CASES) {
        setStatus(`Running ${c.label}…`);
        if (c.lit) {
          const { motion, ids } = buildLitMotion(c.count);
          ctrl.update(motion, ids, ids);
        } else {
          ctrl.update(undefined, new Set(), new Set());
        }
        ctrl.setPlaying(true);

        const stamps = await waitFrames(WARMUP_MS + MEASURE_MS);
        if (aborted || stamps.length < 2) {
          setHiddenAbort(true);
          setStatus("Tab was hidden during the run. Run again.");
          return;
        }
        const t0 = stamps[0]! + WARMUP_MS;
        const bucketCounts = [0, 0, 0, 0];
        let totalFrames = 0;
        let firstMeasured = 0;
        let lastMeasured = 0;
        for (const t of stamps) {
          if (t < t0) continue;
          if (firstMeasured === 0) firstMeasured = t;
          lastMeasured = t;
          totalFrames += 1;
          const b = Math.min(3, Math.floor((t - t0) / 1000));
          bucketCounts[b] = (bucketCounts[b] ?? 0) + 1;
        }
        const spanSec = Math.max(0.1, (lastMeasured - firstMeasured) / 1000);
        const avgFps = Math.round(totalFrames / spanSec);
        const lowFps = Math.min(...bucketCounts);
        results.push({
          key: c.key,
          label: c.label,
          lowFps,
          avgFps,
        });
        setRows([...results]);
      }
      ctrl.update(undefined, new Set(), new Set());
      setStatus("Done");
    } finally {
      document.removeEventListener("visibilitychange", onVis);
      setRunning(false);
    }
  };

  const find = (k: string) => rows.find((r) => r.key === k);
  const c15Lit = find("15-lit");
  const c15Off = find("15-off");
  const c5Lit = find("5-lit");
  const c1Lit = find("1-lit");
  const summaryLine =
    !running && rows.length === 6 && hz !== null && c15Lit && c15Off && c5Lit && c1Lit
      ? `${hz.toString()} Hz · 15 lit: ${c15Lit.lowFps.toString()} low, ${c15Lit.avgFps.toString()} avg · off: ${c15Off.lowFps.toString()} low, ${c15Off.avgFps.toString()} avg · 5: ${c5Lit.lowFps.toString()}/${c5Lit.avgFps.toString()} · 1: ${c1Lit.lowFps.toString()}/${c1Lit.avgFps.toString()}`
      : null;

  return (
    <div
      style={{
        minHeight: "100dvh",
        background: "var(--color-canvas)",
        color: "var(--color-foreground)",
        padding: "0 0 24px",
        display: "grid",
        gap: "12px",
        alignContent: "start",
        maxWidth: "390px",
        margin: "0 auto",
      }}
    >
      <div
        ref={hostRef}
        style={{
          width: "100%",
          aspectRatio: "9 / 16",
          background: "var(--color-chrome)",
          overflow: "hidden",
        }}
      />
      <div
        style={{
          padding: "0 14px",
          display: "grid",
          gap: "10px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <Button
            type="button"
            variant="primary"
            disabled={!ready || running}
            onClick={() => {
              void runAll();
            }}
          >
            {running ? "Running…" : "Run benchmark"}
          </Button>
          <span style={{ fontSize: "13px", color: "var(--color-secondary)" }}>
            {status}
          </span>
        </div>

        {hiddenAbort ? (
          <div className="warnbox" role="alert">
            The tab was hidden while measuring, so the run was stopped. Keep
            this tab in front and tap Run benchmark again.
          </div>
        ) : null}

        {summaryLine ? (
          <p
            data-testid="bench-summary"
            style={{
              fontSize: "20px",
              lineHeight: "26px",
              fontWeight: 700,
              padding: "12px",
              background: "var(--color-card)",
              border: "1px solid var(--color-line-strong)",
              borderRadius: "8px",
            }}
          >
            {summaryLine}
          </p>
        ) : null}

        {rows.length > 0 ? (
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              fontSize: "13px",
            }}
          >
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--color-line-strong)",
                  textAlign: "left",
                  color: "var(--color-muted)",
                }}
              >
                <th style={{ padding: "6px 4px" }}>Case</th>
                <th style={{ padding: "6px 4px", textAlign: "right" }}>
                  Lowest
                </th>
                <th style={{ padding: "6px 4px", textAlign: "right" }}>
                  Average
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.key}
                  style={{ borderBottom: "1px solid var(--color-line)" }}
                >
                  <td style={{ padding: "6px 4px" }}>{r.label}</td>
                  <td
                    style={{
                      padding: "6px 4px",
                      textAlign: "right",
                      fontWeight: 600,
                    }}
                  >
                    {r.lowFps} fps
                  </td>
                  <td style={{ padding: "6px 4px", textAlign: "right" }}>
                    {r.avgFps} fps
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}

        <p style={{ fontSize: "12px", color: "var(--color-muted)" }}>
          Lowest = slowest full second (first 0.5 s skipped).
          {sizeInfo
            ? ` One place: ${sizeInfo.placeCss}. Canvas: ${sizeInfo.canvasPx}.`
            : ""}
          {gpuTimer === null
            ? ""
            : gpuTimer
              ? " EXT_disjoint_timer_query_webgl2: available."
              : " EXT_disjoint_timer_query_webgl2: not available."}
        </p>
      </div>
    </div>
  );
}
