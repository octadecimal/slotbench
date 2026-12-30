import type {
  DocumentProblem,
  DocumentState,
} from "@slotbench/animatica-document";
import { clipPictureIds, rigPictureIds } from "@slotbench/animatica-document";
import {
  clipEnd,
  clipSubject,
  resolvePlace,
  scenePictures,
  targetKey,
  type Clip,
  type MotionDocument,
  type Place,
  type Sequence,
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

/**
 * Returns a `BuiltScene` safe to pass to `drawScene` / `scenePictures`.
 * Unsaved `AnimaticaDocument` drafts set `scene.animation.motion` to `"not-known"`,
 * which fails `BuiltScene.parse` inside `drawScene` even though rest drawing never reads `animation`.
 */
export function sceneForDrawing(scene: BuiltScene): BuiltScene {
  if (scene.animation?.motion !== "not-known") return scene;
  const copy: BuiltScene = { ...scene };
  delete copy.animation;
  return copy;
}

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
  readonly stillInLayout: boolean;
  readonly stillReason: string | undefined;
}

export type AnyClipLike =
  Clip | { readonly id: string; readonly name: string; readonly kind: string };

export interface PlayableDirectBlock {
  readonly block: Sequence["blocks"][number];
  readonly clip: Exclude<Clip, Sequence>;
}

/**
 * Single source of truth for a sequence's playable direct blocks:
 * direct blocks whose target clip exists, is not a sequence, and passes `isPlayableLeaf`.
 * Nested sequences are never followed.
 */
export function playableDirectSequenceBlocks(
  motion: MotionDocument,
  sequence: {
    readonly kind: string;
    readonly blocks?: readonly Sequence["blocks"][number][];
  },
  isPlayableLeaf?: (clip: Exclude<Clip, Sequence>) => boolean,
): PlayableDirectBlock[] {
  if (sequence.kind !== "sequence" || !sequence.blocks) {
    return [];
  }
  const byId = new Map(motion.clips.map((c) => [c.id, c]));
  const out: PlayableDirectBlock[] = [];
  for (const block of sequence.blocks) {
    const child = byId.get(block.clipId);
    if (!child || child.kind === "sequence") continue;
    if (isPlayableLeaf && !isPlayableLeaf(child)) continue;
    out.push({ block, clip: child });
  }
  return out;
}

/**
 * Returns true only when it is certain a clip cannot move anything in the active
 * layout. In every doubtful case, returns false so playback stays active.
 */
export function clipCertainlyStill(
  drawableScene: BuiltScene,
  layout: LayoutName,
  look: string | undefined,
  drawnElementIds: ReadonlySet<string>,
  drawnCells: readonly { readonly symbol: string }[],
  motion: MotionDocument,
  clip: AnyClipLike,
  placeOverride?: Place,
): boolean {
  if (clip.kind === "movement" && "target" in clip) {
    const subject = clipSubject(clip);
    if (subject.kind === "element") {
      return !drawnElementIds.has(subject.id);
    }
    if (subject.kind === "symbol") {
      if (placeOverride?.kind === "reel" || placeOverride?.kind === "game") {
        return false;
      }
      return !drawnCells.some((cell) => cell.symbol === subject.id);
    }
  }
  if ((clip.kind === "frames" || clip.kind === "effect") && "place" in clip) {
    const place = placeOverride ?? clip.place;
    if (place.kind === "game") return false;
    if (place.kind === "element" && !drawnElementIds.has(place.id)) {
      return true;
    }
    return (
      resolvePlace(drawableScene, place, undefined, layout, look).kind !==
      "placed"
    );
  }
  if (clip.kind === "sequence" && "blocks" in clip) {
    const direct = playableDirectSequenceBlocks(motion, clip);
    return !direct.some(
      ({ block, clip: child }) =>
        !clipCertainlyStill(
          drawableScene,
          layout,
          look,
          drawnElementIds,
          drawnCells,
          motion,
          child,
          block.place,
        ),
    );
  }
  return false;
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
  readonly item: SceneItem | undefined;
  readonly targetLabel: string;
  readonly status: ClipStatus;
}

