import type {
  DocumentProblem,
  DocumentState,
} from "@slotbench/animatica-document";
import { clipPictureIds, rigPictureIds } from "@slotbench/animatica-document";
import {
  clipEnd,
  scenePictures,
  targetKey,
  type Clip,
  type MotionDocument,
} from "@slotbench/motion";
import {
  drawScene,
  transformPoint,
  type BuiltScene,
  type Element,
  type Matrix,
  type Sprite,
} from "@slotbench/scene";

export type LayoutName = "landscape" | "portrait";

export type SelectionTarget =
  | { readonly kind: "scene" }
  | { readonly kind: "element"; readonly id: string }
  | { readonly kind: "symbol"; readonly id: string };

export function selectionKey(target: SelectionTarget): string {
  return target.kind === "scene" ? "scene" : `${target.kind}:${target.id}`;
}

export function sameSelection(
  a: SelectionTarget | null,
  b: SelectionTarget | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return selectionKey(a) === selectionKey(b);
}

export interface ClipStatus {
  readonly clip: Clip;
  readonly playable: boolean;
  readonly problems: readonly DocumentProblem[];
}

export interface SceneItem {
  readonly target: SelectionTarget;
  readonly key: string;
  readonly name: string;
  readonly kindLabel: string;
  readonly elementKind: Element["kind"] | "symbol" | "scene";
  readonly thumbnailId: string | undefined;
  readonly thumbnailProvisional: string | undefined;
  readonly indented: boolean;
  readonly clips: readonly ClipStatus[];
  readonly playableClips: readonly Clip[];
  readonly brokenClips: readonly ClipStatus[];
  /** Single source of truth for "moves": at least one clip that can be played. */
  readonly moves: boolean;
  readonly clipCount: number;
  readonly hasBrokenClip: boolean;
  /** Whether this item has a visible presence in the active layout. */
  readonly inLayout: boolean;
  /** Number of visible copies in view (for symbols on the reels). */
  readonly copiesInView: number;
}

export type RailEntry =
  | { readonly kind: "header"; readonly id: string; readonly label: string }
  | { readonly kind: "item"; readonly item: SceneItem };

export interface BrokenClipSummary {
  readonly item: SceneItem;
  readonly status: ClipStatus;
}

export interface StageHitBox {
  readonly key: string;
  readonly item: SceneItem;
  readonly leftPct: number;
  readonly topPct: number;
  readonly widthPct: number;
  readonly heightPct: number;
  /** For symbols, pin only on each cell; for elements, pill tag. */
  readonly isSymbolCell: boolean;
  readonly cell?: { readonly column: number; readonly row: number };
  /** True for the primary copy of a symbol (gets keyboard focus & primary outline). */
  readonly isPrimaryCopy: boolean;
  /** Tag placement hints so overlapping boxes remain reachable and readable. */
  readonly tagAnchor:
    | "top-center"
    | "top-left"
    | "top-right"
    | "bottom-center"
    | "bottom-left"
    | "bottom-right";
  /** True when showing the longer "can't play" words on phone would overlap the reels. */
  readonly compactWarnOnPhone: boolean;
}

export interface SceneAnalysis {
  readonly layout: LayoutName;
  readonly hasPortraitLayout: boolean;
  readonly sceneSize: { readonly width: number; readonly height: number };
  readonly motionUnusable: DocumentProblem | undefined;
  readonly railEntries: readonly RailEntry[];
  readonly items: readonly SceneItem[];
  readonly realItems: readonly SceneItem[];
  readonly movingCount: number;
  readonly stillCount: number;
  readonly brokenClips: readonly BrokenClipSummary[];
  readonly playableIdleClipIds: ReadonlySet<string>;
  readonly hasAnyPlayableIdle: boolean;
  readonly hitBoxes: readonly StageHitBox[];
  readonly itemByKey: (key: string) => SceneItem | undefined;
}

const UNUSABLE_CODES = new Set<DocumentProblem["code"]>([
  "missing-document",
  "wrong-checksum",
  "unreadable-motion",
]);

