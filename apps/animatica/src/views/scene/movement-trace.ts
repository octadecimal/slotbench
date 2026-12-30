import {
  momentAt,
  type MotionDocument,
  type Movement,
  type Pose,
  type Rig,
} from "@slotbench/motion";

export interface MotionTraceResult {
  readonly thickPoints: string;
  readonly thinPoints: string;
  readonly legend: string;
}

const TRACE_WIDTH = 1000;
const TRACE_HEIGHT = 78;
const THICK_CENTER_Y = 34;
const THICK_HALF_SPAN = 24;
const THIN_CENTER_Y = 54;
const THIN_HALF_SPAN = 18;
const REFERENCE_PICTURE_HEIGHT_PX = 156;
const THICK_SAMPLES = 160;
const THIN_SAMPLES = 320;
const SWAP_STEP_SVG = 5;

function isRestPose(pose: Pose): boolean {
  return (
    pose[0] === 0 &&
    pose[1] === 0 &&
    pose[2] === 0 &&
    pose[3] === 1 &&
    pose[4] === 1
  );
}

/**
 * Converts a pose into a single trace number using the mockup's `traceY` weights,
 * with radians turned into degrees and pixels scaled to a 156px reference height.
 */
export function poseTraceValue(pose: Pose, pictureHeightPx: number): number {
  const scalePx =
    REFERENCE_PICTURE_HEIGHT_PX / Math.max(1, pictureHeightPx);
  const dx = pose[0] * scalePx;
  const dy = pose[1] * scalePx;
  const deg = (pose[2] * 180) / Math.PI;
  const sy = pose[4];
  return -dy * 1.1 + deg * 0.7 + (sy - 1) * 90 + dx * 1.5;
}

function boneDepth(
  boneId: string,
  byId: ReadonlyMap<string, Rig["bones"][number]>,
): number {
  let depth = 0;
  let cur = byId.get(boneId);
  const seen = new Set<string>();
  while (cur?.parentId && !seen.has(cur.id)) {
    seen.add(cur.id);
    depth += 1;
    cur = byId.get(cur.parentId);
  }
  return depth;
}

type TraceChannel =
  | { readonly kind: "whole"; readonly label: string }
  | { readonly kind: "bone"; readonly boneId: string; readonly label: string };

function pickTraceChannels(
  clip: Movement,
  rig: Rig | undefined,
  pictureHeightPx: number,
): {
  readonly thick: TraceChannel | null;
  readonly thin: TraceChannel | null;
} {
  const wholeMoves =
    clip.whole !== undefined && clip.whole.some((k) => !isRestPose(k.pose));

  const bonesById = new Map(rig?.bones.map((b) => [b.id, b]) ?? []);
  const boneOrderIndex = new Map(
    rig?.bones.map((b, idx) => [b.id, idx]) ?? [],
  );

  const movingBones = clip.bones
    .filter((b) => b.keys.some((k) => !isRestPose(k.pose)))
    .map((b, idx) => {
      const bone = bonesById.get(b.boneId);
      const depth = rig ? boneDepth(b.boneId, bonesById) : idx;
      const order = boneOrderIndex.get(b.boneId) ?? idx;
      const amplitude = b.keys.reduce(
        (max, k) =>
          Math.max(max, Math.abs(poseTraceValue(k.pose, pictureHeightPx))),
        0,
      );
      return {
        boneId: b.boneId,
        label: (bone?.name ?? b.boneId).toLowerCase(),
        depth,
        order,
        amplitude,
      };
    });

  let thick: TraceChannel | null = null;
  if (wholeMoves) {
    thick = { kind: "whole", label: "the whole picture" };
  } else if (movingBones.length > 0) {
    const nearest = [...movingBones].sort(
      (a, b) => a.depth - b.depth || a.order - b.order,
    )[0];
    if (nearest) {
      thick = { kind: "bone", boneId: nearest.boneId, label: nearest.label };
    }
  }

  const remainingBones =
    thick?.kind === "bone"
      ? movingBones.filter((b) => b.boneId !== thick.boneId)
      : movingBones;

  let thin: TraceChannel | null = null;
  if (remainingBones.length > 0) {
    const strongest = [...remainingBones].sort(
      (a, b) => b.amplitude - a.amplitude || a.order - b.order,
    )[0];
    if (strongest && strongest.amplitude > 0) {
      thin = {
        kind: "bone",
        boneId: strongest.boneId,
        label: strongest.label,
      };
    }
  }

  return { thick, thin };
}