export interface DisplayNameEntry {
  readonly key: string;
  readonly rawName: string;
  /** Parent group names from nearest enclosing group outward. */
  readonly ancestors: readonly string[];
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

function capitalizeLeading(part: string): string {
  const trimmed = part.trim();
  if (!trimmed) return "";
  const first = trimmed.charAt(0);
  const upper = first.toUpperCase();
  return first === upper ? trimmed : `${upper}${trimmed.slice(1)}`;
}

/**
 * Single display-name resolver used by the list, stage labels, details panel,
 * toolbar crumb, and screen-reader text. Display only: unique stored names stay
 * unchanged; duplicate names are prefixed with the distinguishing parent part
 * from the scene hierarchy ("Spin button, face"), or numbered in list order
 * ("face 1", "face 2") when the hierarchy cannot tell them apart.
 */
export function resolveDisplayNames(
  entries: readonly DisplayNameEntry[],
): Map<string, string> {
  const result = new Map<string, string>();
  const rawCounts = new Map<string, number>();
  for (const entry of entries) {
    const key = normalizeName(entry.rawName);
    rawCounts.set(key, (rawCounts.get(key) ?? 0) + 1);
  }

  interface Candidate {
    readonly entry: DisplayNameEntry;
    readonly parts: string[];
    label: string;
    nextDepth: number;
  }

  const formatLabel = (parts: readonly string[], rawName: string): string => {
    if (parts.length === 0) return rawName;
    const [first, ...rest] = parts;
    const head = capitalizeLeading(first ?? "");
    return [...(head ? [head] : []), ...rest, rawName].join(", ");
  };

  const candidates: Candidate[] = entries.map((entry) => ({
    entry,
    parts: [],
    label: entry.rawName,
    nextDepth: 0,
  }));

  // Track already-finalized normalized labels so numbered fallbacks never collide.
  const takenLabels = new Set<string>();
  for (const c of candidates) {
    if ((rawCounts.get(normalizeName(c.entry.rawName)) ?? 0) === 1) {
      result.set(c.entry.key, c.entry.rawName);
      takenLabels.add(normalizeName(c.entry.rawName));
    }
  }

  let unresolved = candidates.filter((c) => !result.has(c.entry.key));
  while (unresolved.length > 0) {
    const groups = new Map<string, Candidate[]>();
    for (const c of unresolved) {
      const k = normalizeName(c.label);
      const list = groups.get(k);
      if (list) list.push(c);
      else groups.set(k, [c]);
    }

    const nextUnresolved: Candidate[] = [];
    for (const group of groups.values()) {
      if (group.length === 1) {
        const only = group[0];
        if (only) {
          const norm = normalizeName(only.label);
          if (!takenLabels.has(norm)) {
            result.set(only.entry.key, only.label);
            takenLabels.add(norm);
            continue;
          }
        }
      }

      // Look for the nearest ancestor depth that actually distinguishes items in this colliding group.
      const startDepth = Math.min(...group.map((c) => c.nextDepth));
      const maxAncestors = Math.max(
        ...group.map((c) => c.entry.ancestors.length),
      );
      let distinguishingDepth = -1;
      for (let d = startDepth; d < maxAncestors; d++) {
        const distinct = new Set<string>();
        for (const c of group) {
          const anc = c.entry.ancestors[d]?.trim() ?? "";
          distinct.add(normalizeName(anc));
        }
        if (distinct.size > 1) {
          distinguishingDepth = d;
          break;
        }
      }

      if (distinguishingDepth !== -1) {
        for (const c of group) {
          const anc = c.entry.ancestors[distinguishingDepth]?.trim();
          if (anc) {
            c.parts.unshift(anc);
            c.label = formatLabel(c.parts, c.entry.rawName);
          }
          c.nextDepth = distinguishingDepth + 1;
          nextUnresolved.push(c);
        }
      } else {
        // Hierarchy has no distinguishing part: number in list order.
        let n = 1;
        for (const c of group) {
          let numbered = `${c.label} ${n.toString()}`;
          while (takenLabels.has(normalizeName(numbered))) {
            n += 1;
            numbered = `${c.label} ${n.toString()}`;
          }
          result.set(c.entry.key, numbered);
          takenLabels.add(normalizeName(numbered));
          n += 1;
        }
      }
    }

    unresolved = nextUnresolved;
  }

  return result;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TagPlacementInput {
  readonly key: string;
  readonly elementKind: SceneItem["elementKind"];
  readonly elementRect: Rect;
  readonly tagSize: { readonly width: number; readonly height: number };
  readonly priority: number;
}

function overlapArea(a: Rect, b: Rect): number {
  const ox = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  const oy = Math.max(
    0,
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  );
  return ox * oy;
}

function rectsCollideWithGap(a: Rect, b: Rect, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

function rectDistance(a: Rect, b: Rect): number {
  const dx = Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width));
  const dy = Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));
  return Math.hypot(dx, dy);
}

/**
 * Places visible stage tags inside the scene box so no two tags overlap,
 * none leaves the scene, none covers a reel or element pin, tags sit outside
 * their element's picture where there is room, and tags avoid covering any
 * prop's figure/face.
 */