const RIG_BREAKING_CODES = new Set<DocumentProblem["code"]>([
  "duplicate-rig",
  "duplicate-bone",
  "missing-parent",
  "bone-cycle",
  "duplicate-part",
  "mesh-index",
  "weight-sum",
  "missing-weight-bone",
  "duplicate-weight-bone",
  "missing-element",
  "missing-symbol",
]);

const SELECTABLE_ELEMENT_KINDS = new Set<Element["kind"]>([
  "background",
  "foreground",
  "frame",
  "panel",
  "overlay",
  "prop",
]);

function elementKindLabel(kind: Element["kind"]): string {
  switch (kind) {
    case "background":
      return "Background";
    case "foreground":
      return "Foreground";
    case "frame":
      return "Frame";
    case "panel":
      return "Panel";
    case "overlay":
      return "Overlay";
    case "prop":
      return "Prop";
    default:
      return "Element";
  }
}

/** Single function defining whether an element moves (at least one playable clip). */
export function elementMoves(item: Pick<SceneItem, "playableClips">): boolean {
  return item.playableClips.length > 0;
}

function collectClipProblems(
  scene: BuiltScene,
  motion: MotionDocument,
  problems: readonly DocumentProblem[],
  shownPictures: ReadonlyMap<string, string>,
): Map<string, DocumentProblem[]> {
  const byClipId = new Map<string, DocumentProblem[]>();
  const push = (clipId: string, problem: DocumentProblem) => {
    const list = byClipId.get(clipId);
    if (list) {
      if (!list.includes(problem)) list.push(problem);
    } else {
      byClipId.set(clipId, [problem]);
    }
  };

  const missingPictureIds = new Set<string>();
  const missingPictureProblem = new Map<string, DocumentProblem>();
  for (const problem of problems) {
    if (
      problem.source === "store" &&
      problem.code === "missing-picture" &&
      typeof problem.path[2] === "string"
    ) {
      missingPictureIds.add(problem.path[2]);
      missingPictureProblem.set(problem.path[2], problem);
    }
  }

  // Index rig-level problems by target key (when matching the shown picture or breaking the rig).
  const rigProblemsByTarget = new Map<string, DocumentProblem[]>();
  const pushRigProblem = (key: string, problem: DocumentProblem) => {
    const list = rigProblemsByTarget.get(key);
    if (list) {
      if (!list.includes(problem)) list.push(problem);
    } else {
      rigProblemsByTarget.set(key, [problem]);
    }
  };

  for (const problem of problems) {
    if (
      problem.source === "motion" &&
      problem.path[0] === "rigs" &&
      typeof problem.path[1] === "number"
    ) {
      const rig = motion.rigs[problem.path[1]];
      if (!rig) continue;
      const key = targetKey(rig.target);
      const shown = shownPictures.get(key);
      if (
        RIG_BREAKING_CODES.has(problem.code) &&
        (shown === undefined || rig.variant.id === shown)
      ) {
        pushRigProblem(key, problem);
      } else if (
        problem.code === "picture-changed" ||
        problem.code === "fitted-rig-mismatch"
      ) {
        pushRigProblem(key, problem);
      }
    } else if (
      problem.source === "scene" &&
      problem.path[0] === "animation" &&
      problem.path[1] === "fitted" &&
      typeof problem.path[2] === "number"
    ) {
      const fitted = scene.animation?.fitted[problem.path[2]];
      if (!fitted) continue;
      if (
        problem.code === "picture-changed" ||
        problem.code === "fitted-rig-mismatch"
      ) {
        pushRigProblem(targetKey(fitted.target), problem);
      }
    }
  }

  // Check missing picture files referenced by rigs.
  if (missingPictureIds.size > 0) {
    for (const rig of motion.rigs) {
      const key = targetKey(rig.target);
      const shown = shownPictures.get(key);
      if (shown !== undefined && rig.variant.id !== shown) continue;
      for (const picId of rigPictureIds(rig)) {
        const prob = missingPictureProblem.get(picId);
        if (prob) pushRigProblem(key, prob);
      }
    }
  }

  // Direct clip problems + missing pictures + rig problems.
  for (const problem of problems) {
    if (
      problem.source === "motion" &&
      problem.path[0] === "clips" &&
      typeof problem.path[1] === "number"
    ) {
      const clip = motion.clips[problem.path[1]];
      if (clip) push(clip.id, problem);
    }
  }

  for (const clip of motion.clips) {
    if (clip.kind === "movement") {
      const key = targetKey(clip.target);
      for (const prob of rigProblemsByTarget.get(key) ?? []) {
        push(clip.id, prob);
      }
    }
    if (missingPictureIds.size > 0) {
      for (const picId of clipPictureIds(clip)) {
        const prob = missingPictureProblem.get(picId);
        if (prob) push(clip.id, prob);
      }
    }
  }

  return byClipId;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function spriteBox(sprite: Pick<Sprite, "size" | "transform">): Box {
  const { width, height } = sprite.size;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const u of [0, width]) {
    for (const v of [0, height]) {
      const pt = transformPoint(sprite.transform, { x: u, y: v });
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function clampBox(box: Box, sceneW: number, sceneH: number): Box | undefined {
  const x0 = Math.max(0, Math.min(sceneW, box.x));
  const y0 = Math.max(0, Math.min(sceneH, box.y));
  const x1 = Math.max(0, Math.min(sceneW, box.x + box.width));
  const y1 = Math.max(0, Math.min(sceneH, box.y + box.height));
  if (x1 <= x0 || y1 <= y0) return undefined;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function boxesOverlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function matrixBox(size: { width: number; height: number }, transform: Matrix) {
  return spriteBox({ size, transform });
}

export function analyzeScene(
  doc: DocumentState,
  requestedLayout: LayoutName,
): SceneAnalysis {
  const { scene, motion, problems } = doc;
  const hasPortraitLayout = scene.layouts.portrait !== undefined;
  const layout: LayoutName =
    requestedLayout === "portrait" && hasPortraitLayout
      ? "portrait"
      : "landscape";
  const activeLayout =
    layout === "portrait" && scene.layouts.portrait
      ? scene.layouts.portrait
      : scene.layouts.landscape;
  const sceneSize = activeLayout.size;

  const motionUnusable = problems.find((p) => UNUSABLE_CODES.has(p.code));
  const shownPictures = scenePictures(scene, layout);
  const clipProblemsMap =
    motion && !motionUnusable
      ? collectClipProblems(scene, motion, problems, shownPictures)
      : new Map<string, DocumentProblem[]>();

  const drawn = drawScene(scene, 0, { layout, lighting: false });

  // Build map of elementId -> primary visible sprite (for hit boxes & visibility).
  const elementsById = new Map(scene.hierarchy.elements.map((e) => [e.id, e]));
  const primarySpriteByElement = new Map<string, Sprite>();
  for (const sprite of drawn.sprites) {
    if (
      sprite.kind === "reels" ||
      sprite.kind === "symbolShadow" ||
      sprite.kind === "lightEffect"
    ) {
      continue;
    }
    if (sprite.kind === "artwork") {
      // Find owning prop
      const owner = scene.hierarchy.elements.find(
        (e) => e.kind === "prop" && e.children.includes(sprite.elementId),
      );
      if (owner) primarySpriteByElement.set(owner.id, sprite);
    } else if (sprite.kind !== "shadow" && sprite.kind !== "glow") {
      primarySpriteByElement.set(sprite.elementId, sprite);
    }
  }

  // Count visible cells per symbol & compute reels bounding box.
  const cellsBySymbol = new Map<
    string,
    { column: number; row: number; box: Box }[]
  >();
  let reelsMinX = Infinity;
  let reelsMinY = Infinity;
  let reelsMaxX = -Infinity;
  let reelsMaxY = -Infinity;
  const reelsElement = scene.hierarchy.elements.find((e) => e.kind === "reels");
  const reelsVisible = reelsElement
    ? (drawn.nodes.get(reelsElement.id)?.visible ?? false)
    : false;
  if (reelsVisible) {
    for (const cell of drawn.cells) {
      const box = matrixBox(cell.size, cell.transform);
      reelsMinX = Math.min(reelsMinX, box.x);
      reelsMinY = Math.min(reelsMinY, box.y);
      reelsMaxX = Math.max(reelsMaxX, box.x + box.width);
      reelsMaxY = Math.max(reelsMaxY, box.y + box.height);
      const list = cellsBySymbol.get(cell.symbol);
      const entry = { column: cell.column, row: cell.row, box };
      if (list) list.push(entry);
      else cellsBySymbol.set(cell.symbol, [entry]);
    }
  }
  const reelsBox: Box | undefined =
    Number.isFinite(reelsMinX) && reelsMaxX > reelsMinX
      ? {
          x: reelsMinX,
          y: reelsMinY,
          width: reelsMaxX - reelsMinX,
          height: reelsMaxY - reelsMinY,
        }
      : undefined;

  // Group clips by target key.
  const clipsByTarget = new Map<string, ClipStatus[]>();
  const playableIdleClipIds = new Set<string>();
  if (motion && !motionUnusable) {
    for (const clip of motion.clips) {
      const probs = clipProblemsMap.get(clip.id) ?? [];
      const playable = probs.length === 0;
      const status: ClipStatus = { clip, playable, problems: probs };
      const key = clip.kind === "movement" ? targetKey(clip.target) : "scene";
      const list = clipsByTarget.get(key);
      if (list) list.push(status);
      else clipsByTarget.set(key, [status]);
      if (playable && clip.name.trim() === "idle") {
        // A scene clip placed at "game" needs a runtime position and cannot idle without one.
        const needsPosition =
          (clip.kind === "effect" || clip.kind === "frames") &&
          clip.place.kind === "game";
        if (!needsPosition && clipEnd(clip) > 0) {
          playableIdleClipIds.add(clip.id);
        }
      }
    }
  }

  const makeItem = (params: {
    target: SelectionTarget;
    name: string;
    kindLabel: string;
    elementKind: SceneItem["elementKind"];
    thumbnailId: string | undefined;
    thumbnailProvisional?: string | undefined;
    indented: boolean;
    inLayout: boolean;
    copiesInView: number;
  }): SceneItem => {
    const key = selectionKey(params.target);
    const clips = clipsByTarget.get(key) ?? [];
    const playableClips = clips.filter((c) => c.playable).map((c) => c.clip);
    const brokenClips = clips.filter((c) => !c.playable);
    const moves = elementMoves({ playableClips });
    return {
      target: params.target,
      key,
      name: params.name,
      kindLabel: params.kindLabel,
      elementKind: params.elementKind,
      thumbnailId: params.thumbnailId,
      thumbnailProvisional: params.thumbnailProvisional,
      indented: params.indented,
      clips,
      playableClips,
      brokenClips,
      moves,
      clipCount: clips.length,
      hasBrokenClip: brokenClips.length > 0,
      inLayout: params.inLayout,
      copiesInView: params.copiesInView,
    };
  };

  const railEntries: RailEntry[] = [];
  const items: SceneItem[] = [];
  const realItems: SceneItem[] = [];
  const itemsMap = new Map<string, SceneItem>();

  const registerItem = (item: SceneItem, isReal: boolean) => {
    items.push(item);
    if (isReal) realItems.push(item);
    itemsMap.set(item.key, item);
    railEntries.push({ kind: "item", item });
  };

  // 1. "The scene" always comes first.
  registerItem(
    makeItem({
      target: { kind: "scene" },
      name: "The scene",
      kindLabel: "Scene",
      elementKind: "scene",
      thumbnailId: undefined,
      indented: false,
      inLayout: true,
      copiesInView: 0,
    }),
    false,
  );

  // Build symbol list (either scene.symbols or unique grid.symbols for provisional scenes).
  const buildSymbolItems = (indented: boolean): SceneItem[] => {
    if (scene.symbols && scene.symbols.length > 0) {
      return scene.symbols.map((sym) => {
        const copies = cellsBySymbol.get(sym.id)?.length ?? 0;
        return makeItem({
          target: { kind: "symbol", id: sym.id },
          name: sym.name,
          kindLabel: "Symbol",
          elementKind: "symbol",
          thumbnailId: shownPictures.get(`symbol:${sym.id}`) ?? sym.variantId,
          indented,
          inLayout: reelsVisible && copies > 0,
          copiesInView: copies,
        });
      });
    }
    const seen = new Set<string>();
    const out: SceneItem[] = [];
    for (const symId of scene.grid.symbols) {
      if (seen.has(symId)) continue;
      seen.add(symId);
      const copies = cellsBySymbol.get(symId)?.length ?? 0;
      const label = symId.charAt(0).toUpperCase() + symId.slice(1);
      out.push(
        makeItem({
          target: { kind: "symbol", id: symId },
          name: label,
          kindLabel: "Symbol",
          elementKind: "symbol",
          thumbnailId: undefined,
          thumbnailProvisional: symId,
          indented,
          inLayout: reelsVisible && copies > 0,
          copiesInView: copies,
        }),
      );
    }
    return out;
  };

  // Helper: check if a subtree contains the reels element.
  const containsReels = (id: string): boolean => {
    const el = elementsById.get(id);
    if (!el) return false;
    if (el.kind === "reels") return true;
    if ("children" in el) return el.children.some(containsReels);
    return false;
  };

  const landscapePictures = scenePictures(scene, "landscape");

  // Walk Scenaria hierarchy front-to-back.
  let emittedElementsHeader = false;
  const ensureElementsHeader = () => {
    if (!emittedElementsHeader) {
      emittedElementsHeader = true;
      railEntries.push({
        kind: "header",
        id: "hdr-elements",
        label: "Elements",
      });
    }
  };

  const addElementItem = (el: Element, indented: boolean) => {
    if (!SELECTABLE_ELEMENT_KINDS.has(el.kind)) return;
    const key = `element:${el.id}`;
    const thumb =
      shownPictures.get(key) ??
      landscapePictures.get(key) ??
      ("variantId" in el ? el.variantId : undefined);
    const inLayout = primarySpriteByElement.has(el.id);
    registerItem(
      makeItem({
        target: { kind: "element", id: el.id },
        name: el.name,
        kindLabel: elementKindLabel(el.kind),
        elementKind: el.kind,
        thumbnailId: thumb,
        indented,
        inLayout,
        copiesInView: 0,
      }),
      true,
    );
  };

  const walkElement = (id: string, insideReelsGroup: boolean) => {
    const el = elementsById.get(id);
    if (!el) return;
    if (el.kind === "reels") {
      if (!insideReelsGroup) {
        railEntries.push({ kind: "header", id: "hdr-reels", label: "Reels" });
      }
      for (const symItem of buildSymbolItems(true)) {
        registerItem(symItem, true);
      }
      return;
    }
    if (el.kind === "group") {
      if (containsReels(el.id)) {
        railEntries.push({
          kind: "header",
          id: `hdr-${el.id}`,
          label: "Reels",
        });
        for (const childId of el.children) {
          walkElement(childId, true);
        }
      } else {
        for (const childId of el.children) {
          walkElement(childId, insideReelsGroup);
        }
      }
      return;
    }
    if (SELECTABLE_ELEMENT_KINDS.has(el.kind)) {
      if (!insideReelsGroup && el.kind !== "background") {
        ensureElementsHeader();
      }
      addElementItem(el, insideReelsGroup);
    }
  };

  for (const rootId of scene.hierarchy.roots) {
    walkElement(rootId, false);
  }

  // Compute counts & broken clip summaries from realItems + scene.
  const movingCount = realItems.filter((item) => elementMoves(item)).length;
  const stillCount = realItems.length - movingCount;
  const brokenClips: BrokenClipSummary[] = [];
  for (const item of items) {
    for (const status of item.brokenClips) {
      brokenClips.push({ item, status });
    }
  }

  // Build hit boxes in DOM order (back-to-front, with frame/panel/overlay below symbols so every kind is clickable).
  const hitBoxes: StageHitBox[] = [];
  const toPctBox = (box: Box) => ({
    leftPct: (box.x / sceneSize.width) * 100,
    topPct: (box.y / sceneSize.height) * 100,
    widthPct: (box.width / sceneSize.width) * 100,
    heightPct: (box.height / sceneSize.height) * 100,
  });

  const orderedElements = realItems
    .filter((item) => item.target.kind === "element" && item.inLayout)
    .reverse(); // back-to-front

  // Layer ordering for hit buttons:
  // 1) background, 2) panel, 3) overlay, 4) frame, 5) symbol cells, 6) props & foreground.
  const layerRank = (kind: SceneItem["elementKind"]): number => {
    switch (kind) {
      case "background":
        return 0;
      case "panel":
        return 1;
      case "overlay":
        return 2;
      case "frame":
        return 3;
      case "prop":
        return 5;
      case "foreground":
        return 6;
      default:
        return 4;
    }
  };

  const elementHits = orderedElements
    .map((item) => {
      if (item.target.kind !== "element") return undefined;
      const sprite = primarySpriteByElement.get(item.target.id);
      if (!sprite) return undefined;
      const clamped = clampBox(
        spriteBox(sprite),
        sceneSize.width,
        sceneSize.height,
      );
      if (!clamped) return undefined;
      let tagAnchor: StageHitBox["tagAnchor"] = "top-center";
      if (item.elementKind === "background") tagAnchor = "top-right";
      else if (item.elementKind === "frame") tagAnchor = "bottom-center";
      else if (item.elementKind === "overlay") tagAnchor = "top-left";
      else if (item.elementKind === "panel") tagAnchor = "bottom-left";
      else if (item.elementKind === "foreground") tagAnchor = "bottom-center";

      // Check whether a wider "can't play" tag on a phone would encroach on the reels.
      let compactWarnOnPhone = false;
      if (
        item.hasBrokenClip &&
        reelsBox &&
        item.elementKind === "prop" &&
        !boxesOverlap(clamped, reelsBox)
      ) {
        const nearReelsHorizontally =
          clamped.x >= reelsBox.x + reelsBox.width - sceneSize.width * 0.08 ||
          clamped.x + clamped.width <= reelsBox.x + sceneSize.width * 0.08;
        const overlapsReelsVertically =
          clamped.y < reelsBox.y + reelsBox.height &&
          clamped.y + clamped.height > reelsBox.y;
        compactWarnOnPhone = nearReelsHorizontally && overlapsReelsVertically;
      }

      return {
        rank: layerRank(item.elementKind),
        hit: {
          key: item.key,
          item,
          ...toPctBox(clamped),
          isSymbolCell: false,
          isPrimaryCopy: true,
          tagAnchor,
          compactWarnOnPhone,
        } satisfies StageHitBox,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);

  for (const entry of elementHits) {
    if (entry.rank < 4) hitBoxes.push(entry.hit);
  }

  // Symbol cells sit on top of background/panel/overlay/frame.
  const symbolItems = realItems.filter(
    (item) => item.target.kind === "symbol" && item.inLayout,
  );
  for (const symItem of symbolItems) {
    if (symItem.target.kind !== "symbol") continue;
    const cells = cellsBySymbol.get(symItem.target.id) ?? [];
    cells.forEach((cell, index) => {
      const clamped = clampBox(cell.box, sceneSize.width, sceneSize.height);
      if (!clamped) return;
      hitBoxes.push({
        key: `${symItem.key}:${cell.column.toString()},${cell.row.toString()}`,
        item: symItem,
        ...toPctBox(clamped),
        isSymbolCell: true,
        cell: { column: cell.column, row: cell.row },
        isPrimaryCopy: index === 0,
        tagAnchor: "top-center",
        compactWarnOnPhone: false,
      });
    });
  }

  // Props and foreground sit on top of symbol cells.
  for (const entry of elementHits) {
    if (entry.rank >= 4) hitBoxes.push(entry.hit);
  }

  return {
    layout,
    hasPortraitLayout,
    sceneSize,
    motionUnusable,
    railEntries,
    items,
    realItems,
    movingCount,
    stillCount,
    brokenClips,
    playableIdleClipIds,
    hasAnyPlayableIdle: playableIdleClipIds.size > 0,
    hitBoxes,
    itemByKey: (key) => itemsMap.get(key),
  };
}
