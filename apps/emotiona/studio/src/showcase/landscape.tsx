import { SkylineArt } from "../skyline-art";
import { PayoutLandscape } from "./payout-landscape";

type LandscapeVariant = "payout" | "c2" | "skyline" | "particles" | "mountains";

const DEFAULT_LANDSCAPE: LandscapeVariant = "payout";

const pines = [
  {
    fill: "#26414b",
    start: 16,
    spacing: 12,
    center: 400,
    rise: 26,
    height: 25,
  },
  { fill: "#172d39", start: 5, spacing: 15, center: 433, rise: 37, height: 35 },
  { fill: "#0e202c", start: 1, spacing: 19, center: 504, rise: 62, height: 54 },
];

const stars = [
  [119, 108],
  [154, 61],
  [249, 120],
  [302, 70],
  [344, 150],
  [420, 45],
  [453, 91],
  [499, 149],
  [528, 56],
  [592, 126],
  [626, 73],
  [694, 42],
  [734, 110],
  [784, 70],
  [824, 34],
  [884, 96],
  [923, 58],
  [981, 31],
  [1032, 51],
  [1097, 24],
  [1142, 62],
  [1201, 100],
  [1246, 48],
  [1303, 126],
  [1320, 73],
  [1381, 41],
  [1421, 93],
  [1467, 53],
  [1502, 138],
  [1512, 20],
  [1567, 91],
  [1591, 119],
];

function Forest() {
  return pines.map(({ fill, start, spacing, center, rise, height }, layer) => {
    const trees = Array.from(
      { length: Math.ceil(1630 / spacing) },
      (_, index) => {
        const x =
          start + index * spacing + Math.sin(index * 9.36) * (spacing / 2);
        const y =
          center - rise * Math.sin(x / (layer === 1 ? 365 : 238) + layer);
        return {
          x,
          y,
          scale: (height + Math.sin(index * 17.97) * height * 0.38) / 31,
        };
      },
    );
    const forestFloor = trees.map(({ x, y }) => `L${x},${y - 1}`).join(" ");
    return (
      <g key={fill} fill={fill}>
        <path d={`M-40,${center} ${forestFloor} L1660,${center} V600 H-40 Z`} />
        {trees.map(({ x, y, scale }, index) => (
          <use
            key={index}
            href="#ridge-pine"
            transform={`translate(${x} ${y}) scale(${scale})`}
          />
        ))}
      </g>
    );
  });
}

