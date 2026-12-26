// Dusk strata in the spirit of the brand mark: three ridges in front of a low
// sun. The drawing is wider than most screens and keeps its scale when cropped.
const far = 'M0 132C160 96 330 92 500 116C670 140 800 128 940 104C1090 78 1240 88 1390 112C1540 136 1700 128 1850 100C2010 70 2180 84 2330 108C2430 124 2500 120 2560 112';
const middle = 'M0 160C190 176 330 130 520 134C720 138 860 176 1050 168C1230 160 1330 126 1500 130C1690 134 1810 172 2000 166C2190 160 2350 128 2560 146';
const near = 'M0 186C240 152 460 166 690 186C930 206 1130 196 1330 178C1560 158 1790 170 2010 190C2230 208 2420 194 2560 178';
const ground = 'V220H0Z';

export function SignInBackdrop() {
  return <div className="sign-in-backdrop" aria-hidden="true">
    <svg viewBox="0 0 2560 220" preserveAspectRatio="xMidYMax slice" focusable="false">
      <defs>
        <radialGradient id="dusk-halo">
          <stop stopColor="#ff9a40" stopOpacity=".42" />
          <stop offset=".35" stopColor="#f26a1b" stopOpacity=".18" />
          <stop offset="1" stopColor="#b84a18" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="dusk-sun" x2="0" y2="1">
          <stop stopColor="#ffd8a0" />
          <stop offset="1" stopColor="#ff9f4a" />
        </linearGradient>
        <radialGradient id="dusk-rim" gradientUnits="userSpaceOnUse" cx="1520" cy="110" r="620">
          <stop stopColor="#ffc98a" stopOpacity=".95" />
          <stop offset=".3" stopColor="#ff8a2b" stopOpacity=".5" />
          <stop offset="1" stopColor="#ff8a2b" stopOpacity=".07" />
        </radialGradient>
        <radialGradient id="dusk-far" gradientUnits="userSpaceOnUse" cx="1520" cy="100" r="900">
          <stop stopColor="#7a3514" />
          <stop offset=".45" stopColor="#4a2a1b" />
          <stop offset="1" stopColor="#30261f" />
        </radialGradient>
        <radialGradient id="dusk-middle" gradientUnits="userSpaceOnUse" cx="1520" cy="120" r="900">
          <stop stopColor="#4c2413" />
          <stop offset=".5" stopColor="#33211a" />
          <stop offset="1" stopColor="#28201c" />
        </radialGradient>
        <linearGradient id="dusk-near" x2="0" y2="1">
          <stop stopColor="#241914" />
          <stop offset="1" stopColor="#1b1614" />
        </linearGradient>
      </defs>
      <ellipse cx="1520" cy="124" rx="620" ry="124" fill="url(#dusk-halo)" />
      <circle cx="1520" cy="112" r="36" fill="url(#dusk-sun)" />
      <g fill="none" stroke="url(#dusk-rim)">
        <path d={far} opacity=".3" transform="translate(0 -20)" />
        <path d={far} opacity=".5" transform="translate(0 -10)" />
        <path d={far + ground} fill="url(#dusk-far)" stroke="none" />
        <path d={far} strokeWidth="1.5" />
        <path d={middle + ground} fill="url(#dusk-middle)" stroke="none" />
        <path d={middle} strokeWidth="1.25" opacity=".75" />
        <path d={near + ground} fill="url(#dusk-near)" stroke="none" />
        <path d={near} opacity=".45" />
      </g>
    </svg>
  </div>;
}
