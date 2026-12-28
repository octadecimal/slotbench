const pictures = "/blog/lantern";
const twoColumns = "(max-width: 699.98px) calc(100vw - 40px), 512px";
const full = "(max-width: 699.98px) 100vw, (max-width: 1120px) calc(100vw - 40px), 1024px";
const headline = "We turned off the sun";
const date = '<time datetime="2026-12-28">December 28, 2026</time>';

export const lanternMetadata = {
  path: "blog/we-turned-off-the-sun",
  title: `${headline} | Slotbench`,
  description: "A study in soft shadows. One sunny painting, a lantern you can carry, and a feature we’re exploring for Scenaria.",
  image: `${pictures}/share.jpg`,
  imageAlt: "A penguin lit by a lantern beside an icy slot game at night",
  draft: true,
};

function image(name: string, alt: string, width: number, height: number, small: number, sizes = twoColumns, loading: "lazy" | "eager" = "lazy") {
  const base = `${pictures}/${name}`;
  const lazy = loading === "lazy" ? ' loading="lazy"' : "";
  return `<img src="${base}-${width}.webp" srcset="${base}-${small}.webp ${small}w, ${base}-${width}.webp ${width}w" sizes="${sizes}" alt="${alt}" width="${width}" height="${height}"${lazy} decoding="async">`;
}

function lit(scene: string, alt: string, height: number, shape = "", loading: "lazy" | "eager" = "lazy") {
  return `<div class="stage lit${shape}" data-light="${scene}">${image(`${scene}-still`, alt, 1152, height, 640, full, loading)}</div>`;
}

export function lantern(scenariaCard: string) {
  return `<main id="top">
<article class="post wrap">
  <div class="head">
    <p class="kicker"><a href="/blog">Blog</a> · Scenaria study · ${date}</p>
    <h1>${headline}</h1>
    <p class="lede">${lanternMetadata.description}</p>
  </div>
  <figure class="play">
    ${lit("arctic", "An icy slot game at night. A lantern lights a penguin, the frame and the snow around it.", 672, "", "eager")}
    <figcaption><span class="mouse">Move your mouse. You’re carrying the lantern. Click the reels to spin them.</span><span class="touch">Tap anywhere to put the lantern there, or slide a finger across. Tap the reels to spin them.</span></figcaption>
  </figure>
  <p>This began as one flat painting of a sunny day. Nobody ever painted the night.</p>
  <h2>Shadows sell the picture</h2>
  <p>A scene feels real when its shadows agree with its light. They’re soft and subtle, and they fall away from the source. You hardly notice them, until they’re wrong.</p>
  <p>Painted light makes that hard, because it’s baked in. Take this game, <a href="/blog/one-picture-one-slot-game">cut from a single painting</a>. Turn it to night, and everyone is still standing in the sun.</p>
  <div class="shots s2">
    <figure>${image("day", "The arctic slot game in bright daylight, with soft blue shadows on the snow", 1152, 672, 640)}<figcaption>Noon</figcaption></figure>
    <figure>${image("noon-at-night", "The same game with a dark sky and snow, but a brightly lit penguin, frame and sled without shadows", 1152, 672, 640)}<figcaption>Midnight. Nobody told the penguin.</figcaption></figure>
  </div>
  <h2>Shadows you can switch on</h2>
  <p>So we leave the paint alone and add the shadows live. Move the light, and they follow. Switch them off, and the penguin starts to float.</p>
  <figure class="play">
    ${lit("feet", "A close look at the penguin beside a lantern, with a soft shadow starting at its feet", 576, " low")}
    <figcaption>Carry the lantern around the penguin. <span class="mouse">Click</span><span class="touch">Tap</span> to switch the shadows off and on.</figcaption>
  </figure>
  <p>They’re darkest at the feet. Then they stretch, soften and fade. Everything gets one, down to the smallest fish.</p>
  <div class="shots s2">
    <figure>${image("shadow-ground", "A beaver with a lantern behind it and a soft shadow stretching over the snow in front", 1152, 720, 640)}<figcaption>Dark at the feet, soft at the far end.</figcaption></figure>
    <figure>${image("shadow-reels", "Slot symbols throwing small shadows away from a lantern that hangs in front of the reels", 1152, 720, 640)}<figcaption>Small ones on the reels, always away from the lantern.</figcaption></figure>
  </div>
  <p>The pieces change a little too: warmer near the lantern, darker far from it. That’s all.</p>
  <h2>The sun casts them too</h2>
  <p>Same lantern, new painting. By day, the shadows come from the sun. At night, they belong to the lantern. Try holding it behind the beaver.</p>
  <figure class="play">
    ${lit("cabin", "A log-framed slot game in a snowy forest at night, lit by a lantern beside a beaver", 672)}
    <figcaption>The small sun in the corner brings the day back.</figcaption>
  </figure>
  <h2>And then the pumpkin got up</h2>
  <p>The graveyard already had a light in it. So we lifted the pumpkin off its stump and let it be the lantern.</p>
  <figure class="play">
    ${lit("graveyard", "A graveyard slot game lit by a glowing pumpkin, with a ghost holding a candle", 672)}
    <figcaption><span class="mouse">Take it for a walk.</span><span class="touch">Take it for a walk with your finger.</span> It always goes home to its stump.</figcaption>
  </figure>
  <h2>A little shape, where it helps</h2>
  <p>This study has a second switch. It lets a flat symbol catch the light as if it were solid. Most of our pieces look better without it. These are small and dark, and it helps them pick up the pumpkin’s glow.</p>
  <figure class="play">
    ${lit("symbols", "The graveyard symbols up close, with the glowing pumpkin floating in front of them", 725, " mid")}
    <figcaption>It switches back and forth by itself. <span class="mouse">Click</span><span class="touch">Tap</span> to do it yourself.</figcaption>
  </figure>
  <p><strong>Where it falls short:</strong> a piece still carries the light it was painted with, so the back of the penguin’s head keeps a bit of noon shine, even at midnight.</p>
  <h2>Not for every game</h2>
  <p>Not everyone will want this, and not every game needs it. Plenty of games look great with the light they were painted in.</p>
  <p>That’s why it’ll be opt-in. When a scene calls for it, it’ll be part of the package: one more way to make a game look convincing and feel alive.</p>
  <h2>On its way into Scenaria</h2>
  <p><a href="/scenaria">Scenaria</a> is our tool for making slot game art, and light and shadow you can switch on are part of the plan. They aren’t in there yet. This study is how we find out what they should do.</p>
  <p>None of it is video. In the scenes you can touch, every shadow is worked out while you watch.</p>
  <p>Want to be there when the lights go out?</p>
  <p class="ask"><a class="btn go" href="/scenaria#access">Request an invite</a></p>
  ${scenariaCard}
  <figure class="finale">${image("finale", "The penguin standing in the glow of the lantern, looking up at the moonlit icy slot game", 1728, 1008, 864, "(max-width: 1192px) calc(100vw - 40px), 1152px")}<figcaption>The penguin is keeping the lantern.</figcaption></figure>
  <p class="about">Scenaria is a hobby project in early development, and the light shown here isn’t in it yet. The pictures were made with image models.</p>
</article>
<script src="/lantern.js" type="module"></script>
</main>`;
}
