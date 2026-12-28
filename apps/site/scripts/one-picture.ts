const pictures = "/blog/one-picture";
const twoColumns = "(max-width: 699.98px) calc(100vw - 40px), 512px";
const threeColumns = "(max-width: 699.98px) calc(100vw - 40px), 336px";
const fourColumns = "(max-width: 699.98px) calc(50vw - 25px), 244px";
const headline = "One picture in, one slot game out";
const date = '<time datetime="2026-12-27">December 27, 2026</time>';

export const onePictureMetadata = {
  path: "blog/one-picture-one-slot-game",
  title: `${headline} | Slotbench`,
  description: "Two days, eight games and some strange failures, including a man with a furnace for a stomach. This is us figuring out Scenaria, told mostly in pictures.",
  image: `${pictures}/share.jpg`,
  imageAlt: "A wild west slot game built from one generated picture",
};

function image(
  name: string,
  alt: string,
  width: number,
  height: number,
  small?: number,
  sizes = twoColumns,
  loading: "lazy" | "eager" = "lazy",
) {
  const base = `${pictures}/${name}`;
  const src = `${base}-${width}.webp`;
  const responsive = small
    ? ` srcset="${base}-${small}.webp ${small}w, ${src} ${width}w" sizes="${sizes}"`
    : "";
  const lazy = loading === "lazy" ? ' loading="lazy"' : "";
  return `<img src="${src}"${responsive} alt="${alt}" width="${width}" height="${height}"${lazy} decoding="async">`;
}

export function onePictureEntry() {
  return `<a class="entry" href="/${onePictureMetadata.path}">
      ${image("game-west", "", 1152, 604, 640, "(max-width: 699.98px) calc(100vw - 70px), 560px", "eager")}
      <div>
        <p class="kicker">${date}</p>
        <h2>${headline}</h2>
        <p>${onePictureMetadata.description}</p>
      </div>
    </a>`;
}

