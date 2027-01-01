import { getPreferences } from "./store";
import type { SoundCategory } from "./types";

const MIN_GAIN = 0.0001;
const MAX_GAIN = 0.18;
const DEFAULT_BUCKET_GAIN = 0.085;
const DEFAULT_BUCKET_DURATION = 0.55;

export const PENTATONIC_BREAKTHROUGH_HZ = [
  523.25, 587.33, 659.25, 783.99, 880.0, 987.77, 1046.5,
] as const;

export interface SoundToneOptions {
  readonly gain?: number | undefined;
  readonly duration?: number | undefined;
  readonly type?: OscillatorType | undefined;
}

export interface SoundCueNote {
  readonly frequency: number;
  readonly endFrequency?: number | undefined;
  readonly offsetSeconds?: number | undefined;
  readonly gain?: number | undefined;
  readonly duration?: number | undefined;
  readonly type?: OscillatorType | undefined;
}

let audioContextSingleton: AudioContext | undefined;

function getOrCreateAudioContext(): AudioContext | undefined {
  if (audioContextSingleton) return audioContextSingleton;
  try {
    if (
      typeof window === "undefined" ||
      typeof window.AudioContext !== "function"
    ) {
      return undefined;
    }
    audioContextSingleton = new window.AudioContext();
    return audioContextSingleton;
  } catch {
    return undefined;
  }
}

export function scaleGainForVolume(baseGain: number, volume: number): number {
  const safeBase = Number.isFinite(baseGain) ? Math.max(0, baseGain) : 0;
  const clampedVolume = Number.isFinite(volume)
    ? Math.min(1, Math.max(0, volume))
    : 0;
  return Math.min(
    MAX_GAIN,
    Math.max(MIN_GAIN, safeBase * Math.pow(clampedVolume, 1.6)),
  );
}

export function unlockAudio(): void {
  const audio = getOrCreateAudioContext();
  if (!audio || audio.state !== "suspended") return;
  try {
    void audio.resume().catch(() => undefined);
  } catch {
    // Audio is optional; browsers and devices may reject playback.
  }
}

export function isCategoryAudible(category: SoundCategory): boolean {
  const { sound } = getPreferences();
  return sound.enabled && sound.volume > 0 && sound.categories[category];
}

function isMasterAudible(): boolean {
  const { sound } = getPreferences();
  return sound.enabled && sound.volume > 0;
}

function scheduleNotes(
  notes: readonly SoundCueNote[],
  canPlayNow: () => boolean,
  signal?: AbortSignal,
): void {
  if (notes.length === 0 || signal?.aborted || !canPlayNow()) return;
  const audio = getOrCreateAudioContext();
  if (!audio) return;

  const renderNotes = () => {
    if (audio.state !== "running" || signal?.aborted || !canPlayNow()) return;
    const { volume } = getPreferences().sound;
    if (volume <= 0) return;
    const baseTime = audio.currentTime;
    if (!Number.isFinite(baseTime)) return;
    for (const note of notes) {
      if (!Number.isFinite(note.frequency) || note.frequency <= 0) continue;
      const rawOffset = note.offsetSeconds ?? 0;
      const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
      const rawDuration = note.duration ?? DEFAULT_BUCKET_DURATION;
      const duration = Number.isFinite(rawDuration)
        ? Math.max(0.02, rawDuration)
        : DEFAULT_BUCKET_DURATION;
      const attack = Math.min(0.012, Math.max(0.001, duration * 0.25));
      const effectivePeak = scaleGainForVolume(
        note.gain ?? DEFAULT_BUCKET_GAIN,
        volume,
      );
      const start = baseTime + offset;
      try {
        const oscillator = audio.createOscillator();
        const gain = audio.createGain();
        oscillator.type = note.type ?? "sine";
        oscillator.frequency.setValueAtTime(note.frequency, start);
        const { endFrequency } = note;
        if (
          endFrequency !== undefined &&
          Number.isFinite(endFrequency) &&
          endFrequency > 0
        ) {
          oscillator.frequency.exponentialRampToValueAtTime(
            endFrequency,
            start + duration,
          );
        }
        gain.gain.setValueAtTime(MIN_GAIN, start);
        gain.gain.exponentialRampToValueAtTime(effectivePeak, start + attack);
        gain.gain.exponentialRampToValueAtTime(MIN_GAIN, start + duration);
        oscillator.connect(gain);
        gain.connect(audio.destination);
        oscillator.start(start);
        oscillator.stop(start + duration + 0.01);
        if (signal) {
          const stop = () => oscillator.stop();
          signal.addEventListener("abort", stop, { once: true });
          oscillator.onended = () => {
            signal.removeEventListener("abort", stop);
            oscillator.disconnect();
            gain.disconnect();
          };
        }
      } catch {
        // Audio is optional; ignore unavailable or interrupted output devices.
      }
    }
  };

  if (audio.state === "running") {
    renderNotes();
  } else if (audio.state === "suspended") {
    try {
      void audio
        .resume()
        .then(renderNotes)
        .catch(() => undefined);
    } catch {
      // Audio is optional; ignore resume failures.
    }
  }
}

