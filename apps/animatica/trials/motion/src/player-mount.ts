import { Application, Assets, Container, Sprite, Texture } from "pixi.js";
import { readMotion, type Movement, type Rig } from "@slotbench/motion";
import { playMotion, type MotionPlayer } from "@slotbench/motion/pixi";
import type { BuiltScene } from "@slotbench/scene";

export const JUDGE_CANVAS_SIZE = 340;
export const JUDGE_CANVAS_FIT_FACTOR = 0.56;

export type ActivePlayer = {
  app: Application;
  player: MotionPlayer;
  durationMs: number;
  looping: boolean;
  textures: Texture[];
};

export function makeDummyLayout(): BuiltScene {
  return {
    projectId: "judge",
    sceneId: "judge",
    state: "built",
    schemaVersion: 1,
    revisionId: "rev-1",
    hierarchy: { roots: [], elements: [] },
    layouts: {
      landscape: {
        size: { width: 768, height: 768 },
        safeArea: { width: 768, height: 768, x: 0, y: 0 },
        placements: {},
      },
    },
    grid: {
      opening: { width: 768, height: 768, x: 0, y: 0 },
      columns: 1,
      rows: 1,
      symbols: [],
    },
    variants: [],
  };
}

async function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return await new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
    img.src = url;
  });
}

async function ensureRigPictures(
  rig: Rig,
  pictures: Map<string, Texture>,
  imageUrls: Record<string, string>,
  loadedTextures?: Texture[],
): Promise<Texture | undefined> {
  const mainTex =
    pictures.get(rig.variant.sourceId) ?? pictures.get(rig.variant.id);
  if (mainTex) {
    pictures.set(rig.variant.id, mainTex);
    pictures.set(rig.variant.sourceId, mainTex);
  }

  const byPictureId = new Map<string, typeof rig.parts>();
  for (const part of rig.parts) {
    const list = byPictureId.get(part.pictureId) ?? [];
    list.push(part);
    byPictureId.set(part.pictureId, list);
  }

  for (const [pictureId, parts] of byPictureId) {
    if (pictures.has(pictureId)) continue;
    const packedPart = parts.find((p) => p.packed !== undefined);
    if (packedPart?.packed) {
      const canvas = document.createElement("canvas");
      canvas.width = packedPart.packed.size.width;
      canvas.height = packedPart.packed.size.height;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        for (const p of parts) {
          const partUrl = imageUrls[p.id] ?? imageUrls[rig.variant.sourceId];
          if (!partUrl || !p.packed) continue;
          const img = await loadHtmlImage(partUrl);
          ctx.drawImage(
            img,
            p.packed.region.x,
            p.packed.region.y,
            p.packed.region.width,
            p.packed.region.height,
          );
        }
        const atlasTex = Texture.from(canvas);
        pictures.set(pictureId, atlasTex);
        loadedTextures?.push(atlasTex);
        continue;
      }
    }
    const fallbackTex =
      (parts[0] ? pictures.get(parts[0].id) : undefined) ?? mainTex;
    if (fallbackTex) {
      pictures.set(pictureId, fallbackTex);
    }
  }
  return mainTex;
}

export async function mountVersionPlayer(
  canvasHost: HTMLElement,
  rig: Rig,
  clip: Movement,
  imageUrls: Record<string, string>,
  fitFactor = JUDGE_CANVAS_FIT_FACTOR,
): Promise<ActivePlayer> {
  const dpr = Math.min(
    typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
    2,
  );
  const app = new Application();
  await app.init({
    width: JUDGE_CANVAS_SIZE,
    height: JUDGE_CANVAS_SIZE,
    backgroundAlpha: 0,
    antialias: true,
    preference: "webgl",
    resolution: dpr,
    autoDensity: true,
  });
  app.canvas.style.width = "100%";
  app.canvas.style.height = "auto";
  app.canvas.style.display = "block";
  canvasHost.appendChild(app.canvas);

  const pictures = new Map<string, Texture>();
  const loadedTextures: Texture[] = [];
  for (const [sourceId, url] of Object.entries(imageUrls)) {
    const tex = await Assets.load<Texture>(url);
    pictures.set(sourceId, tex);
    loadedTextures.push(tex);
  }

  const rootStage = new Container();
  const scale = (JUDGE_CANVAS_SIZE / 768) * fitFactor;
  const offset = (JUDGE_CANVAS_SIZE * (1 - fitFactor)) / 2;
  rootStage.position.set(offset, offset);
  rootStage.scale.set(scale, scale);
  app.stage.addChild(rootStage);

  const restContainer = new Container();
  const mainTex = await ensureRigPictures(
    rig,
    pictures,
    imageUrls,
    loadedTextures,
  );
  if (mainTex) {
    const spr = new Sprite(mainTex);
    restContainer.addChild(spr);
  }
  const rigParent = new Container();
  rootStage.addChild(restContainer);
  rootStage.addChild(rigParent);

  const layout = makeDummyLayout();
  const doc = readMotion({
    schemaVersion: 1,
    rigs: [rig],
    clips: [clip],
  });

  const player = playMotion(
    {
      layout,
      pictures,
      front: () => undefined,
      artwork: () => undefined,
      rig: () => ({
        parent: rigParent,
        rest: restContainer,
        layers: [
          {
            kind: "artwork",
            transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
            opacity: 1,
            tint: "#ffffff",
          },
        ],
      }),
    },
    doc,
  );

  player.play(clip.id, 0, { target: rig.target });
  player.draw(0);

  const durationMs = Math.max(400, clip.length + clip.hold);
  const looping = Boolean(clip.loop);
  return { app, player, durationMs, looping, textures: loadedTextures };
}

