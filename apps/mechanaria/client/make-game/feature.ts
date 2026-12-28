export const featurePlate = {
  width: 380,
  height: 108,
  svg: `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="108">
    <rect x="2" y="8" width="376" height="98" rx="23" fill="#130c1d" opacity=".55"/>
    <rect x="4" y="3" width="372" height="96" rx="22" fill="#2a193e" stroke="#ffd888" stroke-width="5"/>
    <path d="M30 14H350M30 88H350" stroke="#a47a70" stroke-width="1.5"/>
    <path d="m24 51 6-7 6 7-6 7zm320 0 6-7 6 7-6 7z" fill="#ffd888"/>
  </svg>`,
};

export const featureSeconds = 0.62;

/** Three brief tones, in a mono 16-bit WAV. */
export function featureSound() {
  const rate = 11025;
  const count = Math.round(rate * featureSeconds);
  const file = Buffer.alloc(44 + count * 2);
  file.write("RIFF");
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
  for (let i = 0; i < count; i++) {
    let sample = 0;
    for (const [pitch, start] of [
      [523, 0],
      [784, 0.08],
      [1047, 0.16],
    ] as const) {
      const time = i / rate - start;
      if (time >= 0)
        sample +=
          Math.sin(2 * Math.PI * pitch * time) *
          Math.min(1, time / 0.006) *
          Math.exp(-time / 0.11) *
          0.3;
    }
    const fade = Math.min(1, (count - i) / (0.018 * rate));
    file.writeInt16LE(Math.round(32767 * sample * fade), 44 + 2 * i);
  }
  return file;
}