export function onePicture(scenariaCard: string) {
  return `<main id="top">
<article class="post wrap">
  <div class="head">
    <p class="kicker"><a href="/blog">Blog</a> · ${date}</p>
    <h1>One picture in, one slot&nbsp;game&nbsp;out</h1>
    <p class="lede">${onePictureMetadata.description}</p>
  </div>
  <div class="shots s2">
    <figure>${image("game-west", "Wild west slot game with a five by three board", 1152, 604, 640, twoColumns, "eager")}<figcaption>Wild west</figcaption></figure>
    <figure>${image("game-deepsea", "Deep sea slot game with a five by three board", 1152, 604, 640, twoColumns, "eager")}<figcaption>Deep sea</figcaption></figure>
    <figure>${image("game-masq", "Masquerade slot game with a five by three board", 1152, 604, 640)}<figcaption>Masquerade</figcaption></figure>
    <figure>${image("game-egypt", "Egyptian tomb slot game with a five by three board", 1152, 604, 640)}<figcaption>Egyptian tomb</figcaption></figure>
    <figure>${image("game-forge", "Forge slot game with a five by three board", 1152, 604, 640)}<figcaption>Forge</figcaption></figure>
    <figure>${image("game-fairy", "Fairy forest slot game with a five by three board", 1152, 604, 640)}<figcaption>Fairy forest</figcaption></figure>
    <p class="note">Six of the eight games. Each one began as a single generated picture.</p>
  </div>
  <h2>The question</h2>
  <p>An image model can paint a slot game that looks finished. But it’s one flat painting. A real game needs parts: a background, a frame, characters, and symbols that can spin.</p>
  <p>So could we take the painting apart, put it back together, and still have it look that good?</p>
  <p>That’s the question behind <a href="/scenaria">Scenaria</a>, our tool for making slot game art. It’s early in development, and this is us working out how it should work.</p>
  <h2>First try: “a total failure”</h2>
  <p>We lined up every step, ran them all, and only looked at the end.</p>
  <div class="shots s2">
    <figure>${image("orchard-before", "A bright cartoon orchard with a fox beside a pale wooden board", 1152, 672, 640)}<figcaption>The painting</figcaption></figure>
    <figure>${image("orchard-after", "The same orchard with a black panel over the board, symbols cut in half and a misspelled logo", 1152, 672, 640)}<figcaption>Our game</figcaption></figure>
    <p class="note">A black panel on the board, symbols cut in half, and a logo for Candy “Orcard”.</p>
  </div>
  <p>It wasn’t just the fox. All three of our first games looked like ransom notes.</p>
  <div class="shots s2">
    <figure>${image("bad-forge", "A dark forge with a flat grey board, mismatched toy-like symbols and a statue whose hat floats beside its head", 1152, 672, 640)}<figcaption>Plastic-looking symbols on a grey slab. The statue’s hat has come off.</figcaption></figure>
    <figure>${image("bad-masq", "A masquerade scene with a misspelled logo, mismatched symbols and a clock in a visible rectangle", 1152, 672, 640)}<figcaption>“Midniight” Masquerade. The clock brought its own wall, and nobody knows why it says 2013.</figcaption></figure>
  </div>
  <p>“A total failure” was the verdict, and it was fair. The lesson was dull but useful: look at every piece before you use it.</p>
  <h2>Repainting loses the magic</h2>
  <p>We tried asking for the same parts again, on a plain background. The parts came back. The look didn’t.</p>
  <div class="shots s3">
    <figure>${image("repaint-forge", "A dark figure with an open furnace door in its stomach, beside a stone frame and a tower", 760, 443, 480, threeColumns)}<figcaption>The forge came back with a man who has a furnace for a stomach.</figcaption></figure>
    <figure>${image("repaint-fairy", "A pale, washed-out mushroom, fairy and board on grey", 760, 443, 480, threeColumns)}<figcaption>The fairy forest lost its color.</figcaption></figure>
    <figure>${image("repaint-egypt", "Two pharaoh statues and an obelisk beside a plain brown box", 760, 443, 480, threeColumns)}<figcaption>The carved Egyptian frame became a cardboard box.</figcaption></figure>
  </div>
  <h2>Breakthrough one: stop repainting</h2>
  <p>So we stopped asking for new parts and lifted out the ones we already had. To test it, we took a picture apart and put it straight back together.</p>
  <div class="shots s2">
    <figure>${image("forge-before", "A dark forge with a statue, a stone board and a tower", 1152, 672, 640)}<figcaption>Before</figcaption></figure>
    <figure>${image("forge-after", "Nearly the same forge, rebuilt from its parts", 1152, 672, 640)}<figcaption>Taken apart and rebuilt</figcaption></figure>
    <p class="note">“Almost perfect.” The gibberish sign was there from the start.</p>
  </div>
  <p>That gave us the rule for everything after it. What keeps the painting’s own pixels looks premium. What gets repainted looks cheap.</p>
  <div class="shots parts">
    <figure class="whole">${image("arctic", "An arctic scene with a penguin, an icy board and a sled", 1152, 672, 640)}<figcaption>One picture…</figcaption></figure>
    <figure class="pieces"><div class="bits">
      <figure>${image("arctic-scene", "The empty snow scene", 760, 443, 480, "(max-width: 699.98px) 45vw, 250px")}</figure>
      <figure class="cut">${image("arctic-board", "The icy board on its own", 784, 439, 480, "(max-width: 699.98px) 45vw, 250px")}</figure>
      <figure class="cut">${image("arctic-penguin", "The penguin on its own", 164, 196)}</figure>
      <figure class="cut">${image("arctic-sled", "The sled on its own", 215, 202)}</figure>
    </div><figcaption>…in pieces: scene, board, penguin, sled.</figcaption></figure>
  </div>
  <p>It even works when somebody stands in the way.</p>
  <div class="shots s2">
    <figure>${image("lady", "A masked woman in a dark gown standing in front of a golden frame", 762, 443, 640)}</figure>
    <figure>${image("lady-gone", "The same scene without the woman, the golden frame whole", 762, 443, 640)}</figure>
    <p class="note">Lift her out, and the frame behind her is whole again.</p>
  </div>
  <h2>Breakthrough two: the symbols were already there</h2>
  <p>At first we painted the symbols separately. They were crisp, but they looked like they came from another game. The ones in the painting already had the right light on them, so we lifted those too.</p>
  <div class="shots s2">
    <figure>${image("symbols-painted", "Grey pickaxes, a coin and lanterns on a dark forge board", 920, 560, 640)}<figcaption>Painted separately</figcaption></figure>
    <figure>${image("symbols-lifted", "Tools and coals glowing orange on the same board", 920, 560, 640)}<figcaption>Lifted from the painting</figcaption></figure>
    <p class="note">In the lifted set, everything glows with the same fire.</p>
  </div>
  <h2>Breakthrough three: so were the shadows</h2>
  <p>Our first shadows were dark ovals under everybody’s feet. “Pretty mid,” said the review. The painting had real ones, so we took those.</p>
  <div class="shots s2 tall">
    <figure>${image("shadow-rule", "A cowboy in a long coat with a soft dark oval under his boots", 285, 190)}<figcaption>Our oval</figcaption></figure>
    <figure>${image("shadow-real", "The same cowboy with a shadow from the painting", 285, 190)}<figcaption>The painting’s own shadow</figcaption></figure>
  </div>
  <h2>What really makes it feel premium: one light, one air</h2>
  <p>Look past the symbols for a moment. The same moonlight falls on the stone, the ground and the ghost. Mist softens the far trees and leaves the near ones sharp. Everything stands in the same air.</p>
  <div class="shots s1">
    <figure>${image("air-graveyard", "A misty graveyard slot game in teal moonlight, with a ghost and a glowing pumpkin", 1152, 672, 640, "(max-width: 1120px) calc(100vw - 40px), 1024px")}</figure>
    <p class="note">The graveyard, one of the other two games.</p>
  </div>
  <p>That’s hard to fake. Parts from different places each bring their own light, and you feel it even if you can’t say why. Here’s what happened when we put daytime pieces into a night scene.</p>
  <div class="shots s2">
    <figure>${image("fox-day", "A brightly lit fox and candy board pasted into a purple night scene", 1152, 672, 640)}<figcaption>It’s midnight, but not for the fox.</figcaption></figure>
    <figure>${image("fox-grey", "The same scene with the fox and the board dimmed to a dull grey", 1152, 672, 640)}<figcaption>So we dimmed them to match. Now they just look unwell.</figcaption></figure>
  </div>
  <p>The better scenes were painted in one go, so the glow and the haze already agree. Our job was mostly not to spoil it.</p>
  <div class="shots s3">
    <figure>${image("air-sea", "Shafts of light falling through teal water past the corner of the frame", 462, 340)}<figcaption>Light sinks through the water and fades into the deep.</figcaption></figure>
    <figure>${image("air-forge", "A furnace glowing beside the board and warming the stone around it", 462, 340)}<figcaption>The fire warms the stone all around it.</figcaption></figure>
    <figure>${image("air-street", "Street lamps glowing in the dusk behind a golden clock", 462, 340)}<figcaption>Lamps glow through the dusk, and passers-by melt into it.</figcaption></figure>
  </div>
  <h2>One picture, start to finish</h2>
  <div class="shots s3">
    <figure>${image("west-1", "A wild west street with a cowboy, a wooden board and crates", 1152, 672, 640, threeColumns)}<figcaption>The painting</figcaption></figure>
    <figure>${image("west-2", "The same street, empty", 1152, 672, 640, threeColumns)}<figcaption>Everything lifted out</figcaption></figure>
    <figure>${image("west-3", "The street rebuilt as a game with more kinds of symbol", 1152, 672, 640, threeColumns)}<figcaption>Rebuilt, with more symbols</figcaption></figure>
    <p class="note">Look closely at the empty street. The cowboy left his gun behind.</p>
  </div>
  <p>Once a game holds together, it can change mood too. Here is a bonus round for the deep sea. The light changes across the whole scene at once.</p>
  <div class="shots s2">
    <figure>${image("bonus-base", "A teal deep sea game with a purple octopus", 1152, 672, 640)}<figcaption>Base game</figcaption></figure>
    <figure>${image("bonus", "The same deep sea scene in dark gold light", 1152, 672, 640)}<figcaption>Bonus round</figcaption></figure>
  </div>
  <h2>Go on, take it apart</h2>
  <p>This isn’t a flat picture any more. Every piece is its own layer, and there’s a whole street behind them.</p>
  <figure class="play">
    <div class="stage" data-play="west">${image("west-3", "The wild west game coming apart into a board, symbols, a cowboy and crates, with a complete empty street behind them", 1152, 672, 640, "(max-width: 1120px) calc(100vw - 40px), 1024px")}</div>
    <figcaption><span class="mouse">Move your mouse across it.</span><span class="touch">Slide a finger across it.</span> Left is the finished game, right is just the street.</figcaption>
  </figure>
  <p>The frame can have real holes in it, too. In this fairground, which we made after the first eight games, the reels turn behind the tent.</p>
  <figure class="play">
    <div class="stage" data-play="fair">${image("play/fair-still", "A fairground game with symbols turning on reels behind a striped tent, between a ringmaster and a popcorn cart", 1152, 672, 640, "(max-width: 1120px) calc(100vw - 40px), 1024px")}</div>
    <figcaption><span class="mouse">Point at the reels, the tent, the ringmaster or the popcorn.</span><span class="touch">Tap the reels, the tent, the ringmaster or the popcorn.</span> The lights were tied to the tent, so without it they hang from nothing.</figcaption>
  </figure>
  <h2>Our favorite failures</h2>
  <div class="shots s2">
    <figure>${image("eggs", "A volcanic valley with a giant stone egg on each side of the board", 1152, 672, 640)}<figcaption>We asked, firmly, for a baby triceratops and an egg. We got two eggs. Give it time.</figcaption></figure>
    <figure>${image("fruit-machine", "A gold slot machine cabinet with a lever, a bell and coins", 1152, 672, 640)}<figcaption>We asked for a fruit machine theme. We got a fruit machine.</figcaption></figure>
    <figure>${image("safari-before", "A sunset safari board full of glowing symbols", 1152, 672, 640)}<figcaption>We asked for stray letters and numbers to be removed…</figcaption></figure>
    <figure>${image("safari-after", "The same safari board, completely empty", 1152, 672, 640)}<figcaption>…and it removed everything.</figcaption></figure>
  </div>
  <h2>What still isn’t good</h2>
  <p><strong>Tall screens.</strong> Even with posts, the board can look like it’s hanging in the air. The characters look small on all that floor.</p>
  <div class="shots s2 tall">
    <figure>${image("tall-west", "An upright wild west game with a small cowboy below the board", 672, 1152, 400, "(max-width: 699.98px) 45vw, 330px")}</figure>
    <figure>${image("tall-masq", "An upright masquerade game with a small masked woman and a clock below the board", 672, 1152, 400, "(max-width: 699.98px) 45vw, 330px")}</figure>
  </div>
  <p><strong>Small symbols.</strong> If a symbol was tiny in the painting, it goes soft when we enlarge it.</p>
  <p><strong>Luck.</strong> About seven paintings in ten are usable. We make four, and a person picks one. Some batches are worse than others:</p>
  <div class="shots s4">
    <figure>${image("pick-1", "A red velvet stage with a full board of fruit symbols", 640, 373, 400, fourColumns)}<figcaption>Yes</figcaption></figure>
    <figure>${image("pick-2", "A stage with an empty board", 640, 373, 400, fourColumns)}<figcaption>No symbols</figcaption></figure>
    <figure>${image("pick-3", "A stage with a dim, barely visible board", 640, 373, 400, fourColumns)}<figcaption>Lights off</figcaption></figure>
    <figure>${image("pick-4", "A stage with no board", 640, 373, 400, fourColumns)}<figcaption>No board</figcaption></figure>
  </div>
  <p>And a small confession: two of the six games at the top have thin black bars along their edges. We trimmed all six pictures to hide them.</p>
  <h2>The short version</h2>
  <p>If the painting already has it, take it from the painting.</p>
  <p>There’s a recipe behind all this, and we’re keeping that part to ourselves.</p>
  <h2>This is what Scenaria will be</h2>
  <p>You start with one picture you love. Scenaria turns it into a game scene you can take apart and change, and it still looks like that picture. The games on this page are the kind of results we expect from it.</p>
  <p>Scenaria’s source code is public, and it’s free for noncommercial use.</p>
  ${scenariaCard}
  <figure class="finale">${image("finale", "A moonlit fairy forest slot game with glowing mushrooms, crystals, acorns and a fairy sitting on a toadstool", 1152, 604, 640, "(max-width: 1192px) calc(100vw - 40px), 1152px")}<figcaption>And our favorite of the eight: the fairy forest.</figcaption></figure>
  <p class="about">Scenaria is a hobby project in early development, and not everything shown here is in it yet. The pictures were made with image models.</p>
</article>
<script src="/blog.js" type="module"></script>
</main>`;
}