export function playBucketTone(
  category: SoundCategory,
  frequency: number,
  offsetSeconds = 0,
  options?: SoundToneOptions,
): void {
  if (!isCategoryAudible(category)) return;
  scheduleNotes(
    [
      {
        frequency,
        offsetSeconds,
        gain: options?.gain ?? DEFAULT_BUCKET_GAIN,
        duration: options?.duration ?? DEFAULT_BUCKET_DURATION,
        type: options?.type,
      },
    ],
    () => isCategoryAudible(category),
  );
}

export function playCue(
  category: SoundCategory,
  notes: readonly SoundCueNote[],
  signal?: AbortSignal,
): void {
  if (notes.length === 0 || !isCategoryAudible(category)) return;
  scheduleNotes(notes, () => isCategoryAudible(category), signal);
}

function playSequence(
  category: SoundCategory,
  frequencies: readonly number[],
  options: {
    readonly stepSeconds: number;
    readonly gain: number;
    readonly duration: number;
  },
): void {
  playCue(
    category,
    frequencies.map((frequency, index) => ({
      frequency,
      offsetSeconds: index * options.stepSeconds,
      gain: options.gain,
      duration: options.duration,
    })),
  );
}

export function playPlaytestEnabledCue(): void {
  if (!isCategoryAudible("playtest")) return;
  unlockAudio();
  playSequence("playtest", [523.25, 659.25], {
    stepSeconds: 0.06,
    gain: 0.06,
    duration: 0.12,
  });
}

export function playPlaytestWinCue(isBigWin: boolean): void {
  playSequence(
    "playtest",
    isBigWin ? [523.25, 659.25, 783.99] : [440, 554.37],
    {
      stepSeconds: 0.06,
      gain: 0.06,
      duration: 0.14,
    },
  );
}

export function playPlaytestFeatureEntryCue(): void {
  playSequence("playtest", [523.25, 659.25, 783.99, 1046.5], {
    stepSeconds: 0.06,
    gain: 0.06,
    duration: 0.22,
  });
}

export function playPlaytestFeatureStepCue(): void {
  playSequence("playtest", [587.33, 880], {
    stepSeconds: 0.06,
    gain: 0.06,
    duration: 0.14,
  });
}

export function playPlaytestCascadeWinCue(
  chainIndex: number,
  signal?: AbortSignal,
): void {
  const frequency = 440 * 2 ** ((Math.min(chainIndex, 7) * 2) / 12);
  playCue(
    "playtest",
    [
      { frequency, gain: 0.055, duration: 0.12, type: "triangle" },
      {
        frequency: frequency * 1.25,
        offsetSeconds: 0.055,
        gain: 0.055,
        duration: 0.14,
        type: "triangle",
      },
    ],
    signal,
  );
}

export function playPlaytestCascadeClearCue(
  chainIndex: number,
  signal?: AbortSignal,
): void {
  const frequency = 520 + Math.min(chainIndex, 6) * 55;
  playCue(
    "playtest",
    [{ frequency, endFrequency: frequency * 1.45, gain: 0.04, duration: 0.09 }],
    signal,
  );
}

export function playPlaytestLandTicksCue(
  columnCount: number,
  staggerMs: number,
  signal?: AbortSignal,
): void {
  playCue(
    "playtest",
    Array.from({ length: Math.min(columnCount, 6) }, (_, col) => ({
      frequency: 145 + col * 14,
      endFrequency: 82,
      offsetSeconds: 0.14 + (col * staggerMs) / 1000,
      gain: 0.032,
      duration: 0.05,
      type: "triangle",
    })),
    signal,
  );
}

const lockCue: readonly SoundCueNote[] = [
  {
    frequency: 290,
    endFrequency: 190,
    gain: 0.035,
    duration: 0.07,
    type: "triangle",
  },
];

const gridEffectCues: Readonly<
  Partial<Record<string, readonly SoundCueNote[]>>
