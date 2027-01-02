// Makes the placeholder sounds: each is a few notes, written as a small WAV file. Run it
// from the repository root after a change here, and commit the files it writes:
//
//   node libs/mechanaria/tools/src/placeholder-sounds.ts
//
// A module keeps its sound as template content, and the demo's sound bank holds a copy.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface Note {
  /** In hertz. */
  readonly pitch: number;
  /** When it starts, in seconds. */
  readonly from: number;
  /** How long it takes to fade to a third. */
  readonly rings: number;
  /** 1 is as loud as a file can be. */
  readonly loud: number;
}

interface PlaceholderSound {
  readonly module: string;
  readonly file: string;
  readonly seconds: number;
  readonly notes: readonly Note[];
}

const sounds: readonly PlaceholderSound[] = [
  {
    module: "reels",
    file: "reel-stop.wav",
    seconds: 0.15,
    notes: [
      { pitch: 110, from: 0, rings: 0.03, loud: 0.6 },
      { pitch: 330, from: 0, rings: 0.01, loud: 0.3 },
    ],
  },
  {
    module: "win-highlight",
    file: "line-win.wav",
    seconds: 0.4,
    notes: [
      { pitch: 659, from: 0, rings: 0.1, loud: 0.4 },
      { pitch: 988, from: 0.09, rings: 0.12, loud: 0.4 },
    ],
  },
  {
    // It loops, so its length is the time from one tick to the next.
    module: "counter",
    file: "count-up-tick.wav",
    seconds: 0.08,
    notes: [{ pitch: 1319, from: 0, rings: 0.012, loud: 0.5 }],
  },
  {
    module: "button",
    file: "button-click.wav",
    seconds: 0.05,
    notes: [
      { pitch: 520, from: 0, rings: 0.01, loud: 0.5 },
      { pitch: 1040, from: 0, rings: 0.005, loud: 0.2 },
    ],
  },
];

const rate = 11025;

/** One channel of 16 bits. */
function wav({ seconds, notes }: PlaceholderSound): Buffer {
  const count = Math.round(seconds * rate);
  const file = Buffer.alloc(44 + 2 * count);
  file.write("RIFF", 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(2 * rate, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(2 * count, 40);
  for (let sample = 0; sample < count; sample += 1) {
    const at = sample / rate;
    const sum = notes.reduce((total, { pitch, from, rings, loud }) => {
      const since = at - from;
      if (since < 0) return total;
      return (
        total +
        loud * Math.exp(-since / rings) * Math.sin(2 * Math.PI * pitch * since)
      );
    }, 0);
    // The last few milliseconds fade out, so that the end makes no click.
    const end = Math.min(1, (count - sample) / (0.005 * rate));
    const value = Math.max(-1, Math.min(1, sum * end));
    file.writeInt16LE(Math.round(value * 32767), 44 + 2 * sample);
  }
  return file;
}

for (const sound of sounds) {
  for (const folder of [
    `modules/${sound.module}/frontend/sounds`,
    "games/pocket-lines/assets/sounds",
  ]) {
    const file = join("libs/mechanaria", folder, sound.file);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, wav(sound));
    console.log(file);
  }
}
