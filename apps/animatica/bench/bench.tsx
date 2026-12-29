import "@fontsource-variable/inter/index.css";
import { createRoot } from "react-dom/client";
import "@slotbench/ui/base.css";
import "@slotbench/ui/styles.css";
import "../src/theme/rose-calm.css";
import { createReadyEffect } from "@slotbench/animatica-document";
import {
  resolvePlace,
  type Clip,
  type MotionDocument,
} from "@slotbench/motion";
import {
  playMotion,
  type MotionPlayer,
  type MotionScene,
} from "@slotbench/motion/pixi";
import {
  BuiltScene,
  drawScene,
  transformPoint,
  type Sprite as SceneSprite,
} from "@slotbench/scene";
import { Button } from "@slotbench/ui/button";
import {
  Application,
  BlurFilter,
  Container,
  Graphics,
  Matrix,
  RenderLayer,
  Sprite,
  Texture,
} from "pixi.js";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

interface BenchRow {
  readonly key: string;
  readonly label: string;
  readonly lowFps: number;
  readonly avgFps: number;
  readonly drawn: number;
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

function toPixiMatrix(m: {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}): Matrix {
  return new Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty);
}

function buildLitMotion(count: 1 | 5 | 15): MotionDocument {
  const clips: Clip[] = [];
  for (let i = 0; i < count; i += 1) {
    const column = i % 5;
    const row = Math.floor(i / 5);
    const place = { kind: "reel" as const, column, row };
    const glow = createReadyEffect(
      "glow",
      `b-glow-${i.toString()}`,
      `glow-${i.toString()}`,
    );
    const sheen = createReadyEffect(
      "sheen",
      `b-sheen-${i.toString()}`,
      `sheen-${i.toString()}`,
    );
    clips.push({ ...glow, place, length: null });
    clips.push({ ...sheen, place, length: null });
  }
  return { schemaVersion: 1, rigs: [], clips };
}