export function placeTagRects(
  stage: { readonly width: number; readonly height: number },
  tags: readonly TagPlacementInput[],
  figureObstacles: readonly { readonly key: string; readonly rect: Rect }[],
  pinObstacles: readonly Rect[] = [],
  reelsRect?: Rect,
): Map<string, { readonly x: number; readonly y: number }> {
  const placements = new Map<
    string,
    { readonly x: number; readonly y: number }
  >();
  if (stage.width <= 0 || stage.height <= 0 || tags.length === 0) {
    return placements;
  }

  const ordered = [...tags].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const areaA = a.elementRect.width * a.elementRect.height;
    const areaB = b.elementRect.width * b.elementRect.height;
    if (Math.abs(areaA - areaB) > 1) return areaA - areaB;
    if (Math.abs(a.elementRect.y - b.elementRect.y) > 1) {
      return a.elementRect.y - b.elementRect.y;
    }
    return a.elementRect.x - b.elementRect.x;
  });

  const placedRects: Rect[] = [];
  const gap = 4;

  for (const tag of ordered) {
    const tw = Math.min(tag.tagSize.width, Math.max(1, stage.width - 2));
    const th = Math.min(tag.tagSize.height, Math.max(1, stage.height - 2));
    const padX = Math.min(4, Math.max(0, (stage.width - tw) / 2));
    const padY = Math.min(4, Math.max(0, (stage.height - th) / 2));
    const maxX = Math.max(padX, stage.width - padX - tw);
    const maxY = Math.max(padY, stage.height - padY - th);
    const clampX = (x: number) => Math.max(padX, Math.min(maxX, x));
    const clampY = (y: number) => Math.max(padY, Math.min(maxY, y));

    const el = tag.elementRect;
    const elCenterX = el.x + (el.width - tw) / 2;
    const elCenterY = el.y + (el.height - th) / 2;

    const candidates: Rect[] = [];
    const seen = new Set<string>();
    const addCandidate = (x: number, y: number) => {
      const cx = clampX(x);
      const cy = clampY(y);
      const id = `${Math.round(cx).toString()},${Math.round(cy).toString()}`;
      if (seen.has(id)) return;
      seen.add(id);
      candidates.push({ x: cx, y: cy, width: tw, height: th });
    };

    // 1. Outside top edge (including a slightly higher band to clear neighboring pins)
    const aboveY = el.y - th - gap;
    if (aboveY >= padY) {
      addCandidate(elCenterX, aboveY);
      addCandidate(el.x, aboveY);
      addCandidate(el.x + el.width - tw, aboveY);
    }
    const highAboveY = aboveY - th - gap;
    if (highAboveY >= padY) {
      addCandidate(elCenterX, highAboveY);
      addCandidate(el.x + el.width - tw, highAboveY);
    }

    // 2. Outside bottom edge
    const belowY = el.y + el.height + gap;
    if (belowY + th <= stage.height - padY) {
      addCandidate(elCenterX, belowY);
      addCandidate(el.x, belowY);
      addCandidate(el.x + el.width - tw, belowY);
    }

    // 3. Outside left edge
    const leftX = el.x - tw - gap;
    if (leftX >= padX) {
      addCandidate(leftX, el.y);
      addCandidate(leftX, elCenterY);
      addCandidate(leftX, el.y + el.height - th);
    }

    // 4. Outside right edge
    const rightX = el.x + el.width + gap;
    if (rightX + tw <= stage.width - padX) {
      addCandidate(rightX, el.y);
      addCandidate(rightX, elCenterY);
      addCandidate(rightX, el.y + el.height - th);
    }

    // 5. Inside edges (fallback when the element touches scene bounds, e.g. background/foreground)
    if (tag.elementKind === "background") {
      addCandidate(maxX, padY);
      addCandidate(padX, padY);
      addCandidate(maxX, maxY);
      addCandidate(padX, maxY);
    } else if (tag.elementKind === "prop") {
      addCandidate(elCenterX, el.y + el.height - th - 4);
      addCandidate(el.x + 4, el.y + el.height - th - 4);
      addCandidate(el.x + el.width - tw - 4, el.y + el.height - th - 4);
      addCandidate(elCenterX, el.y + 4);
    } else {
      addCandidate(elCenterX, el.y + 4);
      addCandidate(el.x + 6, el.y + 4);
      addCandidate(el.x + el.width - tw - 6, el.y + 4);
      addCandidate(elCenterX, el.y + el.height - th - 4);
      addCandidate(el.x + 6, el.y + el.height - th - 4);
      addCandidate(el.x + el.width - tw - 6, el.y + el.height - th - 4);
    }

    const ownFaceRect: Rect | undefined =
      tag.elementKind === "prop"
        ? { x: el.x, y: el.y, width: el.width, height: el.height * 0.72 }
        : undefined;

    const scoreCandidate = (cand: Rect): number => {
      const ownOverlap =
        tag.elementKind === "background" ? 0 : overlapArea(cand, el);
      const ownFaceOverlap = ownFaceRect ? overlapArea(cand, ownFaceRect) : 0;
      let otherPropOverlap = 0;
      for (const obs of figureObstacles) {
        if (obs.key === tag.key) continue;
        otherPropOverlap += overlapArea(cand, obs.rect);
      }
      let pinOverlap = 0;
      for (const pin of pinObstacles) {
        pinOverlap += overlapArea(cand, pin);
      }
      const reelsOverlap =
        reelsRect && tag.elementKind === "prop"
          ? overlapArea(cand, reelsRect)
          : 0;
      const edgeDist = rectDistance(cand, el);
      const centerDist = Math.hypot(
        cand.x + cand.width / 2 - (el.x + el.width / 2),
        cand.y + cand.height / 2 - (el.y + el.height / 2),
      );
      return (
        pinOverlap * 20000 +
        ownFaceOverlap * 5000 +
        otherPropOverlap * 2000 +
        reelsOverlap * 400 +
        ownOverlap * 50 +
        edgeDist * 2 +
        centerDist * 0.05
      );
    };

    const pickBest = (
      pool: readonly Rect[],
      requiredGap: number,
      avoidPins: boolean,
    ): Rect | undefined => {
      let best: Rect | undefined;
      let bestScore = Infinity;
      for (const cand of pool) {
        if (
          placedRects.some((p) => rectsCollideWithGap(cand, p, requiredGap))
        ) {
          continue;
        }
        if (
          avoidPins &&
          pinObstacles.some((pin) => rectsCollideWithGap(cand, pin, 1))
        ) {
          continue;
        }
        const s = scoreCandidate(cand);
        if (s < bestScore) {
          bestScore = s;
          best = cand;
        }
      }
      return best;
    };

    let chosen = pickBest(candidates, gap, true);

    // 6. If direct edge slots collide with placed tags or pins, search nudged bands & stage grid.
    if (!chosen) {
      const extra: Rect[] = [];
      const addExtra = (x: number, y: number) => {
        const cx = clampX(x);
        const cy = clampY(y);
        const id = `${Math.round(cx).toString()},${Math.round(cy).toString()}`;
        if (seen.has(id)) return;
        seen.add(id);
        extra.push({ x: cx, y: cy, width: tw, height: th });
      };

      const stepX = Math.max(12, Math.min(40, tw * 0.4));
      const stepY = Math.max(10, th + gap);

      // Slide along horizontal bands above & below element
      for (const bandY of [
        aboveY,
        aboveY - th - gap,
        belowY,
        belowY + th + gap,
        el.y,
        el.y + el.height - th,
      ]) {
        if (bandY < padY || bandY > maxY) continue;
        for (let x = padX; x <= maxX; x += stepX) {
          addExtra(x, bandY);
        }
        addExtra(maxX, bandY);
      }

      // Slide along vertical bands left & right of element
      for (const bandX of [leftX, rightX]) {
        if (bandX < padX || bandX > maxX) continue;
        for (let y = padY; y <= maxY; y += stepY) {
          addExtra(bandX, y);
        }
        addExtra(bandX, maxY);
      }

      // Full stage grid fallback so crowded scenes still guarantee zero overlap with tags or pins
      for (let y = padY; y <= maxY; y += stepY) {
        for (let x = padX; x <= maxX; x += stepX) {
          addExtra(x, y);
        }
        addExtra(maxX, y);
      }

      const all = [...candidates, ...extra];
      chosen =
        pickBest(extra, gap, true) ??
        pickBest(all, 1, true) ??
        pickBest(all, gap, false) ??
        pickBest(all, 1, false) ??
        pickBest(all, 0, false);
    }

    const finalRect = chosen ?? {
      x: clampX(elCenterX),
      y: clampY(aboveY >= padY ? aboveY : belowY <= maxY ? belowY : padY),
      width: tw,
      height: th,
    };
    placedRects.push(finalRect);
    placements.set(tag.key, { x: finalRect.x, y: finalRect.y });
  }

  return placements;
}

