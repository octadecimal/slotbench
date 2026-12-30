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
const THICK_SAMPLES = 96;
const THIN_SAMPLES = 128;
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
  const scalePx = REFERENCE_PICTURE_HEIGHT_PX / Math.max(1, pictureHeightPx);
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
  const boneOrderIndex = new Map(rig?.bones.map((b, idx) => [b.id, idx]) ?? []);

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

function sampleChannelPoseAt(
  probe: { readonly doc: MotionDocument; readonly clip: Movement },
  channel: TraceChannel,
  timeMs: number,
): Pose {
  const moment = momentAt(probe.doc, probe.clip, timeMs, { blend: 0 });
  if (!moment) return [0, 0, 0, 1, 1];
  if (channel.kind === "whole") {
    const { a, b, c, d, tx, ty } = moment.whole;
    return [tx, ty, Math.atan2(b, a), Math.hypot(a, b), Math.hypot(c, d)];
  }
  const pts = moment.parts[0]?.points;
  const p0 = pts?.[0];
  const p1 = pts?.[1];
  const p2 = pts?.[2];
  if (!p0 || !p1 || !p2) return [0, 0, 0, 1, 1];
  return [
    p0[0],
    p0[1],
    Math.atan2(p1[1] - p0[1], p1[0] - p0[0]),
    Math.hypot(p1[0] - p0[0], p1[1] - p0[1]),
    Math.hypot(p2[0] - p0[0], p2[1] - p0[1]),
  ];
}

function sampleChannelSeries(
  probe: { readonly doc: MotionDocument; readonly clip: Movement },
  channel: TraceChannel,
  times: readonly number[],
  pictureHeightPx: number,
): number[] {
  const values: number[] = [];
  let prevAngle: number | undefined;
  let angleOffset = 0;
  for (const t of times) {
    const [tx, ty, rawAngle, sx, sy] = sampleChannelPoseAt(probe, channel, t);
    if (prevAngle !== undefined) {
      let delta = rawAngle - prevAngle;
      while (delta > Math.PI) {
        angleOffset -= 2 * Math.PI;
        delta -= 2 * Math.PI;
      }
      while (delta < -Math.PI) {
        angleOffset += 2 * Math.PI;
        delta += 2 * Math.PI;
      }
    }
    prevAngle = rawAngle;
    values.push(
      poseTraceValue([tx, ty, rawAngle + angleOffset, sx, sy], pictureHeightPx),
    );
  }
  return values;
}

function easingValue(feel: Movement["easing"], raw: number): number {
  switch (feel) {
    case "even":
      return raw;
    case "soft":
      return raw * raw * (3 - 2 * raw);
    case "snappy":
      return 1 - (1 - raw) ** 2.4;
    case "bouncy":
      return Math.min(
        1,
        Math.max(0, raw + Math.sin(raw * Math.PI * 4) * 0.07 * (1 - raw)),
      );
  }
}

/**
 * Returns every normalized timeline fraction `raw in [0, 1]` where
 * `easing[feel](raw) === targetAt` so short keys are hit under every feel.
 */
function rawFractionsForEasedAt(
  feel: Movement["easing"],
  targetAt: number,
): number[] {
  if (targetAt <= 0) return [0];
  if (targetAt >= 1) return [1];
  if (feel === "even") return [targetAt];
  if (feel === "snappy") return [1 - (1 - targetAt) ** (1 / 2.4)];
  if (feel === "soft") {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 32; i += 1) {
      const mid = (lo + hi) * 0.5;
      if (easingValue("soft", mid) < targetAt) lo = mid;
      else hi = mid;
    }
    return [(lo + hi) * 0.5];
  }
  const roots: number[] = [];
  const steps = 64;
  for (let i = 0; i < steps; i += 1) {
    const a = i / steps;
    const b = (i + 1) / steps;
    const fa = easingValue("bouncy", a) - targetAt;
    const fb = easingValue("bouncy", b) - targetAt;
    if (fa === 0) {
      roots.push(a);
      continue;
    }
    if ((fa < 0 && fb >= 0) || (fa > 0 && fb <= 0)) {
      let lo = a;
      let hi = b;
      let flo = fa;
      for (let j = 0; j < 28; j += 1) {
        const mid = (lo + hi) * 0.5;
        const fmid = easingValue("bouncy", mid) - targetAt;
        if ((flo <= 0 && fmid <= 0) || (flo >= 0 && fmid >= 0)) {
          lo = mid;
          flo = fmid;
        } else {
          hi = mid;
        }
      }
      roots.push((lo + hi) * 0.5);
    }
  }
  return roots;
}

function channelKeyTimesMs(clip: Movement, channel: TraceChannel): number[] {
  const keys =
    channel.kind === "whole"
      ? (clip.whole ?? [])
      : (clip.bones.find((b) => b.boneId === channel.boneId)?.keys ?? []);
  const times: number[] = [];
  for (const k of keys) {
    for (const raw of rawFractionsForEasedAt(clip.easing, k.at)) {
      times.push(raw * clip.length);
    }
  }
  return times;
}

function collectSampleTimes(
  sampleCount: number,
  fullTimeMs: number,
  totalMs: number,
  extraTimes: readonly number[],
): number[] {
  const raw: number[] = [];
  for (let i = 0; i <= sampleCount; i += 1) {
    const t = (i / sampleCount) * totalMs;
    if (t > fullTimeMs) break;
    raw.push(t);
  }
  if (raw[raw.length - 1] !== fullTimeMs) {
    raw.push(fullTimeMs);
  }
  for (const et of extraTimes) {
    if (et >= 0 && et <= fullTimeMs) {
      raw.push(et);
    }
  }
  raw.sort((a, b) => a - b);
  const deduped: number[] = [];
  for (const t of raw) {
    const prev = deduped[deduped.length - 1];
    if (prev === undefined || Math.abs(t - prev) >= 1e-4) {
      deduped.push(t);
    }
  }
  return deduped;
}