export type SharedPlayerGroup = {
  drawAll: (elapsedMs: number) => void;
  destroy: () => void;
};

export async function mountSharedWebGLPlayers(
  items: readonly {
    canvasHost: HTMLElement;
    rig: Rig;
    clip: Movement;
  }[],
  imageUrls: Record<string, string>,
): Promise<SharedPlayerGroup> {
  const app = new Application();
  await app.init({
    width: 300,
    height: 300,
    backgroundAlpha: 0,
    antialias: true,
    preference: "webgl",
    preserveDrawingBuffer: true,
  });

  const pictures = new Map<string, Texture>();
  for (const [sourceId, url] of Object.entries(imageUrls)) {
    const tex = await Assets.load<Texture>(url);
    pictures.set(sourceId, tex);
  }

  const layout = makeDummyLayout();
  const entries: {
    root: Container;
    player: MotionPlayer;
    durationMs: number;
    looping: boolean;
    ctx: CanvasRenderingContext2D;
  }[] = [];

  for (const item of items) {
    const outCanvas = document.createElement("canvas");
    outCanvas.width = 300;
    outCanvas.height = 300;
    outCanvas.style.width = "100%";
    outCanvas.style.height = "auto";
    outCanvas.style.display = "block";
    item.canvasHost.appendChild(outCanvas);
    const ctx = outCanvas.getContext("2d");
    if (!ctx) continue;

    const root = new Container();
    root.visible = false;
    const scale = 300 / 768;
    root.scale.set(scale, scale);
    app.stage.addChild(root);

    const restContainer = new Container();
    const mainTex = await ensureRigPictures(item.rig, pictures, imageUrls);
    if (mainTex) {
      restContainer.addChild(new Sprite(mainTex));
    }
    const rigParent = new Container();
    root.addChild(restContainer);
    root.addChild(rigParent);

    const doc = readMotion({
      schemaVersion: 1,
      rigs: [item.rig],
      clips: [item.clip],
    });
    const player = playMotion(
      {
        layout,
        pictures,
        front: () => undefined,
        artwork: () => undefined,
        rig: () => ({
          parent: rigParent,
          rest: restContainer,
          layers: [
            {
              kind: "artwork",
              transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
              opacity: 1,
              tint: "#ffffff",
            },
          ],
        }),
      },
      doc,
    );
    player.play(item.clip.id, 0, { target: item.rig.target });
    entries.push({
      root,
      player,
      durationMs: Math.max(400, item.clip.length + item.clip.hold),
      looping: Boolean(item.clip.loop),
      ctx,
    });
  }

  const drawAll = (elapsedMs: number) => {
    for (const e of entries) {
      const t = e.looping
        ? elapsedMs % e.durationMs
        : Math.min(elapsedMs % (e.durationMs + 1000), e.durationMs);
      e.root.visible = true;
      e.player.draw(t);
      app.render();
      e.ctx.clearRect(0, 0, 300, 300);
      e.ctx.drawImage(app.canvas, 0, 0);
      e.root.visible = false;
    }
  };

  drawAll(0);

  return {
    drawAll,
    destroy: () => {
      for (const e of entries) {
        try {
          e.player.destroy();
        } catch {
          // ignore
        }
      }
      try {
        app.destroy(true, { children: true });
      } catch {
        // ignore
      }
    },
  };
}
