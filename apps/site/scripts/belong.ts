const pictures = "/blog/belong";
const wide = "(max-width: 1120px) calc(100vw - 40px), 1024px";
const two = "(max-width: 699.98px) calc(100vw - 40px), 512px";
const three = "(max-width: 699.98px) calc(100vw - 40px), 332px";
const headline = "The star that didn’t belong";
const date = '<time datetime="2026-12-28">December 28, 2026</time>';

export const belongMetadata = {
  path: "blog/the-star-that-didnt-belong",
  title: `${headline} | Slotbench`,
  description: "A symbol can look great on its own and still look lost in the game. This is us teaching Scenaria to draw symbols that belong, told mostly in pictures.",
  image: `${pictures}/share.jpg`,
  imageAlt: "A dragon’s forge slot game with one bright cartoon star among its helmets, shields and coins",
};

function image(
  name: string,
  alt: string,
  width: number,
  height: number,
  small: number,
  sizes = two,
  loading: "lazy" | "eager" = "lazy",
) {
  return `<img src="${pictures}/${name}-${width}.webp" srcset="${pictures}/${name}-${small}.webp ${small}w, ${pictures}/${name}-${width}.webp ${width}w" sizes="${sizes}" alt="${alt}" width="${width}" height="${height}"${loading === "lazy" ? ' loading="lazy"' : ""} decoding="async">`;
}

/** A row of six symbols, which becomes two rows of three on a phone. */
function row(name: string, alt: string) {
  return `<picture><source media="(max-width: 699.98px)" srcset="${pictures}/${name}-600.webp" width="600" height="392"><img src="${pictures}/${name}-1200.webp" alt="${alt}" width="1200" height="196" loading="lazy" decoding="async"></picture>`;
}

function closeUp(name: string, alt: string, caption: string) {
  return `<figure><img src="${pictures}/close-${name}-440.webp" alt="${alt}" width="440" height="440" loading="lazy" decoding="async"><figcaption>${caption}</figcaption></figure>`;
}

/** One game in the swap figure. The view shows 820 by 560 pixels of its 1152 by 672 picture. */
type Scene = {
  id: string;
  name: string;
  alt: string;
  left: number;
  top: number;
  columns: number[];
  rows: number[];
  size: number;
  symbols: string[][];
};

const scenes: Scene[] = [
  {
    id: "post-office",
    name: "Underwater post office",
    alt: "An underwater post office drawn with ink outlines. An octopus in a postal cap waits beside the reels.",
    left: 95,
    top: 60,
    columns: [366, 470.5, 577, 683, 788.5],
    rows: [222, 323, 424],
    size: 86,
    symbols: [["letter", "sack", "crab"], ["star", "cream", "pink"], ["bottle", "crab", "letter"], ["pink", "bottle", "star"], ["cream", "letter", "sack"]],
  },
  {
    id: "forge",
    name: "Dragon’s forge",
    alt: "A dragon’s forge at dusk, painted without outlines. A green dragon stands beside the reels, above a fire.",
    left: 115,
    top: 75,
    columns: [364, 469, 577, 682, 787],
    rows: [222, 330, 438],
    size: 88,
    symbols: [["helmet", "shield", "iron"], ["coin", "hammer", "egg"], ["shield", "helmet", "hammer"], ["copper", "iron", "coin"], ["egg", "coin", "helmet"]],
  },
];

function swapScene({ id, name, alt, left, top, columns, rows, size, symbols }: Scene) {
  const percent = (value: number, of: number) => `${Number((value / of * 100).toFixed(3))}%`;
  const cells = symbols.flatMap((column, x) => column.map((symbol, y) =>
    `<img class="symbol" data-cell="${x}-${y}" src="${pictures}/${symbol}.webp" alt="" width="184" height="184" loading="lazy" decoding="async" draggable="false" style="left:${percent(columns[x]! - size / 2 - left, 820)};top:${percent(rows[y]! - size / 2 - top, 560)};width:${percent(size, 820)}">`));
  return `<div class="scene" data-scene="${id}">
        <div class="backdrop"><img src="${pictures}/${id}-1152.webp" srcset="${pictures}/${id}-640.webp 640w, ${pictures}/${id}-1152.webp 1152w" sizes="(max-width: 699.98px) 140vw, 800px" alt="${alt}" width="1152" height="672" loading="lazy" decoding="async" style="left:${percent(-left, 820)};top:${percent(-top, 560)};width:${percent(1152, 820)}"></div>
        ${cells.join("\n        ")}
        <p class="tag"><b>${name}</b> <span data-state>All at home</span></p>
      </div>`;
}

