const pictures = "/blog/gold";

const coinChoices = [
  { id: "coin", label: "Gold coin" },
  { id: "ingot", label: "Gold ingot" },
  { id: "bar", label: "Gold bar" },
] as const;

/** Figure 1: six square coins in a row (3x2 on phone) with a three-choice guess. */
export function coins(): string {
  const items = Array.from({ length: 6 }, (_, index) => {
    const n = index + 1;
    return `<img src="${pictures}/coin-${n}.webp" alt="Round gold symbol ${n} of 6" width="288" height="288" loading="lazy" decoding="async">`;
  }).join("\n      ");

  const buttons = coinChoices
    .map(
      ({ id, label }) =>
        `<button type="button" data-choice="${id}">${label}</button>`,
    )
    .join("\n        ");

  return `<figure class="toy" id="coins">
  <div class="view">
    <div class="coin-grid">
      ${items}
    </div>
    <div class="quiz">
      <p class="prompt" id="coins-prompt">Which two words did we type?</p>
      <div class="choices" role="group" aria-labelledby="coins-prompt">
        ${buttons}
      </div>
    </div>
  </div>
  <figcaption><span class="cap-text"><span class="js-only">Six tries. Same two words.</span><span class="no-js">Six tries. Same two words: gold ingot.</span></span></figcaption>
  <p class="sr" role="status"></p>
</figure>`;
}

/** Figure 2: switch between 'Name only' (coin-sheet) and 'With shape' (bar-sheet). */
export function bars(): string {
  return `<figure class="toy compare" id="bars">
  <div class="view">
    <div class="stage">
      <img class="is-active" data-frame="name" src="${pictures}/coin-sheet.webp" alt="Eight game symbols on a dark background, including a hammer, shields, eggs, a red glove, a helmet, and one round gold coin in the lower left" width="1152" height="672" loading="lazy" decoding="async">
      <img data-frame="shape" src="${pictures}/bar-sheet.webp" alt="The same set of eight game symbols, now with two gold bars in the bottom row alongside the red glove and helmet" width="1152" height="672" loading="lazy" decoding="async" aria-hidden="true">
    </div>
  </div>
  <figcaption>
    <div class="switch-bar" role="group" aria-label="Sheet comparison">
      <button type="button" data-mode="name" aria-pressed="true">Name only</button>
      <button type="button" data-mode="shape" aria-pressed="false">With shape</button>
    </div>
    <span class="cap-text"><span class="js-only">Try number two. Bottom left.</span><span class="no-js">Try number two, then the same start with the shape added.</span></span>
  </figcaption>
  <p class="sr" role="status"></p>
</figure>`;
}

const pickerSymbols = [
  {
    id: "mask",
    name: "Mask",
    mixed: 2,
    variants: [
      "Polished gold mask with high tips",
      "Silver mask with red lips",
      "Gold mask with ornate brow",
    ],
  },
  {
    id: "rose",
    name: "Rose",
    mixed: 1,
    variants: [
      "Red rose",
      "Crimson rose with open petals",
      "Red rose with pointed petals",
    ],
  },
  {
    id: "fan",
    name: "Fan",
    mixed: 1,
    variants: [
      "Blue fan open wide",
      "Tilted blue folding fan",
      "Blue fan with a loop",
    ],
  },
  {
    id: "pearl",
    name: "Pearl",
    mixed: 1,
    variants: [
      "Green pearl",
      "Green pearl with a loop",
      "Pale green pearl",
    ],
  },
  {
    id: "jewel",
    name: "Jewel",
    mixed: 1,
    variants: [
      "Rectangular amethyst",
      "Oval amethyst",
      "Round amethyst in gold",
    ],
  },
  {
    id: "cup",
    name: "Cup",
    mixed: 1,
    variants: [
      "Turquoise champagne coupe",
      "Tilted turquoise goblet",
      "Wide turquoise cup",
    ],
  },
] as const;

/** Figure 3: 3x2 symbol picker starting on Set 1 with Mask selected. */
export function picker(): string {
  const buttons = pickerSymbols
    .map(({ id, name, variants }) => {
      const selected = id === "mask";
      return `<button type="button" data-symbol="${id}" data-name="${name}" data-source="1" data-variants="${variants.join("|")}" aria-pressed="${selected}"><img src="${pictures}/${id}-1.webp" alt="${name}" width="300" height="300" loading="lazy" decoding="async"></button>`;
    })
    .join("\n      ");

  const finished = pickerSymbols
    .map(
      ({ id, name, mixed }) =>
        `<img src="${pictures}/${id}-${mixed}.webp" alt="${name}" width="300" height="300" loading="lazy" decoding="async">`,
    )
    .join("\n      ");

  const maskVariants = pickerSymbols[0].variants;
  const sources = [1, 2, 3]
    .map(
      (set) =>
        `<button type="button" data-set="${set}" aria-pressed="${set === 1}" aria-describedby="picker-desc-${set}"><img src="${pictures}/mask-${set}.webp" alt="" width="300" height="300" loading="lazy" decoding="async"><span>Set ${set}</span></button><span class="sr" id="picker-desc-${set}">${maskVariants[set - 1]}</span>`,
    )
    .join("\n        ");

  return `<figure class="toy" id="picker">
  <div class="view">
    <div class="picker-grid js-only" role="group" aria-label="Symbols">
      ${buttons}
    </div>
    <div class="picker-grid no-js">
      ${finished}
    </div>
    <div class="tray js-only">
      <p class="take" id="picker-take"><strong data-selected-name>Mask</strong> · Take it from</p>
      <div class="sources" role="group" aria-labelledby="picker-take">
        ${sources}
      </div>
    </div>
  </div>
  <figcaption><span class="cap-text"><span class="js-only">Gold or silver?</span><span class="no-js">Five from Set 1. One from Set 2.</span></span></figcaption>
  <p class="sr" role="status"></p>
</figure>`;
}

const masqueradeReels = [
  "rose", "pearl", "fan", "cup", "jewel",
  "mask", "fan", "rose", "jewel", "pearl",
  "cup", "mask", "pearl", "jewel", "rose",
] as const;

/** Finale: Midnight Masquerade scene with live-updated symbol tiles on the reels. */
export function masquerade(): string {
  const tiles = masqueradeReels
    .map(
      (id) =>
        `<img data-masq-symbol="${id}" src="${pictures}/${id}-${id === "mask" ? 2 : 1}.webp" alt="" width="300" height="300" loading="lazy" decoding="async">`,
    )
    .join("\n      ");

  return `<figure class="finale" id="masquerade">
  <div class="masq-stage">
    <img src="${pictures}/masquerade.webp" alt="A Venetian masquerade at night, with a gilded reel frame between a masked guest and an ornate clock" width="1152" height="672" loading="lazy" decoding="async">
    <div class="masq-reels" aria-hidden="true">
      ${tiles}
    </div>
  </div>
  <figcaption><span class="js-only">Midnight Masquerade, with your picks on the reels.</span><span class="no-js">Midnight Masquerade, with the silver mask.</span></figcaption>
</figure>`;
}
