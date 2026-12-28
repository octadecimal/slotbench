import { useId } from "react";

// Payout curves in the spirit of the brand mark: each rises quickly and has a long
// tail, and a low sun rests on the slope. It shares its size, layers and line weights
// with the sign-in graphics of Scenaria, Animatica and Mechanaria.
const WIDTH = 2560;
const STEP = 40;

interface Hump {
  readonly peak: number;
  readonly height: number;
  readonly rise: number;
  readonly tail: number;
}
type Curve = (x: number) => number;

function layer(base: number, humps: readonly Hump[]): Curve {
  return (x) =>
    base -
    humps.reduce((sum, { peak, height, rise, tail }) => {
      const distance = x - peak;
      return (
        sum +
        (distance < 0
          ? height * Math.exp(-((distance / rise) ** 2))
          : height / (1 + (distance / tail) ** 2) ** 1.6)
      );
    }, 0);
}

const round = (value: number) => Number(value.toFixed(1));

function line(curve: Curve): string {
  const slope = (x: number) => (curve(x + 1) - curve(x - 1)) / 2;
  let path = `M0 ${round(curve(0))}`;
  for (let x = 0; x < WIDTH; x += STEP) {
    const end = x + STEP;
    const third = STEP / 3;
    path += `C${round(x + third)} ${round(curve(x) + slope(x) * third)} ${round(end - third)} ${round(curve(end) - slope(end) * third)} ${end} ${round(curve(end))}`;
  }
  return path;
}

const far = layer(196, [
  { peak: 230, height: 92, rise: 120, tail: 250 },
  { peak: 1225, height: 126, rise: 130, tail: 330 },
  { peak: 2120, height: 84, rise: 120, tail: 260 },
]);
const farLine = line(far);
const middleLine = line(
  layer(202, [
    { peak: -60, height: 46, rise: 140, tail: 320 },
    { peak: 760, height: 70, rise: 150, tail: 330 },
    { peak: 1790, height: 58, rise: 170, tail: 340 },
  ]),
);
const nearLine = line(
  layer(206, [
    { peak: 420, height: 26, rise: 220, tail: 480 },
    { peak: 1420, height: 30, rise: 260, tail: 520 },
    { peak: 2420, height: 24, rise: 220, tail: 400 },
  ]),
);
const bars = Array.from({ length: WIDTH / 20 }, (_, index) => {
  const x = 4 + index * 20;
  return `M${x} 220V${round(far(x + 6) + 7)}h12V220`;
}).join("");
const ground = "V220H0Z";

export function PayoutLandscape() {
  const id = useId();
  return (
    <svg
      viewBox={`0 0 ${WIDTH} 220`}
      preserveAspectRatio="xMidYMax slice"
      focusable="false"
    >
      <defs>
        <radialGradient id={`${id}-halo`}>
          <stop stopColor="#8af3dc" stopOpacity=".36" />
          <stop offset=".35" stopColor="#3fc7aa" stopOpacity=".16" />
          <stop offset="1" stopColor="#1d5759" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-sun`} x2="0" y2="1">
          <stop stopColor="#fff4e6" />
          <stop offset="1" stopColor="#c9f5ea" />
        </linearGradient>
        <radialGradient
          id={`${id}-rim`}
          gradientUnits="userSpaceOnUse"
          cx="1520"
          cy="120"
          r="700"
        >
          <stop stopColor="#c9f5ea" stopOpacity=".95" />
          <stop offset=".3" stopColor="#68e5ca" stopOpacity=".55" />
          <stop offset="1" stopColor="#68e5ca" stopOpacity=".08" />
        </radialGradient>
        <radialGradient
          id={`${id}-far`}
          gradientUnits="userSpaceOnUse"
          cx="1460"
          cy="130"
          r="900"
        >
          <stop stopColor="#1f6a69" />
          <stop offset=".45" stopColor="#15393f" />
          <stop offset="1" stopColor="#101c26" />
        </radialGradient>
        <radialGradient
          id={`${id}-bar`}
          gradientUnits="userSpaceOnUse"
          cx="1460"
          cy="130"
          r="760"
        >
          <stop stopColor="#68e5ca" stopOpacity=".3" />
          <stop offset=".5" stopColor="#68e5ca" stopOpacity=".12" />
          <stop offset="1" stopColor="#68e5ca" stopOpacity=".03" />
        </radialGradient>
        <radialGradient
          id={`${id}-middle`}
          gradientUnits="userSpaceOnUse"
          cx="1520"
          cy="160"
          r="900"
        >
          <stop stopColor="#17464a" />
          <stop offset=".45" stopColor="#11272f" />
          <stop offset="1" stopColor="#0e1720" />
        </radialGradient>
        <linearGradient
          id={`${id}-near`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="176"
          x2="0"
          y2="220"
        >
          <stop stopColor="#101d25" />
          <stop offset="1" stopColor="#0c131b" />
        </linearGradient>
      </defs>
      <ellipse cx="1520" cy="124" rx="620" ry="124" fill={`url(#${id}-halo)`} />
      <g fill="none" stroke={`url(#${id}-rim)`}>
        <path d={farLine} opacity=".3" transform="translate(0 -20)" />
        <path d={farLine} opacity=".5" transform="translate(0 -10)" />
      </g>
      <circle
        cx="1520"
        cy={round(far(1520) - 16)}
        r="36"
        fill={`url(#${id}-sun)`}
      />
      <g fill="none" stroke={`url(#${id}-rim)`}>
        <path d={farLine + ground} fill={`url(#${id}-far)`} stroke="none" />
        <path d={bars} fill={`url(#${id}-bar)`} stroke="none" />
        <path d={farLine} strokeWidth="1.5" />
        <path
          d={middleLine + ground}
          fill={`url(#${id}-middle)`}
          stroke="none"
        />
        <path d={middleLine} strokeWidth="1.25" opacity=".75" />
        <path d={nearLine + ground} fill={`url(#${id}-near)`} stroke="none" />
        <path d={nearLine} opacity=".45" />
      </g>
    </svg>
  );
}