function pictureSwapTimesMs(clip: Movement): number[] {
  if (clip.strength <= 0 || !clip.pictures || clip.pictures.length === 0) {
    return [];
  }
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

let traceBuildCount = 0;

export function getMotionTraceBuildCount(): number {
  return traceBuildCount;
}

interface PeakCacheEntry {
  readonly clipId: string;
  readonly easing: Movement["easing"];
  readonly whole: Movement["whole"];
  readonly bones: Movement["bones"];
  readonly rig: Rig | undefined;
  readonly channelKey: string;
  readonly peak: number;
}

const peakCache = new Map<string, PeakCacheEntry>();

function cachedChannelPeak(
  clip: Movement,
  channel: TraceChannel,
  rig: Rig | undefined,
  sampleCount: number,
  pictureHeightPx: number,
): number {
  const channelKey =
    channel.kind === "whole" ? "whole" : `bone:${channel.boneId}`;
  const cacheKey = `${clip.id}:${channelKey}:${sampleCount.toString()}`;
  const hit = peakCache.get(cacheKey);
  if (
    hit &&
    hit.easing === clip.easing &&
    hit.whole === clip.whole &&
    hit.bones === clip.bones &&
    hit.rig === rig
  ) {
    return hit.peak;
  }
  const normalizedLength = 1000;
  const maxStrengthClip: Movement = {
    ...clip,
    length: normalizedLength,
    hold: 0,
    strength: 1.8,
    loop: undefined,
  };
  const maxProbe = makeProbeDocument(maxStrengthClip, channel, rig);
  const maxKeyTimes = channelKeyTimesMs(maxStrengthClip, channel);
  const maxTimes = collectSampleTimes(
    sampleCount,
    normalizedLength,
    normalizedLength,
    maxKeyTimes,
  );
  const maxValues = sampleChannelSeries(
    maxProbe,
    channel,
    maxTimes,
    pictureHeightPx,
  );
  let peak = 0;
  for (const v of maxValues) {
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  peakCache.set(cacheKey, {
    clipId: clip.id,
    easing: clip.easing,
    whole: clip.whole,
    bones: clip.bones,
    rig,
    channelKey,
    peak,
  });
  return peak;
}

export function buildMotionTrace(
  clip: Movement,
  rig: Rig | undefined,
  displayDurationMs: number,
): MotionTraceResult {
  traceBuildCount += 1;
  const fullTimeMs = clip.length + clip.hold;
  const totalMs = Math.max(1, displayDurationMs, fullTimeMs);
  const pictureHeightPx =
    rig?.variant.crop.output.height ?? REFERENCE_PICTURE_HEIGHT_PX;

  const { thick, thin } = pickTraceChannels(clip, rig, pictureHeightPx);
  const swapTimes = pictureSwapTimesMs(clip);
  const hasSwaps = swapTimes.length > 0;

  // Evaluate without loop wrapping so the trace draws the clip's own timeline [0, length + hold].
  const unlooped: Movement = { ...clip, loop: undefined };

  let thickPoints = "";
  if (thick) {
    const clipProbe = makeProbeDocument(unlooped, thick, rig);
    const keyTimes = channelKeyTimesMs(unlooped, thick);
    const peak = cachedChannelPeak(
      clip,
      thick,
      rig,
      THICK_SAMPLES,
      pictureHeightPx,
    );
    const scale = peak > 1e-6 ? THICK_HALF_SPAN / peak : 0;

    const times = collectSampleTimes(THICK_SAMPLES, fullTimeMs, totalMs, [
      ...swapTimes,
      ...keyTimes,
    ]);
    const values = sampleChannelSeries(
      clipProbe,
      thick,
      times,
      pictureHeightPx,
    );
    const swapSet = new Set(swapTimes);
    const pts: string[] = [];
    let stepOffset = 0;
    for (let i = 0; i < times.length; i += 1) {
      const t = times[i];
      const val = values[i];
      if (t === undefined || val === undefined) continue;
      const x = (t / totalMs) * TRACE_WIDTH;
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
  } else if (!thin) {
    const endX = (fullTimeMs / totalMs) * TRACE_WIDTH;
    thickPoints = `0.0,${THICK_CENTER_Y.toFixed(1)} ${endX.toFixed(1)},${THICK_CENTER_Y.toFixed(1)}`;
  }

  let thinPoints = "";
  if (thin) {
    const clipProbe = makeProbeDocument(unlooped, thin, rig);
    const keyTimes = channelKeyTimesMs(unlooped, thin);
    const peak = cachedChannelPeak(
      clip,
      thin,
      rig,
      THIN_SAMPLES,
      pictureHeightPx,
    );
    const scale = peak > 1e-6 ? THIN_HALF_SPAN / peak : 0;
    const times = collectSampleTimes(
      THIN_SAMPLES,
      fullTimeMs,
      totalMs,
      keyTimes,
    );
    const values = sampleChannelSeries(clipProbe, thin, times, pictureHeightPx);
    const pts: string[] = [];
    for (let i = 0; i < times.length; i += 1) {
      const t = times[i];
      const val = values[i];
      if (t === undefined || val === undefined) continue;
      const x = (t / totalMs) * TRACE_WIDTH;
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
