// Draws the tall picture of an open reel in Opening Six, and the one that lies beneath it:
//   node apps/mechanaria/client/make-game/tall-pictures.ts libs/mechanaria/games/opening-six/assets/images
import { join } from "node:path";
import { argv } from "node:process";
import sharp from "sharp";
import { png } from "./reel-pictures.ts";

/** One reel wide and three rows high, at the size at which the landscape layout shows it. */
const width = 100;
const height = 270;

const ink = "#24424f";
const gold = "#ffe49a";
const crown = (y: number) =>
  `<path d="M24 ${y + 52}L18 ${y + 16}L37 ${y + 32}L50 ${y + 6}L63 ${y + 32}L82 ${y + 16}L76 ${y + 52}Z" fill="${gold}" stroke="${ink}" stroke-width="6" stroke-linejoin="round"/>
  <path d="M24 ${y + 63}H76" stroke="${ink}" stroke-width="8"/>`;

const top = `
  <path d="M14 14Q50 2 86 14V238L50 258L14 238Z" fill="#164b52" stroke="${ink}" stroke-width="6" stroke-linejoin="round"/>
  <path d="M22 22Q50 13 78 22V232L50 247L22 232Z" fill="none" stroke="#f3bc66" stroke-width="3"/>
  ${crown(26)}
  <path d="M50 108L59 128L81 131L65 146L69 168L50 157L31 168L35 146L19 131L41 128Z" fill="${gold}" stroke="${ink}" stroke-width="5" stroke-linejoin="round"/>
  ${crown(170)}`;

const water = `
  <ellipse cx="50" cy="250" rx="48" ry="17" fill="#0c3343" fill-opacity=".34"/>
  <ellipse cx="50" cy="248" rx="46" ry="14" fill="none" stroke="#bfe6df" stroke-opacity=".7" stroke-width="3"/>
  <ellipse cx="50" cy="248" rx="33" ry="9" fill="none" stroke="#bfe6df" stroke-opacity=".45" stroke-width="2"/>
  <rect x="34" y="20" width="32" height="220" rx="16" fill="#bfe6df" fill-opacity=".12"/>`;

const folder = argv[2];
if (folder === undefined) throw new Error("Name the folder for the pictures.");
for (const [name, body] of [
  ["tall-top", top],
  ["tall-water", water],
] as const) {
  await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`,
    ),
  )
    .png(png)
    .toFile(join(folder, `${name}.png`));
}
