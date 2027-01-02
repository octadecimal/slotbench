import { bars, coins, masquerade, picker } from "./gold-figures.ts";

const headline = "We asked for a gold bar. We got a mint.";
const date = '<time datetime="2026-12-30">December 30, 2026</time>';
const pictures = "/blog/gold";

function detail(file: string, alt: string) {
  const size = file === "coin-1" ? 288 : 300;
  return `<img src="${pictures}/${file}.webp" alt="${alt}" width="${size}" height="${size}" loading="lazy">`;
}

export const goldMetadata = {
  path: "blog/we-asked-for-gold",
  title: `${headline} | Slotbench`,
  description: "We’re building Slotbench for the day you can type “A gold vault beneath a Venetian palace” and the next button you press is Spin.",
  image: `${pictures}/share.jpg`,
  imageAlt: "Silver masks and red roses on gilded reels in a Venetian square at night",
};

export function goldEntry() {
  return `<a class="entry" href="/${goldMetadata.path}">
      <img src="${goldMetadata.image}" alt="" width="1200" height="630">
      <div>
        <p class="kicker">${date}</p>
        <h2>${headline}</h2>
        <p>${goldMetadata.description}</p>
      </div>
    </a>`;
}

export function gold(scenariaCard: string) {
  return `<main id="top">
<link rel="stylesheet" href="/gold.css">
<article class="post wrap">
  <div class="head">
    <p class="kicker"><a href="/blog">Blog</a> · ${date}</p>
    <h1>${headline.replace("a mint.", "a&nbsp;mint.")}</h1>
    <p class="lede">${goldMetadata.description}</p>
  </div>
  <p>Unless, of course, you have a few notes for the artist.</p>
  <p>In <a href="/scenaria">Scenaria</a>, the art studio in Slotbench, generative AI can take that one line and dream up the whole scene, right down to the symbols on the reels.</p>
  <p>Maybe you love it just as it is.</p>
  <p>Or maybe you’d like the vault lit by a single torch. A little lower, so the light catches the gold.</p>
  <p>Now you’re the art director.</p>

  <h2>We wanted a bar of gold</h2>
  <p>We loved how the gold caught the light. It’s <a href="/blog/the-star-that-didnt-belong">one of those little details</a> that make a game feel premium. Our one note was about the shape.</p>
  <p>We wanted the sort of gold you stack in a vault. Here are six tries, straight from our tests.</p>
  ${coins()}
  <p>We typed <strong>gold ingot</strong>.</p>
  <p>On the first try we got a lovely coin with an S on it. On the second try we lost the S. By the fourth it was back.</p>
  <p>Six tries. Still no corners.</p>
  <p>So what would you say if you were standing beside the artist?</p>
  <p>“A bit longer. Flat on top. The sides slope out.”</p>

  <h2>That’s why there’s a little box in Scenaria</h2>
  <p>Scenaria can suggest six symbols to go with your scene. You can also give it a name of your own. Here’s the one that gave us trouble.</p>
  <div class="shots gold-field">
    <figure>
      <picture><source media="(max-width: 599px)" srcset="${pictures}/name-phone.webp" width="792" height="120"><img src="${pictures}/name.webp" alt="Gold ingot in Scenaria’s first symbol field, with a + Shape button beside it" width="1320" height="96" loading="lazy"></picture>
      <figcaption>The AI gets “Gold ingot”.</figcaption>
    </figure>
  </div>
  <p>Most of the time that’s plenty. When you have a particular shape in mind, tap <strong>+ Shape</strong> and finish the sentence.</p>
  <div class="shots gold-field">
    <figure>
      <picture><source media="(max-width: 599px)" srcset="${pictures}/field-phone.webp" width="792" height="312"><img src="${pictures}/field.webp" alt="Gold ingot with a long block with sloping sides entered under shaped like" width="1320" height="172" loading="lazy"></picture>
      <figcaption>Now the AI gets “Gold ingot shaped like a long block with sloping sides”.</figcaption>
    </figure>
  </div>
  <p>Scenaria can suggest a shape, too. Keep it, change it or take it out. On your list the symbol is still called “Gold ingot”.</p>
  <p>Here’s what those six extra words did. We went back to try number two and gave the AI exactly the same start.</p>
  ${bars()}
  <p>There’s our bar. And where the yellow egg used to be, a spare.</p>
  <p>Which left us with a small decision.</p>
  <div class="shots tall">
    <figure>${detail("bar", "The first gold bar with sloping sides")}<figcaption>The one we asked for.</figcaption></figure>
    <figure>${detail("coin-1", "The first gold coin, stamped with an S")}<figcaption>The one with our initial on it.</figcaption></figure>
  </div>
  <p>We’d keep both. Three coins win a little. Three bars win a lot.</p>
  <p>That’s one of our favorite things about generative AI. Sometimes it paints something so good you change the game to make room for it.</p>

  <h2>Upstairs at the masquerade</h2>
  <p>Here’s another way a perfectly good name can get you into trouble.</p>
  <p>In an early test for <em>Midnight Masquerade</em>, we wanted a silver fan. The kind you might hide a smile behind at a masked ball in Venice.</p>
  <div class="shots gold-fans">
    <figure><img src="${pictures}/desk-25.webp" alt="A silver electric fan on a stand" width="500" height="500" loading="lazy"><figcaption>Quite a breeze.</figcaption></figure>
    <figure>${detail("fan-1", "An open silver folding fan with pleated leaves")}<figcaption>Rather easier to fit in a handbag.</figcaption></figure>
  </div>
  <p>Both are silver. Both are fans. We got them on different runs, well before we built the little box.</p>
  <p>Today we’d put “a pleated half circle with a short handle” in it.</p>

  <h2>How much do those few words buy you?</h2>
  <p>We ran a small blind test across two games. Six pairs of sheets, each pair with the same start. On the second sheet we added shape words to three tricky names.</p>
  <p>We mixed up the sheets and asked an AI to find the six things on each list. It knew what we were looking for. It didn’t know which sheets had the hints.</p>
  <p>It spotted <strong>6 out of 18</strong> tricky symbols from names alone. With shapes, <strong>16 out of 18</strong>. The clear names went from 17 out of 18 to 18 out of 18.</p>
  <p>The sheet with the extra words won all six times.</p>

  <h2>Now for the part we like best</h2>
  <p>We know what kind of fan we want. But should the mask be gold or silver? And how does the silver look next to that red rose?</p>
  <p>In Scenaria, press <strong>Paint three sets</strong> and try each set on your reels. You can also take just one symbol from another set.</p>
  <p class="punch">Change the mask. <em>Keep the rose.</em></p>
  <p>We put together three sets from our masquerade tests. For this demo we tinted the fans blue, the pearls green and the glasses turquoise. That leaves red all to the rose.</p>
  <p>Pick a symbol, then try its three versions on the reels.</p>
  <div class="gold-studio">
    ${picker()}
    ${masquerade()}
  </div>
  <p>We’d go with the silver mask and the red rose. There’s enough gold on that frame to pay for the party.</p>
  <p>Three choices for each of six symbols. That’s <strong>729 combinations</strong> without generating another picture.</p>
  <p>Still haven’t found the right mask? In Scenaria, open it in the set you’ve mixed, describe its shape and press <strong>Try this one again</strong>. The other five stay put.</p>

  <p>That’s the freedom we want you to have with Scenaria. You might have one sentence in mind for the whole game. Or you might know exactly how the light should fall on a single pearl.</p>
  <p>Scenaria is in development. Leave your email to hear when it opens.</p>
  <p class="ask"><a class="btn go" href="/scenaria#access">Tell me when it opens</a></p>
  ${scenariaCard}
  <p class="about">Scenaria is a hobby project in early development. The symbols are from our tests. We built the interactive preview on this page with artwork from Scenaria.</p>
</article>
</main>
<script src="/gold.js" type="module"></script>`;
}