async function loadImageTexture(url: string): Promise<Texture> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Missing asset ${url}`);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  return Texture.from(bmp);
}

interface BenchHarness {
  readonly app: Application;
  readonly scene: BuiltScene;
  readonly layout: "portrait" | "landscape";
  readonly cellRests: ReadonlyMap<string, Container>;
  readonly hasGpuTimer: boolean;
  mountCase(count: 1 | 5 | 15, lit: boolean, startMs: number): string | null;
  drawFrame(nowMs: number): void;
  getDrawnCount(): number;
  resetDrawnCount(): void;
  destroy(): void;
}

async function createBenchHarness(host: HTMLElement): Promise<BenchHarness> {
  const [sceneRes, manifestRes] = await Promise.all([
    fetch("./bench-pocket/scene.json", { cache: "no-store" }),
    fetch("./bench-pocket/assets/manifest.json", { cache: "no-store" }),
  ]);
  const sceneJson: unknown = await sceneRes.json();
  const manifestJson: unknown = await manifestRes.json();
  const scene = BuiltScene.parse(sceneJson);
  const manifest = manifestSchema.parse(manifestJson);

  const layout = scene.layouts.portrait ? "portrait" : "landscape";
  const layoutData =
    layout === "portrait" && scene.layouts.portrait
      ? scene.layouts.portrait
      : scene.layouts.landscape;
  const { width, height } = layoutData.size;
  const cssWidth = Math.max(1, Math.round(host.clientWidth || 390));
  const cssHeight = Math.max(1, Math.round((cssWidth * height) / width));

  const app = new Application();
  await app.init({
    width: cssWidth,
    height: cssHeight,
    backgroundColor: 0x151514,
    resolution: window.devicePixelRatio || 1,
    autoDensity: true,
    autoStart: false,
    antialias: true,
  });
  app.canvas.style.width = "100%";
  app.canvas.style.height = "auto";
  app.canvas.style.display = "block";
  host.replaceChildren(app.canvas);

  const gl = app.canvas.getContext("webgl2");
  const hasGpuTimer = Boolean(
    gl?.getExtension("EXT_disjoint_timer_query_webgl2"),
  );

  let drawnCount = 0;
  const postrenderListener = {
    postrender() {
      drawnCount += 1;
    },
  };
  app.renderer.runners.postrender.add(postrenderListener);

  const drawn = drawScene(scene, 0, { layout });
  const imageIds = new Set<string>();
  for (const s of drawn.sprites) {
    imageIds.add(s.imageId);
    if (s.clip?.imageId) imageIds.add(s.clip.imageId);
  }

  const textures = new Map<string, Texture>();
  await Promise.all(
    [...imageIds].map(async (id) => {
      const file = manifest.images[id]?.levels[0]?.file;
      if (!file) throw new Error(`Unknown picture ${id}`);
      textures.set(id, await loadImageTexture(`./bench-pocket/assets/${file}`));
    }),
  );

  const sceneRoot = new Container();
  sceneRoot.scale.set(cssWidth / width);
  app.stage.addChild(sceneRoot);

  const cellRests = new Map<string, Container>();
  const cellSprites = new Map<string, Sprite>();
  let reelGlowLayer: RenderLayer | undefined;
  const cellBoxes = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();
  const cellCenters = drawn.cells.map((cell) => {
    const center = transformPoint(cell.transform, {
      x: cell.size.width / 2,
      y: cell.size.height / 2,
    });
    return { cell, cx: center.x, cy: center.y };
  });

  const makeSprite = (s: SceneSprite, tex: Texture): Sprite => {
    const sp = new Sprite(tex);
    sp.setFromMatrix(toPixiMatrix(s.transform));
    sp.alpha = s.opacity;
    sp.tint = s.tint;
    if (s.blend) sp.blendMode = s.blend;
    return sp;
  };

  let idx = 0;
  while (idx < drawn.sprites.length) {
    const s = drawn.sprites[idx];
    if (!s) break;
    if (s.kind === "symbolShadow" || s.kind === "reels") {
      const reelsElId = s.elementId;
      const bandGroup = new Container();
      const maskedBand = new Container();
      if (s.clip) {
        if (s.clip.imageId && textures.has(s.clip.imageId)) {
          const maskSp = new Sprite(textures.get(s.clip.imageId));
          maskSp.setFromMatrix(toPixiMatrix(s.clip.transform));
          bandGroup.addChild(maskSp);
          maskedBand.mask = maskSp;
        } else {
          const maskGfx = new Graphics()
            .rect(0, 0, s.clip.size.width, s.clip.size.height)
            .fill(0xffffff);
          maskGfx.setFromMatrix(toPixiMatrix(s.clip.transform));
          bandGroup.addChild(maskGfx);
          maskedBand.mask = maskGfx;
        }
      }
      bandGroup.addChild(maskedBand);
      const shadowBand = new Container();
      const glowLayer = new RenderLayer();
      reelGlowLayer = glowLayer;
      const symbolBand = new Container();
      maskedBand.addChild(shadowBand, glowLayer, symbolBand);
      sceneRoot.addChild(bandGroup);

      while (idx < drawn.sprites.length) {
        const item = drawn.sprites[idx];
        if (
          !item ||
          (item.kind !== "symbolShadow" && item.kind !== "reels") ||
          item.elementId !== reelsElId
        ) {
          break;
        }
        idx += 1;
        const tex = textures.get(item.imageId);
        if (!tex) continue;
        const sp = makeSprite(item, tex);
        if (item.kind === "reels" && !item.extra) {
          const center = transformPoint(item.transform, {
            x: item.size.width / 2,
            y: item.size.height / 2,
          });
          let matched = cellCenters[0]?.cell;
          let bestDist = Infinity;
          for (const candidate of cellCenters) {
            const dist = Math.hypot(
              center.x - candidate.cx,
              center.y - candidate.cy,
            );
            if (dist < bestDist) {
              bestDist = dist;
              matched = candidate.cell;
            }
          }
          const cellSlot = new Container();
          const cellRest = new Container();
          cellRest.addChild(sp);
          cellSlot.addChild(cellRest);
          symbolBand.addChild(cellSlot);
          if (matched) {
            const key = `${matched.column.toString()},${matched.row.toString()}`;
            cellRests.set(key, cellRest);
            cellSprites.set(key, sp);
            const resolved = resolvePlace(
              scene,
              { kind: "reel", column: matched.column, row: matched.row },
              undefined,
              layout,
            );
            if (resolved.kind === "placed") {
              cellBoxes.set(key, resolved.box);
            }
          }
        } else {
          (item.kind === "symbolShadow" ? shadowBand : symbolBand).addChild(sp);
        }
      }
      continue;
    }

    idx += 1;
    const tex = textures.get(s.imageId);
    if (!tex) continue;
    sceneRoot.addChild(makeSprite(s, tex));
  }

  const motionScene: MotionScene = {
    layout: scene,
    pictures: textures,
    view: { layout },
    front() {
      return sceneRoot;
    },
    glowLayer(place) {
      return place.kind === "reel" ? reelGlowLayer : undefined;
    },
    artwork(place) {
      if (place.kind === "reel") {
        return cellSprites.get(
          `${place.column.toString()},${place.row.toString()}`,
        );
      }
      return undefined;
    },
    rig() {
      return undefined;
    },
  };

  let player: MotionPlayer | null = null;
  app.render();

  return {
    app,
    scene,
    layout,
    cellRests,
    hasGpuTimer,
    mountCase(count, lit, startMs) {
      if (player) {
        player.destroy();
        player = null;
      }
      for (const sp of cellSprites.values()) {
        sp.filters = [];
      }
      if (lit) {
        const doc = buildLitMotion(count);
        player = playMotion(motionScene, doc);
        for (const clip of doc.clips) {
          const playedId = player.play(clip.name, startMs);
          if (playedId === undefined) {
            return `Failed to play clip "${clip.name}"`;
          }
        }
        player.draw(startMs + 16);
      }
      app.render();

      // Self-check sheen filter + glow sprite counts across all 15 reel places.
      let litPlaces = 0;
      let unlitPlaces = 0;
      for (const [key, sp] of cellSprites) {
        const rest = cellRests.get(key);
        const filters = sp.filters ?? [];
        const glowSprites = rest
          ? rest.children.filter((c) => c !== sp && !c.destroyed && c.visible)
              .length
          : 0;
        if (filters.length === 0 && glowSprites === 0) {
          unlitPlaces += 1;
        } else if (
          filters.length === 1 &&
          filters.every((f) => !(f instanceof BlurFilter)) &&
          glowSprites === 1
        ) {
          litPlaces += 1;
        } else {
          return `Unexpected light state on reel place ${key}: ${filters.length.toString()} filters, ${glowSprites.toString()} glow sprites`;
        }
      }
      if (lit) {
        if (litPlaces !== count || unlitPlaces !== 15 - count) {
          return `Expected ${count.toString()} lit places (1 sheen filter + 1 glow sprite each), got ${litPlaces.toString()} lit and ${unlitPlaces.toString()} unlit`;
        }
      } else {
        if (litPlaces !== 0 || unlitPlaces !== 15) {
          return `Expected 0 lit places in off mode, got ${litPlaces.toString()}`;
        }
      }
      return null;
    },
    drawFrame(nowMs) {
      if (player) {
        player.draw(nowMs);
      }
      app.render();
    },
    getDrawnCount() {
      return drawnCount;
    },
    resetDrawnCount() {
      drawnCount = 0;
    },
    destroy() {
      player?.destroy();
      app.renderer.runners.postrender.remove(postrenderListener);
      app.destroy(true, { children: true, texture: true });
    },
  };
}

export function BenchPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const harnessRef = useRef<BenchHarness | null>(null);
  const [status, setStatus] = useState<string>("Loading Pocket Lines…");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [hiddenAbort, setHiddenAbort] = useState(false);
  const [gpuTimer, setGpuTimer] = useState<boolean | null>(null);
  const [sizeInfo, setSizeInfo] = useState<{
    readonly placeCss: string;
    readonly canvasPx: string;
    readonly dpr: number;
  } | null>(null);
  const [hz, setHz] = useState<number | null>(null);
  const [rows, setRows] = useState<readonly BenchRow[]>([]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let harness: BenchHarness | null = null;

    void (async () => {
      harness = await createBenchHarness(host);
      if (cancelled) {
        harness.destroy();
        return;
      }
      harnessRef.current = harness;
      setGpuTimer(harness.hasGpuTimer);

      const canvas = harness.app.canvas;
      const resolved = resolvePlace(
        harness.scene,
        { kind: "reel", column: 0, row: 0 },
        undefined,
        harness.layout,
      );
      const layoutSize =
        harness.layout === "portrait" && harness.scene.layouts.portrait
          ? harness.scene.layouts.portrait.size
          : harness.scene.layouts.landscape.size;
      if (resolved.kind === "placed" && canvas.clientWidth > 0) {
        const scale = canvas.clientWidth / layoutSize.width;
        const pw = Math.round(resolved.box.width * scale);
        const ph = Math.round(resolved.box.height * scale);
        setSizeInfo({
          placeCss: `${pw.toString()} × ${ph.toString()} px`,
          canvasPx: `${canvas.width.toString()} × ${canvas.height.toString()} px`,
          dpr: window.devicePixelRatio || 1,
        });
      }
      setReady(true);
      setStatus("Ready to measure");
    })().catch((err: unknown) => {
      if (!cancelled) {
        const msg =
          err instanceof Error ? err.message : "Could not load Pocket Lines.";
        setErrorMsg(msg);
        setStatus(msg);
      }
    });

    return () => {
      cancelled = true;
      harness?.destroy();
      harnessRef.current = null;
    };
  }, []);

  const runAll = async () => {
    const harness = harnessRef.current;
    if (!harness || !ready || running) return;
    setRunning(true);
    setHiddenAbort(false);
    setErrorMsg(null);
    setRows([]);
    setHz(null);

    let aborted = false;
    const onVis = () => {
      if (document.hidden) aborted = true;
    };
    document.addEventListener("visibilitychange", onVis);

    const runLoop = (
      durationMs: number,
      drawEachFrame: boolean,
    ): Promise<{
      readonly stamps: readonly number[];
      readonly drawn: number;
    }> =>
      new Promise((resolve) => {
        const stamps: number[] = [];
        const start = performance.now();
        harness.resetDrawnCount();
        const step = (now: number) => {
          if (aborted || document.hidden) {
            aborted = true;
            resolve({ stamps: [], drawn: 0 });
            return;
          }
          if (drawEachFrame) {
            harness.drawFrame(now);
          }
          stamps.push(now);
          if (now - start >= durationMs) {
            resolve({ stamps, drawn: harness.getDrawnCount() });
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

    try {
      setStatus("Measuring screen rate…");
      const rateRun = await runLoop(RATE_MS, false);
      if (aborted || rateRun.stamps.length < 2) {
        setHiddenAbort(true);
        setStatus("Tab was hidden during the run. Run again.");
        return;
      }
      const rawRate =
        ((rateRun.stamps.length - 1) * 1000) /
        (rateRun.stamps[rateRun.stamps.length - 1]! - rateRun.stamps[0]!);
      setHz(Math.round(rawRate));

      const results: BenchRow[] = [];
      for (const c of CASES) {
        setStatus(`Running ${c.label}…`);
        const startNow = performance.now();
        const checkErr = harness.mountCase(c.count, c.lit, startNow);
        if (checkErr) {
          setErrorMsg(checkErr);
          setStatus(`Stopped: ${checkErr}`);
          return;
        }

        const { stamps, drawn } = await runLoop(WARMUP_MS + MEASURE_MS, true);
        if (aborted || stamps.length < 2) {
          setHiddenAbort(true);
          setStatus("Tab was hidden during the run. Run again.");
          return;
        }
        if (drawn < stamps.length) {
          const msg = `Only ${drawn.toString()} of ${stamps.length.toString()} frames were drawn in ${c.label}`;
          setErrorMsg(msg);
          setStatus(`Stopped: ${msg}`);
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
          drawn,
        });
        setRows([...results]);
      }
      harness.mountCase(15, false, performance.now());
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
    !running &&
    !errorMsg &&
    rows.length === 6 &&
    hz !== null &&
    c15Lit &&
    c15Off &&
    c5Lit &&
    c1Lit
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
          <span
            data-testid="bench-status"
            style={{ fontSize: "13px", color: "var(--color-muted)" }}
          >
            {status}
          </span>
        </div>

        {errorMsg ? (
          <p
            data-testid="bench-error"
            style={{
              margin: 0,
              padding: "10px 12px",
              borderRadius: "8px",
              background: "color-mix(in srgb, #e5534b 14%, transparent)",
              color: "#ffb4ae",
              fontSize: "14px",
            }}
          >
            {errorMsg}
          </p>
        ) : null}

        {hiddenAbort ? (
          <p
            style={{
              margin: 0,
              padding: "10px 12px",
              borderRadius: "8px",
              background: "color-mix(in srgb, #e5534b 14%, transparent)",
              color: "#ffb4ae",
              fontSize: "14px",
            }}
          >
            The tab was hidden during the run, so no numbers were recorded. Keep
            this tab visible and run again.
          </p>
        ) : null}

        {summaryLine ? (
          <p
            data-testid="bench-summary"
            style={{
              margin: 0,
              fontSize: "20px",
              fontWeight: 600,
              lineHeight: 1.35,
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
              fontSize: "14px",
            }}
          >
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--color-border)",
                  textAlign: "left",
                }}
              >
                <th style={{ padding: "6px 4px" }}>Case</th>
                <th style={{ padding: "6px 4px" }}>Lowest</th>
                <th style={{ padding: "6px 4px" }}>Average</th>
                <th style={{ padding: "6px 4px" }}>Drawn</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.key}
                  style={{ borderBottom: "1px solid var(--color-border)" }}
                >
                  <td style={{ padding: "6px 4px" }}>{r.label}</td>
                  <td style={{ padding: "6px 4px" }}>{r.lowFps} fps</td>
                  <td style={{ padding: "6px 4px" }}>{r.avgFps} fps</td>
                  <td style={{ padding: "6px 4px" }}>{r.drawn}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}

        <p
          data-testid="bench-meta"
          style={{ margin: 0, fontSize: "12px", color: "var(--color-muted)" }}
        >
          Lowest = slowest full second (first 0.5 s skipped).{" "}
          {sizeInfo
            ? `One place: ${sizeInfo.placeCss}. Canvas: ${sizeInfo.canvasPx} (dpr ${sizeInfo.dpr.toString()}). `
            : ""}
          EXT_disjoint_timer_query_webgl2:{" "}
          {gpuTimer === null
            ? "checking"
            : gpuTimer
              ? "available"
              : "not available"}
          .
        </p>
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(<BenchPage />);
