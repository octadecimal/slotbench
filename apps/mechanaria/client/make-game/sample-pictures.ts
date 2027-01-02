import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { format } from "prettier";
import sharp from "sharp";
import {
  symbolIds,
  type PictureBox,
  type PicturesLayout,
  type PicturesList,
} from "./pictures.ts";
import { png } from "./reel-pictures.ts";

const strips = [
  "M232 101Q232 87 243 80H328V350H247Q233 350 232 332Z",
  "M332 80H428V350H332Z",
  "M432 80H528V350H432Z",
  "M532 80H628V350H532Z",
  "M632 80H715Q728 82 728 102V330Q728 347 717 350H632Z",
].join(" ");
const rim =
  "M200 70Q213 48 257 48H703Q748 48 760 70V360Q748 382 703 382H257Q212 382 200 360Z";
const rectangle = (width: number, height: number, color: string) =>
  `<rect width="${width}" height="${height}" fill="${color}"/>`;

export function sampleOpening(x: number, y: number, scale: number) {
  return `<path fill="white" d="${strips}" transform="translate(${x},${y}) scale(${scale})"/>`;
}

export async function samplePictures(folder: string) {
  await mkdir(folder, { recursive: true });
  async function image(
    name: string,
    width: number,
    height: number,
    body: string,
    viewBox = `0 0 ${width} ${height}`,
  ) {
    const file = name + ".png";
    await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">${body}</svg>`,
      ),
    )
      .png(png)
      .toFile(join(folder, file));
    return file;
  }
  const frameArt = `
    <path d="M143 217l57-31v62Zm674 0-57-31v62Z" fill="#164b52" stroke="#0c3343" stroke-width="6"/>
    <path d="${rim} ${strips}" fill-rule="evenodd" fill="#164b52"/>
    <path d="${rim}" fill="none" stroke="#0c3343" stroke-width="10"/>
    <path d="${strips}" fill="none" stroke="#f3bc66" stroke-opacity=".8" stroke-width="2"/>
    <path d="M210 217l8-11 8 11-8 11Zm524 0 8-11 8 11-8 11Z" fill="#f3bc66"/>`;
  const frame = await image("frame", 960, 450, frameArt);
  const secondFrame = await image(
    "frame-evening",
    960,
    450,
    frameArt
      .replaceAll("#164b52", "#62364b")
      .replaceAll("#0c3343", "#2c173e")
      .replaceAll("#f3bc66", "#ffb677"),
  );
  const shade = await image(
    "frame-shadow",
    960,
    450,
    `<defs><filter id="blur"><feGaussianBlur stdDeviation="5"/></filter></defs>
    <path d="${strips}" fill="none" stroke="#172d44" stroke-opacity=".42" stroke-width="13" filter="url(#blur)"/>`,
  );
  const board = await image(
    "board",
    520,
    290,
    rectangle(520, 290, "#88af9b") +
      '<path d="M0 107H520M0 197H520" stroke="#7ca592" stroke-width="2"/>',
  );
  const plantArt = `
    <path d="M85 181V39" stroke="#244e4d" stroke-width="12"/>
    <path d="M85 108Q10 111 14 49Q69 35 85 108ZM85 132Q91 60 156 63Q165 126 85 132ZM85 70Q42 33 74 8Q111 25 85 70Z" fill="#d0ac5d" stroke="#244e4d" stroke-width="6"/>
    <path d="M47 162H126L112 223H62Z" fill="#de7955" stroke="#244e4d" stroke-width="7"/>`;
  const plant = await image("plant", 170, 236, plantArt);
  const secondPlant = await image(
    "plant-evening",
    170,
    236,
    plantArt
      .replaceAll("#244e4d", "#343052")
      .replaceAll("#d0ac5d", "#dda4da")
      .replaceAll("#de7955", "#b860a5"),
  );
  const figure = async (name: string, cheer: boolean) =>
    image(
      name,
      150,
      230,
      `
    <path d="${cheer ? "M43 109 14 59M106 109 139 52" : "M45 104 24 155M107 104 130 149"}" fill="none" stroke="#d98766" stroke-width="20" stroke-linecap="round"/>
    <path d="M48 163v42m53-42v42" stroke="#244e4d" stroke-width="19" stroke-linecap="round"/>
    <rect x="41" y="85" width="68" height="90" rx="26" fill="#d78055" stroke="#244e4d" stroke-width="7"/>
    <circle cx="75" cy="66" r="37" fill="#f6bf83" stroke="#244e4d" stroke-width="6"/>
    <path d="M42 65q-2-43 33-43t35 33q-24 1-51-14Z" fill="#244e4d"/>
    <path d="M61 68v3m27-3v3M66 84q9 8 19 0" fill="none" stroke="#244e4d" stroke-width="4" stroke-linecap="round"/>`,
    );
  const resting = await figure("gardener", false);
  const cheering = await figure("gardener-cheers", true);
  const shadow = await image(
    "ground-shadow",
    150,
    36,
    '<ellipse cx="75" cy="18" rx="69" ry="13" fill="#153d49" opacity=".34"/>',
  );
  const logo = await image(
    "logo",
    230,
    66,
    `
    <rect x="3" y="3" width="224" height="60" rx="25" fill="#164b52" stroke="#eabe73" stroke-width="5"/>
    <path d="M72 23H58v20h14V33h-7m17 10V23h13v10H82m7 0 8 10m10-20h15v20h-15Zm25 0 8 20 8-20m18 0h-13v20h13m-13-10h10" fill="none" stroke="#fbe3ab" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
  const art = [
    '<path d="M48 79 18 49 48 17 78 49Z" fill="#f7d782"/>',
    '<circle cx="48" cy="48" r="31" fill="#c8775a"/><path d="M36 38l23 24m0-24L36 62" stroke="#fff0c1" stroke-width="5"/>',
    '<path d="M49 14 82 74H15Z" fill="#cedfbc"/><circle cx="49" cy="49" r="12" fill="#456a5b"/>',
    '<path d="M20 21H75V77H20Z" fill="#b5a1ce"/><path d="M32 35H63M32 49H63M32 63H63" stroke="#4e435d" stroke-width="5"/>',
    '<path d="M48 14 59 37 84 40 66 57 70 82 48 70 26 82 30 57 12 40 37 37Z" fill="#ed9d72"/>',
    '<path d="M23 68 16 28 34 43 48 18 62 43 80 28 73 68Z" fill="#ffe59a"/><path d="M24 77h48" stroke="#263e49" stroke-width="6"/>',
  ];
  const symbols: PicturesList["symbols"] = {
    "low-1": { picture: "", material: "ringing" },
    "low-2": { picture: "" },
    "low-3": { picture: "" },
    "high-1": { picture: "", material: "light" },
    "high-2": { picture: "", material: "hanging" },
    top: { picture: "", material: "heavy" },
  };
  for (const [i, id] of symbolIds.entries()) {
    symbols[id] = {
      ...symbols[id],
      picture: await image(
        id,
        96,
        96,
        `<g stroke="#263e49" stroke-width="4" stroke-linejoin="round">${art[i]!}</g>`,
      ),
    };
  }
  async function layout(
    name: string,
    width: number,
    height: number,
    x: number,
    y: number,
    scale: number,
  ): Promise<PicturesLayout> {
    const upright = scale < 1;
    const placed = (
      picture: string,
      left: number,
      top: number,
      w: number,
      h: number,
    ): PictureBox => ({
      picture,
      x: x + left * scale,
      y: y + top * scale,
      width: w * scale,
      height: h * scale,
    });
    const backdrop = (night: boolean) =>
      rectangle(width, height, night ? "#2e405e" : "#568281") +
      `
      <circle cx="${width * 0.76}" cy="${height * 0.22}" r="${width * 0.07}" fill="${night ? "#efcf9d" : "#ddbd78"}"/>
      <path d="M0 ${height * 0.71}Q${width * 0.35} ${height * 0.48} ${width} ${height * 0.69}V${height}H0Z" fill="${night ? "#26374c" : "#376773"}"/>
      <path d="M0 ${height * 0.82}Q${width * 0.55} ${height * 0.69} ${width} ${height * 0.79}V${height}H0Z" fill="${night ? "#243647" : "#285560"}"/>`;
    const background = await image(
      name + "-background",
      width,
      height,
      backdrop(false),
    );
    const secondBackground = await image(
      name + "-evening",
      width,
      height,
      backdrop(true),
    );
    const opening = await image(
      name + "-opening",
      width,
      height,
      sampleOpening(x, y, scale),
    );
    const host = upright
      ? { x: 33, y: 490, width: 90, height: 138 }
      : { x: 892, y: 230, width: 150, height: 230 };
    const hostShadow = {
      picture: shadow,
      x: host.x,
      y: host.y + host.height * 0.87,
      width: host.width,
      height: (host.width * 36) / 150,
    };
    const plantBox = upright
      ? { x: 343, y: 455, width: 117, height: (117 * 236) / 170 }
      : { x: 200, y: 205, width: 170, height: 236 };
    return {
      size: { width, height },
      safeArea: upright
        ? { x: 16, y: 18, width: 448, height: 764 }
        : { x: 40, y: 20, width: 1120, height: 635 },
      background,
      secondBackground,
      reels: {
        opening,
        cells: {
          x: x + 230 * scale,
          y: y + 80 * scale,
          width: 500 * scale,
          height: 270 * scale,
        },
        frame: { ...placed(frame, 0, 0, 960, 450), secondPicture: secondFrame },
        board: placed(board, 220, 70, 520, 290),
        shadow: placed(shade, 0, 0, 960, 450),
      },
      pieces: [
        {
          id: "plant",
          picture: plant,
          secondPicture: secondPlant,
          stands: "behind",
          ...plantBox,
        },
        {
          id: "gardener",
          picture: resting,
          stands: "in front",
          ...host,
          shadow: hostShadow,
        },
      ],
      logo: {
        picture: logo,
        x: (width - 230) / 2,
        y: upright ? 103 : 29,
        width: 230,
        height: 66,
      },
      winPose: {
        insteadOf: "gardener",
        picture: cheering,
        ...host,
        shadow: hostShadow,
      },
    };
  }
  const list: PicturesList = {
    version: 1,
    title: "Sample Six",
    // A losing symbol goes toward the deep water of the scene, and not toward black.
    wins: { dimColor: "#123a45" },
    symbols,
    landscape: await layout("landscape", 1200, 675, 120, 60, 1),
    portrait: await layout("portrait", 480, 800, -120, 190, 0.75),
  };
  await writeFile(
    join(folder, "pictures.json"),
    await format(JSON.stringify(list), { parser: "json" }),
  );
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) throw new Error("Supply the folder for Sample Six's pictures.");
  await samplePictures(folder);
}