function MountainLandscape({ animated }: { animated: boolean }) {
  return (
    <div
      className={`landscape-art${animated ? " animated" : ""}`}
      data-landscape="mountains"
      aria-hidden="true"
    >
      <svg
        viewBox={animated ? "0 0 1600 560" : "0 96 1600 464"}
        preserveAspectRatio={animated ? "xMidYMid slice" : "xMidYMin slice"}
      >
        <defs>
          <linearGradient id="ridge-sky" x2="0" y2="1">
            <stop stopColor="#101b2c" />
            <stop offset=".55" stopColor="#2e525f" />
            <stop offset="1" stopColor="#b5ab88" />
          </linearGradient>
          <radialGradient id="ridge-halo">
            <stop stopColor="#fff1b9" stopOpacity=".64" />
            <stop offset=".46" stopColor="#d0d7a8" stopOpacity=".27" />
            <stop offset="1" stopColor="#badbb1" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="ridge-sun" x2=".72" y2="1">
            <stop stopColor="#fff0c2" />
            <stop offset="1" stopColor="#e6d0a2" />
          </linearGradient>
          <linearGradient id="ridge-far" x2=".94" y2=".28">
            <stop stopColor="#223843" />
            <stop offset=".61" stopColor="#456973" />
            <stop offset="1" stopColor="#253b49" />
          </linearGradient>
          <linearGradient id="ridge-near" x2=".78" y2=".55">
            <stop stopColor="#162b39" />
            <stop offset=".7" stopColor="#365462" />
            <stop offset="1" stopColor="#1b3542" />
          </linearGradient>
          <linearGradient id="ridge-meteor">
            <stop stopColor="#c5e6dc" stopOpacity="0" />
            <stop offset="1" stopColor="#e2f3ed" />
          </linearGradient>
          <path
            id="ridge-pine"
            d="M0-31 4-21 2.4-21 6.4-13 4.1-13 8.5-4 1.1-4 1.1 0-1.1 0-1.1-4-8.5-4-4.1-13-6.4-13-2.4-21-4-21Z"
          />
        </defs>
        <path fill="url(#ridge-sky)" d="M0 0h1600v560H0z" />
        <ellipse cx="1090" cy="164" rx="342" ry="270" fill="url(#ridge-halo)" />
        <g className="ridge-stars" fill="#e0f1e6">
          {stars.map(([x, y], index) => (
            <circle
              key={index}
              cx={x}
              cy={y}
              r={index % 6 === 0 ? 1.7 : 1}
              opacity={0.23 + (index % 5) * 0.11}
            />
          ))}
        </g>
        <path
          className="ridge-meteor"
          d="m1250 75 96 31"
          fill="none"
          stroke="url(#ridge-meteor)"
          strokeWidth="1.3"
        />
        <circle cx="1090" cy="163" r="65" fill="url(#ridge-sun)" />
        <path
          fill="url(#ridge-far)"
          d="M0 308 65 290 103 297 152 275 207 280 265 255 326 259 371 227 404 232 473 188 530 191 572 167 620 175 668 146 707 150 748 181 782 187 837 225 883 232 908 248 943 241 977 254 1020 244 1044 258 1105 252 1142 256 1179 238 1227 219 1261 211 1300 176 1346 183 1387 160 1425 170 1453 187 1483 189 1531 220 1574 226 1600 217V560H0Z"
        />
        <path
          fill="#536e73"
          opacity=".3"
          d="m504 194 26-3 42-24 48 8 48-29 39 4 41 31 34 6 55 38-74-31-43-1-23-24-28-5-37 23-46-6-39 13Zm771 11 25-29 46 7 41-23 38 10 28 17-39-9-25-5-35 20-39-3Z"
        />
        <path
          fill="url(#ridge-near)"
          d="m0 340 62-14 43-16 43-3 54-14 63 2 53-16 37 5 59-30 39 8 58-28 48 6 40-19 36 7 39-3 44 28 31 3 45 30 57 6 55 35 58 6 43-14 66-9 37-16 75 7 52-28 47-5 39-28 54-13 49 6 54-18 56 4 47 14 30-7 58 17v286H0Z"
        />
        <path
          fill="#203a47"
          opacity=".83"
          d="m0 392 61-12 91 9 76-17 73-16 54 9 86 15 52-10 47-29 67-8 50 22 75-7 49-17 47 6 58-13 72 18 43 11 69-16 49-18 53 8 47-15 67 16 54-13 62-16 66 2 55 11 62-16 15 17v256H0Z"
        />
        <Forest />
        <path
          fill="#0b1822"
          d="m0 495 148-12 110 26 149-17 152 12 129 35 151 17 109-9 92-37 164-22 155 28 105-26 136 5v65H0Z"
        />
      </svg>
    </div>
  );
}
export function Landscape({
  animated = false,
  variant = DEFAULT_LANDSCAPE,
}: {
  animated?: boolean;
  variant?: LandscapeVariant;
}) {
  if (variant === "mountains") return <MountainLandscape animated={animated} />;

  return (
    <div className="landscape-art" data-landscape={variant} aria-hidden="true">
      {variant === "payout" ? (
        <PayoutLandscape />
      ) : (
        <SkylineArt variant={variant} layout={animated ? "tall" : "compact"} />
      )}
    </div>
  );
}