export interface StageHitBox {
  readonly key: string;
  readonly item: SceneItem;
  readonly leftPct: number;
  readonly topPct: number;
  readonly widthPct: number;
  readonly heightPct: number;
  /** For symbols, pin only on each cell; for elements, pill tag or still pin. */
  readonly isSymbolCell: boolean;
  readonly cell?: { readonly column: number; readonly row: number };
  /** True for the primary copy of a symbol (gets keyboard focus & primary outline). */
  readonly isPrimaryCopy: boolean;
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
  readonly unattachedProblems: readonly DocumentProblem[];
  readonly playableClipIds: ReadonlySet<string>;
  readonly playableIdleClipIds: ReadonlySet<string>;
  readonly drawnElementIds: ReadonlySet<string>;
  readonly hasAnyPlayableIdle: boolean;
  readonly pictureLabels: ReadonlyMap<string, string>;
  readonly hitBoxes: readonly StageHitBox[];
  readonly itemByKey: (key: string) => SceneItem | undefined;
}

/** Single check for whether a clip name is an idle clip. */
export function isIdleClipName(name: string): boolean {
  return name.trim() === "idle";
}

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
    const subject = clipSubject(clip);
    if (subject.kind !== "scene") {
      const key = targetKey(subject);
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

interface RestSceneCache {
  readonly sceneId: BuiltScene["sceneId"];
  readonly hierarchy: BuiltScene["hierarchy"];
  readonly layouts: BuiltScene["layouts"];
  readonly variants: BuiltScene["variants"];
  readonly grid: BuiltScene["grid"];
  readonly looks: BuiltScene["looks"];
  readonly layout: LayoutName;
  readonly shownPictures: ReadonlyMap<string, string>;
  readonly drawn: ReturnType<typeof drawScene>;
}

let restSceneCache: RestSceneCache | undefined;

function restSceneDrawing(
  scene: BuiltScene,
  drawableScene: BuiltScene,
  layout: LayoutName,
): {
  readonly shownPictures: ReadonlyMap<string, string>;
  readonly drawn: ReturnType<typeof drawScene>;
} {
  if (
    restSceneCache !== undefined &&
    restSceneCache.layout === layout &&
    restSceneCache.sceneId === scene.sceneId &&
    restSceneCache.hierarchy === scene.hierarchy &&
    restSceneCache.layouts === scene.layouts &&
    restSceneCache.variants === scene.variants &&
    restSceneCache.grid === scene.grid &&
    restSceneCache.looks === scene.looks
  ) {
    return restSceneCache;
  }
  const shownPictures = scenePictures(drawableScene, layout);
  const drawn = drawScene(drawableScene, 0, { layout, lighting: false });
  restSceneCache = {
    sceneId: scene.sceneId,
    hierarchy: scene.hierarchy,
    layouts: scene.layouts,
    variants: scene.variants,
    grid: scene.grid,
    looks: scene.looks,
    layout,
    shownPictures,
    drawn,
  };
  return restSceneCache;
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

  const motionUnusable =
    problems.find((p) => p.code === "unreadable-motion") ??
    problems.find((p) => p.code === "wrong-checksum") ??
    problems.find((p) => p.code === "missing-document");
  const drawableScene = sceneForDrawing(scene);
  const { shownPictures, drawn } = restSceneDrawing(
    scene,
    drawableScene,
    layout,
  );
  const clipProblemsMap =
    motion && !motionUnusable
      ? collectClipProblems(scene, motion, problems, shownPictures)
      : new Map<string, DocumentProblem[]>();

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

  const drawnElementIds = new Set<string>(primarySpriteByElement.keys());
  for (const sprite of drawn.sprites) {
    drawnElementIds.add(sprite.elementId);
  }
  for (const [id, node] of drawn.nodes) {
    if (node.visible) drawnElementIds.add(id);
  }

  // Group clips by target key.
  const clipsByTarget = new Map<string, ClipStatus[]>();
  const playableClipIds = new Set<string>();
  const playableIdleClipIds = new Set<string>();
  if (motion && !motionUnusable) {
    for (const clip of motion.clips) {
      const probs = clipProblemsMap.get(clip.id) ?? [];
      const playable = probs.length === 0;
      const stillInLayout =
        playable &&
        clipCertainlyStill(
          drawableScene,
          layout,
          undefined,
          drawnElementIds,
          drawn.cells,
          motion,
          clip,
        );
      const stillReason = stillInLayout
        ? layout === "portrait"
          ? "Not visible in Portrait."
          : "Not visible in this layout."
        : undefined;
      const status: ClipStatus = {
        clip,
        playable,
        problems: probs,
        stillInLayout,
        stillReason,
      };
      const subject = clipSubject(clip);
      const key = subject.kind === "scene" ? "scene" : targetKey(subject);
      const list = clipsByTarget.get(key);
      if (list) list.push(status);
      else clipsByTarget.set(key, [status]);
      if (playable) {
        playableClipIds.add(clip.id);
        if (isIdleClipName(clip.name)) {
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
  }

  interface RawItemSpec {
    readonly target: SelectionTarget;
    readonly key: string;
    readonly rawName: string;
    readonly ancestors: readonly string[];
    readonly kindLabel: string;
    readonly elementKind: SceneItem["elementKind"];
    readonly thumbnailId: string | undefined;
    readonly thumbnailProvisional?: string | undefined;
    readonly indented: boolean;
    readonly inLayout: boolean;
    readonly copiesInView: number;
    readonly isReal: boolean;
  }

  const makeItem = (spec: RawItemSpec, displayName: string): SceneItem => {
    const clips = clipsByTarget.get(spec.key) ?? [];
    const playableClips = clips.filter((c) => c.playable).map((c) => c.clip);
    const brokenClips = clips.filter((c) => !c.playable);
    const moves = elementMoves({ playableClips });
    return {
      target: spec.target,
      key: spec.key,
      name: displayName,
      kindLabel: spec.kindLabel,
      elementKind: spec.elementKind,
      thumbnailId: spec.thumbnailId,
      thumbnailProvisional: spec.thumbnailProvisional,
      indented: spec.indented,
      clips,
      playableClips,
      brokenClips,
      moves,
      clipCount: clips.length,
      hasBrokenClip: brokenClips.length > 0,
      inLayout: spec.inLayout,
      copiesInView: spec.copiesInView,
    };
  };

  type RawRailEntry =
    | { readonly kind: "header"; readonly id: string; readonly label: string }
    | { readonly kind: "item"; readonly spec: RawItemSpec };

  const rawEntries: RawRailEntry[] = [];
  const rawSpecs: RawItemSpec[] = [];

  const registerSpec = (params: Omit<RawItemSpec, "key">) => {
    const spec: RawItemSpec = {
      ...params,
      key: selectionKey(params.target),
    };
    rawSpecs.push(spec);
    rawEntries.push({ kind: "item", spec });
  };

  // 1. "The scene" always comes first.
  registerSpec({
    target: { kind: "scene" },
    rawName: "The scene",
    ancestors: [],
    kindLabel: "Scene",
    elementKind: "scene",
    thumbnailId: undefined,
    indented: false,
    inLayout: true,
    copiesInView: 0,
    isReal: false,
  });

  // Register every symbol in one unified rule: stored symbols first, then any built-in grid symbols.
  const registerSymbolItems = (
    indented: boolean,
    ancestors: readonly string[],
  ) => {
    const seen = new Set<string>();
    for (const sym of scene.symbols ?? []) {
      if (seen.has(sym.id)) continue;
      seen.add(sym.id);
      const copies = cellsBySymbol.get(sym.id)?.length ?? 0;
      registerSpec({
        target: { kind: "symbol", id: sym.id },
        rawName: sym.name,
        ancestors,
        kindLabel: "Symbol",
        elementKind: "symbol",
        thumbnailId: shownPictures.get(`symbol:${sym.id}`) ?? sym.variantId,
        indented,
        inLayout: reelsVisible && copies > 0,
        copiesInView: copies,
        isReal: true,
      });
    }
    for (const symId of scene.grid.symbols) {
      if (seen.has(symId)) continue;
      seen.add(symId);
      const copies = cellsBySymbol.get(symId)?.length ?? 0;
      registerSpec({
        target: { kind: "symbol", id: symId },
        rawName: capitalizeLeading(symId),
        ancestors,
        kindLabel: "Symbol",
        elementKind: "symbol",
        thumbnailId: undefined,
        thumbnailProvisional: symId,
        indented,
        inLayout: reelsVisible && copies > 0,
        copiesInView: copies,
        isReal: true,
      });
    }
  };

  // Helper: check if a subtree contains the reels element.
  const containsReels = (id: string): boolean => {
    const el = elementsById.get(id);
    if (!el) return false;
    if (el.kind === "reels") return true;
    if ("children" in el) return el.children.some(containsReels);
    return false;
  };

  const landscapePictures = scenePictures(drawableScene, "landscape");

  // Walk Scenaria hierarchy front-to-back.
  let emittedElementsHeader = false;
  const ensureElementsHeader = () => {
    if (!emittedElementsHeader) {
      emittedElementsHeader = true;
      rawEntries.push({
        kind: "header",
        id: "hdr-elements",
        label: "Elements",
      });
    }
  };

  const addElementItem = (
    el: Element,
    indented: boolean,
    ancestors: readonly string[],
  ) => {
    if (!SELECTABLE_ELEMENT_KINDS.has(el.kind)) return;
    const key = `element:${el.id}`;
    const thumb =
      shownPictures.get(key) ??
      landscapePictures.get(key) ??
      ("variantId" in el ? el.variantId : undefined);
    const inLayout = primarySpriteByElement.has(el.id);
    registerSpec({
      target: { kind: "element", id: el.id },
      rawName: el.name,
      ancestors,
      kindLabel: elementKindLabel(el.kind),
      elementKind: el.kind,
      thumbnailId: thumb,
      indented,
      inLayout,
      copiesInView: 0,
      isReal: true,
    });
  };

  const walkElement = (
    id: string,
    insideReelsGroup: boolean,
    ancestors: readonly string[],
  ) => {
    const el = elementsById.get(id);
    if (!el) return;
    if (el.kind === "reels") {
      if (!insideReelsGroup) {
        rawEntries.push({ kind: "header", id: "hdr-reels", label: "Reels" });
      }
      registerSymbolItems(true, ["Reels", ...ancestors]);
      return;
    }
    if (el.kind === "group") {
      const nextAncestors = [el.name, ...ancestors];
      if (containsReels(el.id)) {
        rawEntries.push({
          kind: "header",
          id: `hdr-${el.id}`,
          label: "Reels",
        });
        for (const childId of el.children) {
          walkElement(childId, true, nextAncestors);
        }
      } else {
        for (const childId of el.children) {
          walkElement(childId, insideReelsGroup, nextAncestors);
        }
      }
      return;
    }
    if (SELECTABLE_ELEMENT_KINDS.has(el.kind)) {
      if (!insideReelsGroup && el.kind !== "background") {
        ensureElementsHeader();
      }
      addElementItem(el, insideReelsGroup, ancestors);
    }
  };

  for (const rootId of scene.hierarchy.roots) {
    walkElement(rootId, false, []);
  }

  // Resolve display names once for the entire studio (list, stage, panel, screen reader).
  const displayNames = resolveDisplayNames(
    rawSpecs.map((spec) => ({
      key: spec.key,
      rawName: spec.rawName,
      ancestors: spec.ancestors,
    })),
  );

  const railEntries: RailEntry[] = [];
  const items: SceneItem[] = [];
  const realItems: SceneItem[] = [];
  const itemsMap = new Map<string, SceneItem>();

  for (const entry of rawEntries) {
    if (entry.kind === "header") {
      railEntries.push(entry);
      continue;
    }
    const { spec } = entry;
    const item = makeItem(spec, displayNames.get(spec.key) ?? spec.rawName);
    items.push(item);
    if (spec.isReal) realItems.push(item);
    itemsMap.set(item.key, item);
    railEntries.push({ kind: "item", item });
  }

  // Compute counts, broken clip summaries (including clips targeting missing elements), and unattached problems.
  const movingCount = realItems.filter((item) => elementMoves(item)).length;
  const stillCount = realItems.length - movingCount;
  const brokenClips: BrokenClipSummary[] = [];
  const accountedProblems = new Set<DocumentProblem>();
  for (const item of items) {
    for (const status of item.brokenClips) {
      brokenClips.push({ item, targetLabel: item.name, status });
      for (const prob of status.problems) accountedProblems.add(prob);
    }
  }
  for (const [key, statuses] of clipsByTarget) {
    if (itemsMap.has(key)) continue;
    const targetLabel = key.includes(":")
      ? key.slice(key.indexOf(":") + 1)
      : key;
    for (const status of statuses) {
      if (status.playable) continue;
      brokenClips.push({ item: undefined, targetLabel, status });
      for (const prob of status.problems) accountedProblems.add(prob);
    }
  }
  if (motionUnusable) {
    accountedProblems.add(motionUnusable);
    if (motionUnusable.code === "unreadable-motion") {
      // Suppress the redundant missing-document emitted solely because the unreadable file could not parse.
      for (const prob of problems) {
        if (prob.code === "missing-document") accountedProblems.add(prob);
      }
    }
  }
  const unattachedProblems = problems.filter((p) => !accountedProblems.has(p));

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
      // Check whether a wider "can't play" tag on a phone would encroach on the reels.
      let compactWarnOnPhone = false;
      if (item.hasBrokenClip && reelsBox && item.elementKind === "prop") {
        const nearReelsHorizontally =
          clamped.x >= reelsBox.x + reelsBox.width - sceneSize.width * 0.12 ||
          clamped.x + clamped.width <= reelsBox.x + sceneSize.width * 0.12;
        const overlapsReelsVertically =
          clamped.y < reelsBox.y + reelsBox.height &&
          clamped.y + clamped.height > reelsBox.y;
        compactWarnOnPhone =
          (!boxesOverlap(clamped, reelsBox) &&
            nearReelsHorizontally &&
            overlapsReelsVertically) ||
          clamped.width < sceneSize.width * 0.32;
      }

      return {
        rank: layerRank(item.elementKind),
        hit: {
          key: item.key,
          item,
          ...toPctBox(clamped),
          isSymbolCell: false,
          isPrimaryCopy: true,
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
        compactWarnOnPhone: false,
      });
    });
  }

  // Props and foreground sit on top of symbol cells.
  for (const entry of elementHits) {
    if (entry.rank >= 4) hitBoxes.push(entry.hit);
  }

  // Map picture IDs to human-readable labels for runtime read-error reporting.
  const pictureLabels = new Map<string, string>();
  const setLabel = (pictureId: string | undefined, label: string) => {
    if (pictureId && !pictureLabels.has(pictureId)) {
      pictureLabels.set(pictureId, label);
    }
  };
  if (scene.grid.maskId) {
    setLabel(scene.grid.maskId, "Reel mask");
  }
  const variantsById = new Map(scene.variants.map((v) => [v.id, v]));
  const registerVariantLabel = (
    variantId: string | undefined,
    label: string,
  ) => {
    if (!variantId) return;
    setLabel(variantId, label);
    const v = variantsById.get(variantId);
    if (v?.effects) {
      setLabel(v.effects.shadow, label);
      setLabel(v.effects.glow, label);
    }
  };
  for (const item of realItems) {
    registerVariantLabel(item.thumbnailId, item.name);
    if (item.target.kind === "element") {
      const el = elementsById.get(item.target.id);
      if (el && "variantId" in el) {
        registerVariantLabel(el.variantId, item.name);
      }
      const portPic = scene.layouts.portrait?.pictures?.[item.target.id];
      registerVariantLabel(portPic, item.name);
    } else if (item.target.kind === "symbol") {
      const symId = item.target.id;
      const sym = scene.symbols?.find((s) => s.id === symId);
      if (sym) {
        registerVariantLabel(sym.variantId, item.name);
        registerVariantLabel(sym.shadow?.variantId, item.name);
      }
    }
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
    unattachedProblems,
    playableClipIds,
    playableIdleClipIds,
    drawnElementIds,
    hasAnyPlayableIdle: playableIdleClipIds.size > 0,
    pictureLabels,
    hitBoxes,
    itemByKey: (key) => itemsMap.get(key),
  };
}

function collectPrimaryElementBoxes(
  scene: BuiltScene,
  layout: LayoutName,
): {
  readonly orderFrontToBack: readonly string[];
  readonly boxes: ReadonlyMap<string, Box>;
  readonly size: { readonly width: number; readonly height: number };
} {
  const drawableScene = sceneForDrawing(scene);
  const resolvedLayout: LayoutName =
    layout === "portrait" && scene.layouts.portrait ? "portrait" : "landscape";
  const size =
    resolvedLayout === "portrait" && scene.layouts.portrait
      ? scene.layouts.portrait.size
      : scene.layouts.landscape.size;
  const drawn = drawScene(drawableScene, 0, {
    layout: resolvedLayout,
    lighting: false,
  });
  const propOwnerByChild = new Map<string, string>();
  for (const el of scene.hierarchy.elements) {
    if (el.kind === "prop") {
      for (const childId of el.children) propOwnerByChild.set(childId, el.id);
    }
  }
  const boxes = new Map<string, Box>();
  const backToFront: string[] = [];
  for (const sprite of drawn.sprites) {
    if (
      sprite.kind === "reels" ||
      sprite.kind === "symbolShadow" ||
      sprite.kind === "lightEffect" ||
      sprite.kind === "shadow" ||
      sprite.kind === "glow"
    ) {
      continue;
    }
    const ownerId =
      sprite.kind === "artwork"
        ? (propOwnerByChild.get(sprite.elementId) ?? sprite.elementId)
        : sprite.elementId;
    const box = spriteBox(sprite);
    const prev = boxes.get(ownerId);
    if (prev) {
      const minX = Math.min(prev.x, box.x);
      const minY = Math.min(prev.y, box.y);
      const maxX = Math.max(prev.x + prev.width, box.x + box.width);
      const maxY = Math.max(prev.y + prev.height, box.y + box.height);
      boxes.set(ownerId, {
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
      });
    } else {
      boxes.set(ownerId, box);
    }
    backToFront.push(ownerId);
  }
  const seen = new Set<string>();
  const orderFrontToBack: string[] = [];
  for (let i = backToFront.length - 1; i >= 0; i -= 1) {
    const id = backToFront[i];
    if (id && !seen.has(id)) {
      seen.add(id);
      orderFrontToBack.push(id);
    }
  }
  return { orderFrontToBack, boxes, size };
}

function boxInsideScene(
  box: Box | undefined,
  size: { readonly width: number; readonly height: number },
): boolean {
  if (!box || box.width <= 0 || box.height <= 0) return false;
  const tol = 1;
  return (
    box.x >= -tol &&
    box.y >= -tol &&
    box.x + box.width <= size.width + tol &&
    box.y + box.height <= size.height + tol
  );
}

/**
 * Picks the initial place for a new glow or sheen when no element is selected:
 * 1. The front-most prop (`kind === "prop"`) shown whole in both layouts.
 * 2. Else the front-most non-background element with a picture lying inside the scene.
 * 3. Else any element with a picture lying inside the scene.
 * 4. Else the first place of the reels (`column: 0, row: 0`).
 */
export function chooseInitialPicturePlace(
  scene: BuiltScene,
  layout: LayoutName,
): Place {
  const elementsById = new Map(scene.hierarchy.elements.map((e) => [e.id, e]));
  const active = collectPrimaryElementBoxes(scene, layout);
  const landscape =
    layout === "landscape"
      ? active
      : collectPrimaryElementBoxes(scene, "landscape");
  const portrait = scene.layouts.portrait
    ? layout === "portrait"
      ? active
      : collectPrimaryElementBoxes(scene, "portrait")
    : undefined;

  for (const id of active.orderFrontToBack) {
    const el = elementsById.get(id);
    if (el?.kind !== "prop") continue;
    if (!boxInsideScene(landscape.boxes.get(id), landscape.size)) continue;
    if (portrait && !boxInsideScene(portrait.boxes.get(id), portrait.size)) {
      continue;
    }
    return { kind: "element", id };
  }

  for (const id of active.orderFrontToBack) {
    const el = elementsById.get(id);
    if (!el || !SELECTABLE_ELEMENT_KINDS.has(el.kind)) continue;
    if (el.kind === "background") continue;
    if (boxInsideScene(active.boxes.get(id), active.size)) {
      return { kind: "element", id };
    }
  }

  for (const id of active.orderFrontToBack) {
    const el = elementsById.get(id);
    if (!el || !SELECTABLE_ELEMENT_KINDS.has(el.kind)) continue;
    if (boxInsideScene(active.boxes.get(id), active.size)) {
      return { kind: "element", id };
    }
  }

  return { kind: "reel", column: 0, row: 0 };
}