> = {
  mystery: [
    { frequency: 392, endFrequency: 587, gain: 0.045, duration: 0.1 },
    {
      frequency: 587,
      endFrequency: 784,
      offsetSeconds: 0.08,
      gain: 0.05,
      duration: 0.14,
      type: "triangle",
    },
  ],
  expand: [
    {
      frequency: 220,
      endFrequency: 523,
      gain: 0.055,
      duration: 0.24,
      type: "sawtooth",
    },
  ],
  collect: [
    { frequency: 659, gain: 0.05, duration: 0.1, type: "triangle" },
    {
      frequency: 880,
      offsetSeconds: 0.06,
      gain: 0.05,
      duration: 0.12,
      type: "triangle",
    },
    {
      frequency: 1174,
      offsetSeconds: 0.12,
      gain: 0.055,
      duration: 0.16,
      type: "triangle",
    },
  ],
  lock: lockCue,
  "carry-lock": lockCue,
  hold: lockCue,
  remove: [{ frequency: 350, endFrequency: 115, gain: 0.032, duration: 0.09 }],
  refill: [
    {
      frequency: 250,
      endFrequency: 390,
      gain: 0.03,
      duration: 0.1,
      type: "triangle",
    },
  ],
  respin: [
    {
      frequency: 280,
      endFrequency: 150,
      gain: 0.03,
      duration: 0.14,
      type: "triangle",
    },
  ],
};

export function playPlaytestGridEffectCue(
  operation: string,
  signal?: AbortSignal,
): void {
  // Symbol drops sounds like removing cells and refilling them.
  const cue =
    { "symbol-leave": "remove", "symbol-fall": "refill" }[operation] ??
    operation;
  if (!Object.hasOwn(gridEffectCues, cue)) return;
  playCue("playtest", gridEffectCues[cue] ?? [], signal);
}

export function playGenerationBucketCue(
  frequency: number,
  offsetSeconds = 0,
  options?: SoundToneOptions,
): void {
  playBucketTone("generation", frequency, offsetSeconds, {
    gain: options?.gain ?? DEFAULT_BUCKET_GAIN,
    duration: options?.duration ?? DEFAULT_BUCKET_DURATION,
    type: options?.type,
  });
}

export function playGenerationSuccessCue(): void {
  playCue("generation", [
    { frequency: 660, offsetSeconds: 0, gain: 0.025, duration: 0.14 },
    { frequency: 880, offsetSeconds: 0.095, gain: 0.025, duration: 0.14 },
  ]);
}

export function playOptimizeBreakthroughCue(breakthroughIndex: number): void {
  const index = Math.max(
    0,
    Math.min(PENTATONIC_BREAKTHROUGH_HZ.length - 1, breakthroughIndex),
  );
  const frequency = PENTATONIC_BREAKTHROUGH_HZ[index] ?? 523.25;
  playBucketTone("optimization", frequency, 0, {
    gain: 0.06,
    duration: 0.42,
  });
}

export function playOptimizeHoldoutVerifiedCue(): void {
  playCue("optimization", [
    { frequency: 523.25, offsetSeconds: 0, gain: 0.065, duration: 0.48 },
    { frequency: 783.99, offsetSeconds: 0.09, gain: 0.075, duration: 0.56 },
  ]);
}

export function playOptimizeTargetReachedCue(): void {
  // Distinct ascending C-major triad + octave (C5 -> E5 -> G5 -> C6).
  playCue("optimization", [
    { frequency: 523.25, offsetSeconds: 0, gain: 0.065, duration: 0.34 },
    { frequency: 659.25, offsetSeconds: 0.075, gain: 0.07, duration: 0.34 },
    { frequency: 783.99, offsetSeconds: 0.15, gain: 0.075, duration: 0.38 },
    { frequency: 1046.5, offsetSeconds: 0.23, gain: 0.085, duration: 0.56 },
  ]);
}

export function playTestChime(): void {
  if (!isMasterAudible()) return;
  unlockAudio();
  scheduleNotes(
    [
      { frequency: 523.25, offsetSeconds: 0, gain: 0.065, duration: 0.22 },
      { frequency: 659.25, offsetSeconds: 0.07, gain: 0.065, duration: 0.22 },
      { frequency: 783.99, offsetSeconds: 0.14, gain: 0.07, duration: 0.3 },
    ],
    isMasterAudible,
  );
}

export function resetAudioEngineForTests(): void {
  audioContextSingleton = undefined;
}
