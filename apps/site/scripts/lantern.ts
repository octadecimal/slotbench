const pictures = "/blog/lantern";
const twoColumns = "(max-width: 699.98px) calc(100vw - 40px), 512px";
const full = "(max-width: 699.98px) 100vw, (max-width: 1120px) calc(100vw - 40px), 1024px";
const headline = "We turned off the sun";
const date = '<time datetime="2026-12-28">December 28, 2026</time>';

export const lanternMetadata = {
  path: "blog/we-turned-off-the-sun",
  title: `${headline} | Slotbench`,
  description: "One sunny painting, cut into pieces, then lit again with a lantern you can carry. This is us figuring out light for Scenaria.",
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
    <p class="kicker"><a href="/blog">Blog</a> · ${date}</p>
    <h1>${headline}</h1>
    <p class="lede">${lanternMetadata.description}</p>
  </div>
  <figure class="play">
    ${lit("arctic", "An icy slot game at night. A lantern lights a penguin, the frame and the snow around it.", 672, "", "eager")}
    <figcaption><span class="mouse">Move your mouse. You’re carrying the lantern. Click the reels to spin them.</span><span class="touch">Slide a finger across it. You’re carrying the lantern. Tap the reels to spin them.</span></figcaption>
  </figure>
  <p>This began as one flat painting of a sunny day. Nobody ever painted the night.</p>
  <h2>The sun is in the paint</h2>
  <p><a href="/blog/one-picture-one-slot-game">Last time</a>, we cut a painting into pieces and turned it into a game. The pieces kept the painting’s own light, which is why they look so good together.</p>
  <p>It’s also why they were stuck. Turn the scene to night, and everyone is still standing in the sun.</p>
  <div class="shots s2">
    <figure>${image("day", "The arctic slot game in bright daylight", 1152, 672, 640)}<figcaption>Noon</figcaption></figure>
    <figure>${image("noon-at-night", "The same game with a dark sky and snow, but a brightly lit penguin, frame and sled", 1152, 672, 640)}<figcaption>Midnight. Nobody told the penguin.</figcaption></figure>
  </div>
  <h2>First try: a cardboard penguin</h2>
  <p>So we made everything darker and tinted the side that faced the lantern.</p>
  <div class="shots s2">
    <figure>${image("first-try", "A dim penguin with a flat orange tint beside a lantern", 960, 720, 480)}<figcaption>First try</figcaption></figure>
    <figure>${image("now", "The same penguin with lantern light wrapping around its belly, wing and beak", 960, 720, 480)}<figcaption>Now</figcaption></figure>
  </div>
  <p>The first one isn’t terrible. It’s just flat. Real light wraps around a belly, catches the edge of a wing and misses the far cheek. Our penguin didn’t have a belly. It was a cut-out.</p>
  <h2>So we gave it a belly</h2>
  <p>From the outline and the paint, we work out how much each part should bulge. Then the lantern knows which way every bit of penguin is facing.</p>
  <figure class="play">
    ${lit("steps", "Three penguins around a lantern. One is painted and flat, one is bare clay, and one has both paint and shape.", 440, " low")}
    <p class="names"><span>The paint</span><span>The shape</span><span>Both</span></p>
    <figcaption>The first penguin doesn’t care where you put the lantern. The other two do.</figcaption>
  </figure>
  <p>It works on anything with an outline: fur, firewood, presents, even a ghost.</p>
  <figure class="play">
    ${lit("cast", "A ghost, a stack of logs, a beaver and a sled of presents, all in bare clay, lit by a lantern", 470, " mid")}
    <figcaption>Every one of these is a flat picture. Wait a moment and the paint comes back.</figcaption>
  </figure>
  <h2>Then the shadows</h2>
  <p>A shadow should start dark at the feet and go soft as it stretches. And everything should have one, down to the smallest fish.</p>
  <div class="shots s2">
    <figure>${image("shadow-ground", "A penguin with a lantern behind it, throwing a long shadow that goes soft at the far end", 1152, 720, 640)}<figcaption>Dark at the feet, soft at the far end.</figcaption></figure>
    <figure>${image("shadow-reels", "Slot symbols throwing shadows away from a lantern that hangs in front of the reels", 1152, 720, 640)}<figcaption>Every symbol throws its own, always away from the lantern.</figcaption></figure>
  </div>
  <h2>Another picture, another night</h2>
  <p>Same lantern, same trick, new painting. Try holding the light behind the beaver.</p>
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
  <p><strong>Where it falls short:</strong> a piece still carries the light it was painted with, so the ghost’s cheek stays a little brighter on the candle side wherever the pumpkin goes.</p>
  <h2>One picture, any light</h2>
  <p>That’s the part we’re happy about. Paint a scene once, and it can be noon, or midnight, or the moment somebody walks in with a lantern. It still looks like your picture.</p>
  <p>And none of this is video. Every shadow on this page is worked out while you watch.</p>
  <h2>On its way into Scenaria</h2>
  <p><a href="/scenaria">Scenaria</a> is our tool for making slot game art, and this is why we’re doing all of it. The lantern isn’t in there yet. But it’s on its way: make a scene, take it apart, then light it however you like.</p>
  <p>Want to be there when the lights go out?</p>
  <p class="ask"><a class="btn go" href="/scenaria#access">Request an invite</a></p>
  ${scenariaCard}
  <figure class="finale">${image("finale", "The penguin standing in the glow of the lantern, looking up at the moonlit icy slot game", 1728, 1008, 864, "(max-width: 1192px) calc(100vw - 40px), 1152px")}<figcaption>The penguin is keeping the lantern.</figcaption></figure>
  <p class="about">Scenaria is a hobby project in early development, and the light shown here isn’t in it yet. The pictures were made with image models.</p>
</article>
<script src="/lantern.js" type="module"></script>
</main>`;
}