const rounds = [
  {
    name: "goat",
    width: 818,
    height: 509,
    pick: "a",
    title: "A goat who makes cheese on a sunny mountain",
    scene: "The goat’s cheese game",
    verdict: "Our judge picked A. Soft, sunny colors, just like the meadow. B is the shiniest, and it came last. (Let’s not talk about the herbs in C.)",
  },
  {
    name: "keeper",
    width: 820,
    height: 520,
    pick: "c",
    title: "A badger who keeps a lighthouse in a storm",
    scene: "The lighthouse game",
    verdict: "Our judge picked C. No outlines, just like the scene. B had the better light, but its outlines gave it away. (The gaps are symbols that never turned up.)",
  },
  {
    name: "trader",
    width: 749,
    height: 520,
    pick: "a",
    title: "A fox who sells spices in the desert",
    scene: "The spice game",
    verdict: "Our judge picked A, but only just. Its light suits the desert. (And yes, the shoe is also a bag.)",
  },
];

function round({ name, width, height, pick, title, scene, verdict }: typeof rounds[number], index: number) {
  return `<section class="round" data-pick="${pick}"${index ? " hidden" : ""}>
        <h3 tabindex="-1"><span>Game ${index + 1} of ${rounds.length}</span> ${title}</h3>
        <div class="sets">
          ${["a", "b", "c"].map((set) => `<button type="button" data-set="${set}" aria-label="Pick set ${set.toUpperCase()}">${image(`${name}-${set}`, `${scene} with symbol set ${set.toUpperCase()}`, width, height, 480, three)}<b aria-hidden="true">${set.toUpperCase()}</b></button>`).join("\n          ")}
        </div>
        <p class="verdict" hidden>${verdict}</p>
      </section>`;
}

export function belongEntry() {
  return `<a class="entry" href="/${belongMetadata.path}">
      ${image("lost", "", 1152, 604, 640, "(max-width: 699.98px) calc(100vw - 70px), 560px", "eager")}
      <div>
        <p class="kicker">${date}</p>
        <h2>${headline}</h2>
        <p>${belongMetadata.description}</p>
      </div>
    </a>`;
}