function makeProbeDocument(
  movement: Movement,
  channel: TraceChannel,
  rig: Rig | undefined,
): { readonly doc: MotionDocument; readonly clip: Movement } {
  const probeId = channel.kind === "bone" ? channel.boneId : "root";
  const baseRig: Rig = {
    target: movement.target,
    variant: {
      id: rig?.variant.id ?? "probe-variant",
      assetId: rig?.variant.assetId ?? "probe-asset",
      sourceId: rig?.variant.sourceId ?? "probe-source",
      crop: {
        source: { width: 1, height: 1 },
        region: { x: 0, y: 0, width: 1, height: 1 },
        output: { width: 1, height: 1 },
      },
      pivot: { x: 0, y: 0 },
    },
    bones: [{ id: probeId, name: probeId, joint: { x: 0, y: 0 } }],
    parts: [
      {
        id: "probe",
        pictureId: rig?.variant.id ?? "probe-variant",
        region: { x: 0, y: 0, width: 1, height: 1 },
        mesh: {
          vertices: [
            [0, 0, [[probeId, 1]]],
            [1, 0, [[probeId, 1]]],
            [0, 1, [[probeId, 1]]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  };

  const probeClip: Movement =
    channel.kind === "whole"
      ? { ...movement, bones: [] }
      : {
          ...movement,
          whole: [{ at: 0, pose: [0, 0, 0, 1, 1] }],
          bones: movement.bones.filter((b) => b.boneId === channel.boneId),
        };

  return {
    doc: {
      schemaVersion: 1,
      rigs: [baseRig],
      clips: [probeClip],
    },
    clip: probeClip,
  };
}

function sampleChannelAt(
  probe: { readonly doc: MotionDocument; readonly clip: Movement },
  channel: TraceChannel,
  timeMs: number,
  pictureHeightPx: number,
): number {
  const moment = momentAt(probe.doc, probe.clip, timeMs, { blend: 0 });
  if (!moment) return 0;
  if (channel.kind === "whole") {
    const { a, b, c, d, tx, ty } = moment.whole;
    const pose: Pose = [
      tx,
      ty,
      Math.atan2(b, a),
      Math.hypot(a, b),
      Math.hypot(c, d),
    ];
    return poseTraceValue(pose, pictureHeightPx);
  }
  const pts = moment.parts[0]?.points;
  const p0 = pts?.[0];
  const p1 = pts?.[1];
  const p2 = pts?.[2];
  if (!p0 || !p1 || !p2) return 0;
  const pose: Pose = [
    p0[0],
    p0[1],
    Math.atan2(p1[1] - p0[1], p1[0] - p0[0]),
    Math.hypot(p1[0] - p0[0], p1[1] - p0[1]),
    Math.hypot(p2[0] - p0[0], p2[1] - p0[1]),
  ];
  return poseTraceValue(pose, pictureHeightPx);
}

function pictureSwapTimesMs(clip: Movement): number[] {
  if (!clip.pictures || clip.pictures.length === 0) return [];
  const times = new Set<number>();
  for (const part of clip.pictures) {
    for (let i = 0; i < part.keys.length; i += 1) {
      const key = part.keys[i];
      if (!key) continue;
      if (i > 0 || key.at > 0) {
        times.add(key.at * clip.length);
      }
    }
  }
  return [...times].sort((a, b) => a - b);
}

function clampY(y: number): number {
  return Math.max(2, Math.min(TRACE_HEIGHT - 2, y));
}

export function buildMotionTrace(
  clip: Movement,
  rig: Rig | undefined,
  displayDurationMs: number,
): MotionTraceResult {
  const fullTimeMs = clip.length + clip.hold;
  const totalMs = Math.max(1, displayDurationMs, fullTimeMs);
  const pictureHeightPx =
    rig?.variant.crop.output.height ?? REFERENCE_PICTURE_HEIGHT_PX;

  const { thick, thin } = pickTraceChannels(clip, rig, pictureHeightPx);
  const swapTimes = pictureSwapTimesMs(clip);
  const hasSwaps = swapTimes.length > 0;

  // Evaluate without loop wrapping so the trace draws the clip's own timeline [0, length + hold].
  const unlooped: Movement = { ...clip, loop: undefined };
  const maxStrengthClip: Movement = { ...unlooped, strength: 1.8 };

  let thickPoints = "";
  if (thick) {
    const maxProbe = makeProbeDocument(maxStrengthClip, thick, rig);
    const clipProbe = makeProbeDocument(unlooped, thick, rig);

    let peak = 0;
    for (let i = 0; i <= THICK_SAMPLES; i += 1) {
      const t = (i / THICK_SAMPLES) * fullTimeMs;
      const v = Math.abs(
        sampleChannelAt(maxProbe, thick, t, pictureHeightPx),
      );
      if (v > peak) peak = v;
    }
    const scale = peak > 1e-6 ? THICK_HALF_SPAN / peak : 0;

    // Collect sample times plus exact swap instants so steps are crisp.
    const times: number[] = [];
    for (let i = 0; i <= THICK_SAMPLES; i += 1) {
      const t = (i / THICK_SAMPLES) * totalMs;
      if (t > fullTimeMs) break;
      times.push(t);
    }
    if (times[times.length - 1] !== fullTimeMs) {
      times.push(fullTimeMs);
    }
    for (const st of swapTimes) {
      if (st >= 0 && st <= fullTimeMs) {
        times.push(st);
      }
    }
    times.sort((a, b) => a - b);

    const swapSet = new Set(swapTimes);
    const pts: string[] = [];
    let stepOffset = 0;
    for (let i = 0; i < times.length; i += 1) {
      const t = times[i];
      if (t === undefined) continue;
      const prevT = i > 0 ? times[i - 1] : undefined;
      if (prevT !== undefined && Math.abs(t - prevT) < 1e-4) continue;
      const x = (t / totalMs) * TRACE_WIDTH;
      const val = sampleChannelAt(clipProbe, thick, t, pictureHeightPx);
      const baseY = THICK_CENTER_Y - val * scale;
      if (swapSet.has(t)) {
        pts.push(`${x.toFixed(1)},${clampY(baseY + stepOffset).toFixed(1)}`);
        stepOffset = stepOffset === 0 ? -SWAP_STEP_SVG : 0;
        pts.push(`${x.toFixed(1)},${clampY(baseY + stepOffset).toFixed(1)}`);
      } else {
        pts.push(`${x.toFixed(1)},${clampY(baseY + stepOffset).toFixed(1)}`);
      }
    }
    thickPoints = pts.join(" ");
  } else if (hasSwaps) {
    const pts: string[] = [];
    let stepOffset = 0;
    pts.push(`0.0,${THICK_CENTER_Y.toFixed(1)}`);
    for (const st of swapTimes) {
      if (st < 0 || st > fullTimeMs) continue;
      const x = (st / totalMs) * TRACE_WIDTH;
      pts.push(
        `${x.toFixed(1)},${clampY(THICK_CENTER_Y + stepOffset).toFixed(1)}`,
      );
      stepOffset = stepOffset === 0 ? -SWAP_STEP_SVG : 0;
      pts.push(
        `${x.toFixed(1)},${clampY(THICK_CENTER_Y + stepOffset).toFixed(1)}`,
      );
    }
    const endX = (fullTimeMs / totalMs) * TRACE_WIDTH;
    pts.push(
      `${endX.toFixed(1)},${clampY(THICK_CENTER_Y + stepOffset).toFixed(1)}`,
    );
    thickPoints = pts.join(" ");
  }

  let thinPoints = "";
  if (thin) {
    const maxProbe = makeProbeDocument(maxStrengthClip, thin, rig);
    const clipProbe = makeProbeDocument(unlooped, thin, rig);

    let peak = 0;
    for (let i = 0; i <= THIN_SAMPLES; i += 1) {
      const t = (i / THIN_SAMPLES) * fullTimeMs;
      const v = Math.abs(
        sampleChannelAt(maxProbe, thin, t, pictureHeightPx),
      );
      if (v > peak) peak = v;
    }
    const scale = peak > 1e-6 ? THIN_HALF_SPAN / peak : 0;
    const pts: string[] = [];
    for (let i = 0; i <= THIN_SAMPLES; i += 1) {
      const t = (i / THIN_SAMPLES) * totalMs;
      if (t > fullTimeMs) break;
      const x = (t / totalMs) * TRACE_WIDTH;
      const val = sampleChannelAt(clipProbe, thin, t, pictureHeightPx);
      const y = clampY(THIN_CENTER_Y - val * scale);
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    thinPoints = pts.join(" ");
  }

  let legend = "";
  if (!thick && !thin && hasSwaps) {
    legend = "Steps: the picture changes.";
  } else if (thick && thin) {
    legend = `Thick: ${thick.label}. Thin: ${thin.label}.`;
  } else if (thick) {
    legend = `Thick: ${thick.label}.`;
  }

  return { thickPoints, thinPoints, legend };
}