export function belong(scenariaCard: string) {
  return `<main id="top">
<article class="post wrap">
  <div class="head">
    <p class="kicker"><a href="/blog">Blog</a> · ${date}</p>
    <h1>The star that didn’t&nbsp;belong</h1>
    <p class="lede">${belongMetadata.description}</p>
  </div>
  <figure class="visitor" id="visitor">
    <div class="view">${image("hero-board", "A dragon’s forge slot game at dusk, with helmets, shields, coins, hammers and dragon eggs on its reels", 1152, 672, 640, wide, "eager")}<img class="helmet" src="${pictures}/helmet.webp" alt="" width="184" height="184" decoding="async"><img class="star" src="${pictures}/star.webp" alt="A bright cartoon star in the middle of the reels" width="184" height="184" decoding="async"></div>
    <figcaption><span class="before">Fourteen of these live here. One is just visiting. <span class="mouse">Click the star to send it home.</span><span class="touch">Tap the star to send it home.</span></span><span class="after" hidden>There. The helmet has its seat back. <span class="mouse">Click it if you miss the star.</span><span class="touch">Tap it if you miss the star.</span></span></figcaption>
  </figure>

  <h2>What’s wrong with the star?</h2>
  <p>Nothing. It’s a lovely star.</p>
  <p>But it has thick ink outlines and flat, sunny color. Everything around it is painted in firelight, without an outline in sight. So it looks like a sticker somebody left on the game.</p>
  <p>Players may never say why a game looks cheap. They just feel it.</p>
  <p><a href="/scenaria">Scenaria</a> is our tool for making slot game art. It’s early in development, and this is us teaching it to feel it too.</p>

  <h2>Meet the neighbors</h2>
  <p>We had a lot to teach. Here’s a scene from Scenaria a few days ago:</p>
  <div class="shots s1">
    <figure>${image("early", "A painted forest behind a gray plastic-looking frame, with blocky pixel suns, moons and stars, a dark armored figure and a glowing tree on a wooden stand", 1152, 672, 640, wide)}<figcaption>A painted forest, pixel stars, a phone case, a soldier from the future, and a tree balancing the sun.</figcaption></figure>
  </div>
  <p>It’s a party where nobody knows anybody.</p>

  <h2>Some of them were toys</h2>
  <p>These were for a game about fireworks.</p>
  <div class="shots s1">
    <figure>${row("toys", "A red rocket, a yellow wheel, a blue cone, a green fountain, orange goggles and a purple jar, all like molded plastic")}<figcaption>A rocket, a wheel, some goggles. Ages three and up.</figcaption></figure>
  </div>
  <p>So we worked on wood, glass and metal, until you could almost smell the gunpowder.</p>
  <div class="shots s1">
    <figure>${row("things", "A wooden rocket, a wooden firework wheel, a round blue bomb, a green flask, leather goggles and a purple potion bottle")}<figcaption>Much better. Now you actually need the goggles.</figcaption></figure>
  </div>
  <p>Then we put them in their game.</p>
  <div class="shots s1">
    <figure>${image("badger", "Firework Badger, a snowy night game with a badger in a red scarf and shiny symbols on dark reels", 1152, 672, 640, wide)}<figcaption>Nice night. Nice symbols. Not quite the same party.</figcaption></figure>
  </div>
  <p>The snow is soft and blue. The symbols shine like they’re in a shop window. We’d made each one look good, and forgotten to ask where it was going to live.</p>

  <h2>So we held a blind test</h2>
  <p>Four new games. Three sets of symbols for each, made in three different ways. One judge, who only saw the letters A, B and C.</p>
  <p class="belong-interactive">Your turn. Which set belongs?</p>
  <figure class="toy" id="judge"><div class="view">
      ${rounds.map(round).join("\n      ")}
    </div>
    <figcaption><span class="hint"><span class="mouse">Click the set that fits its game best.</span><span class="touch">Tap the set that fits its game best.</span></span><span class="score"></span><button class="again" type="button" hidden>Next game</button></figcaption>
    <p class="sr" role="status"></p>
  </figure>
  <p>The shiniest set never won. Not once in four games.</p>
  <p>We asked a few AI judges as well. They put the shiny set first in two of the games.</p>
  <p class="punch">Taste is still a job for a&nbsp;<em>person</em>.</p>

  <h2>The winner with holes in it</h2>
  <p>The fourth game was a flat, papery beach. Here’s the set that took it:</p>
  <div class="shots s2">
    <figure>${image("beach-a", "A beach game where the symbols are torn squares with bits of the board still attached", 718, 521, 480)}<figcaption>The winner. We asked for the symbols, and it brought some of the wall along.</figcaption></figure>
    <figure>${image("beach-c", "The same beach game with glossy, detailed symbols", 718, 521, 480)}<figcaption>Not the winner. Whole, shiny, and from a different beach.</figcaption></figure>
  </div>
  <p>Yes, really. Look past the wreckage, and that ball and that hat are as flat and simple as the beach itself. The judge took a broken set that belonged over a perfect one that didn’t.</p>

  <h2>So what does “belong” mean?</h2>
  <p>We asked the judge.</p>
  <blockquote class="say"><p>“It needs to match the style, theme, and lighting of the overall scene. That means color contrast, stroke/outlines, depth vs flat feeling.”</p></blockquote>
  <p>Here’s one where it all comes together. The gold, the jade and the lotus sit in the same soft night as the pond:</p>
  <div class="shots s1 portrait">
    <figure>${image("koi", "Koi Lantern, a portrait game at night with fans, bells, jade coins and lotus flowers under a tiled roof, and a frog in a red robe below", 602, 1040, 400, "(max-width: 460px) calc(100vw - 40px), 400px")}<figcaption>Koi Lantern, one of our test games, in portrait.</figcaption></figure>
  </div>

  <h2>The outline trap</h2>
  <p>In one of those four games, a lighthouse in a storm, outlines had just cost a set the win. The easy fix would be to ban them.</p>
  <blockquote class="say"><p>“Note I’m not saying outlines are bad; if that’s the theme of the game, great. But if a game has a cartoon-outline look, so should the symbols.”</p></blockquote>
  <p>So that’s the rule now. A symbol gets outlines exactly when its game has them. The art decides, not a setting we picked last week.</p>

  <h2>Two games, two answers</h2>
  <p>Time to test it. We gave the next version of Scenaria two games that could hardly be less alike.</p>
  <div class="shots s2">
    <figure>${image("post-office", "An underwater post office with an octopus in a postal cap, a red mailbox and an empty golden board", 1152, 672, 640)}<figcaption>An underwater post office, run by an octopus.</figcaption></figure>
    <figure>${image("forge", "A dragon’s forge at dusk with a green dragon, a fire and an empty carved board", 1152, 672, 640)}<figcaption>A forge, run by a dragon.</figcaption></figure>
  </div>
  <p>Then it drew the symbols for each. Get up close, and you can see what it noticed:</p>
  <div class="shots s4">
    ${closeUp("octopus", "The octopus up close, with dark ink outlines", "Ink outlines here…")}
    ${closeUp("star", "The star up close, with a dark ink outline", "…so ink outlines here.")}
    ${closeUp("dragon", "The dragon up close, painted without outlines", "Only light and shadow here…")}
    ${closeUp("helmet", "A steel helmet up close, painted without outlines", "…so only light and shadow here.")}
  </div>

  <h2>Now let’s ruin it</h2>
  <p class="belong-interactive">Same symbols, wrong address:</p>
  <figure class="toy" id="swap"><div class="view">
      ${scenes.map(swapScene).join("\n      ")}
    </div>
    <figcaption><button class="pause" type="button" aria-label="Play the swap" hidden></button><span><span class="mouse">Click any symbol to make it trade places.</span><span class="touch">Tap any symbol to make it trade places.</span> Only the neighbors change.</span><button class="again" type="button" hidden>Swap them all</button></figcaption>
  </figure>
  <p>The helmets go muddy underwater. The seashells light up like fridge magnets in the forge. Then everybody goes home, and both games look finished again.</p>
  <blockquote class="say"><p>“Huge improvement from where we were 2-3 days ago!”</p></blockquote>
  <p>That was the judge again. See for yourself:</p>
  <div class="shots s2">
    <figure>${image("early", "The painted forest with the gray frame and the pixel stars", 1152, 672, 640)}<figcaption>A few days ago</figcaption></figure>
    <figure>${image("forge-home", "The dragon’s forge with helmets, shields, coins, hammers and dragon eggs on its reels", 1152, 672, 640)}<figcaption>Now</figcaption></figure>
  </div>

  <h2>What still isn’t done</h2>
  <p>Scenaria drew both scenes and every symbol in them. It doesn’t put the symbols on the reels yet, so we set these boards by hand.</p>
  <p>And not every symbol comes out right the first time. So we’re making that part easy: Scenaria draws a few versions, and you pick the ones you love.</p>

  <h2>The short version</h2>
  <p>Don’t ask if a symbol looks good. Ask if it looks good <em>here</em>.</p>

  <h2>Symbols that fit your game</h2>
  <p>That’s what we’re building into Scenaria. Bring a cartoon, and get cartoon symbols. Bring a moody painting, and get symbols that grew up in it. You choose the look, and everything on the reels follows.</p>
  <p>Scenaria is in private early access, and this part is on its way. Request an invite to follow along.</p>
  <p class="ask"><a class="btn go" href="/scenaria#access">Request an invite</a></p>
  ${scenariaCard}
  <figure class="finale">${image("home", "The underwater post office with stars, letters, seashells, crabs and mail sacks on its reels", 1152, 672, 640, "(max-width: 1192px) calc(100vw - 40px), 1152px")}<figcaption>The star got home safely.</figcaption></figure>
  <p class="about">Scenaria is a hobby project in early development, and not everything shown here is in it yet. The pictures were made with image models.</p>
</article>
</main>
<script src="/belong.js" type="module"></script>`;
}
