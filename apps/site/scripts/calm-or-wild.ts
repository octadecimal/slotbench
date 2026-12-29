const pictures = "/blog/calm-or-wild";
const two = "(max-width: 699.98px) calc(100vw - 40px), 512px";
const headline = "Same 96%, very different night";
const date = '<time datetime="2026-12-29">December 29, 2026</time>';

export const calmOrWildMetadata = {
  path: "blog/same-96-percent-very-different-night",
  title: `${headline} | Slotbench`,
  description: "Two slot games pay back the same share of the money. We gave each one 50 players with $100, and their nights could hardly be less alike. This is us making both in Emotiona, told mostly in pictures.",
  image: `${pictures}/share.jpg`,
  imageAlt: "Little players on balloons at night. On the left they float together over a sleepy slot machine. On the right most sit on the grass beside a wild one, and one has reached the moon.",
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

export function calmOrWildEntry() {
  return `<a class="entry" href="/${calmOrWildMetadata.path}">
      ${image("night", "", 1152, 607, 640, "(max-width: 699.98px) calc(100vw - 70px), 560px", "eager")}
      <div>
        <p class="kicker">${date}</p>
        <h2>${headline}</h2>
        <p>${calmOrWildMetadata.description}</p>
      </div>
    </a>`;
}

const games = [
  { mood: "calm", name: "The calm one", hits: 44, sevens: 100, coins: [11, 23, 56, 4, 2], note: "Nearly all of it comes back in prizes under $20." },
  { mood: "wild", name: "The wild one", hits: 16, sevens: 750, coins: [2, 17, 9, 18, 50], note: "Just over half of it hides in prizes only 1 spin in 476 wins." },
] as const;

const prizes = ["under $1", "$1 to $5", "$5 to $20", "$20 to $100", "$100+"];

const sky = ({ mood, name }: typeof games[number]) => `<section class="${mood}">
        <p class="who"><b>${name}</b> <span>96% comes back</span></p>
        <canvas role="img" aria-label="${name}: 50 players with $100 each, floating higher the more money they have."></canvas>
        <p class="tally"><span><b data-playing>50</b> of 50 still playing</span> <span>Best: <b data-best>$100</b></span></p>
      </section>`;

const twin = ({ mood, name, hits, sevens }: typeof games[number]) => `<li class="${mood}">
        <img src="${pictures}/${mood}-440.webp" alt="" width="440" height="440" loading="lazy" decoding="async">
        <h3>${name}</h3>
        <dl><div><dt>Return</dt><dd>96%</dd></div><div><dt>Wins</dt><dd>${hits} spins in 100</dd></div><div><dt>Five sevens</dt><dd>${sevens}× your bet</dd></div></dl>
      </li>`;

const purse = ({ mood, name, coins, note }: typeof games[number]) => `<div class="${mood}">
        <h3>${name}</h3>
        <ol>${coins.map((count, index) => `<li><span class="pile" aria-hidden="true">${"<i></i>".repeat(count)}</span><b>$${count}</b><span>${prizes[index]}</span></li>`).join("")}</ol>
        <p>${note}</p>
      </div>`;

const strip = (letter: string) => `<button type="button" aria-label="Game ${letter} is the wild one"><span class="game-name"><b>Game ${letter}</b> <span data-name></span></span><span class="spins" aria-hidden="true">${"<i></i>".repeat(40)}</span></button>`;

export function calmOrWild(emotionaCard: string) {
  return `<main id="top">
<link rel="stylesheet" href="/calm-or-wild.css">
<article class="post wrap">
  <div class="head">
    <p class="kicker"><a href="/blog">Blog</a> · ${date}</p>
    <h1>Same 96%, very different&nbsp;night</h1>
    <p class="lede">${calmOrWildMetadata.description}</p>
  </div>
  <noscript><div class="shots s1"><figure>${image("night", calmOrWildMetadata.imageAlt, 1152, 607, 640)}</figure></div></noscript>
  <figure class="toy" id="nights"><div class="view">
      ${games.map(sky).join("\n      ")}
    </div>
    <figcaption><button class="pause" type="button" aria-label="Play the night" hidden></button><span>The higher the balloon, the more money. <span class="mouse">Point at a player to follow them.</span><span class="touch">Tap a player to follow them.</span> Real games, pretend money, $1 a spin.</span><button class="again" type="button">Another night</button></figcaption>
  </figure>

  <h2>Which one would you play?</h2>
  <p>On paper, it doesn’t matter. Both games have a <strong>return</strong> of 96%: of every $100 people bet, $96 comes back over time. Same number on the box.</p>
  <figure class="graphic twins">
    <ul>
      ${games.map(twin).join("\n      ")}
    </ul>
    <figcaption>Twins, according to the first line.</figcaption>
  </figure>
  <p>Then the evening starts. After 300 spins, some players can’t afford another one, so they sit down on the grass. In the calm crowd of 50, that’s usually one person at most. In the wild crowd, it’s 33 on an average night.</p>
  <p>And about three of the wild ones are up there with $500 or more, having the night of their lives.</p>
  <p>Every night up there is a fresh one. We don’t pick the good ones, so yours will be a little different.</p>

  <h2>Where the money hides</h2>
  <p>Here’s the $96 that comes back from every $100, sorted by the size of the prize it came in.</p>
  <figure class="graphic purses">
      ${games.map(purse).join("\n      ")}
    <figcaption>One coin is $1. Prizes are for a $1 spin, and each pile is rounded to whole coins.</figcaption>
  </figure>
  <p>The calm game pays in snacks. The wild one mostly pays nothing, and now and then a whole wedding cake. (No cake is ever due. Every spin starts fresh.)</p>
  <p>The word for this is <strong>volatility</strong>: how far the results swing around the average.</p>

  <h2>Same fruit, two moods</h2>
  <p>Both games began as Orchard Lines, a starter game you may have met in <a href="/blog/how-to-breed-a-slot-game">How to breed a slot game</a>. That time we wanted one good game. This time we wanted two that disagree about everything except the 96%.</p>
  <p>In <a href="/emotiona">Emotiona</a>, you say so up front. Pick a return, then pick how wild it should be. That also sets the <strong>hit rate</strong>, which is how often a spin wins anything.</p>
  <div class="shots s2">
    <figure>${image("plan-calm", "Emotiona with Low volatility selected: planned RTP 96 percent, hit rate 44 percent, volatility 2.65 times the bet", 1208, 428, 640)}<figcaption>“Low, please.”</figcaption></figure>
    <figure>${image("plan-wild", "Emotiona with Extreme volatility selected: planned RTP 96 percent, hit rate 16 percent, volatility 13.34 times the bet", 1208, 428, 640)}<figcaption>“Extreme, please.” The 96% doesn’t move. (RTP is the industry’s name for the return.)</figcaption></figure>
  </div>
  <p>Then you ask for a game to match, and Emotiona works out the reels and the prizes.</p>
  <div class="shots s2">
    <figure>${image("pays-calm", "The calm game’s prizes in Emotiona, from 0.5 times the bet for three cherries to 100 times for five bells, stars, diamonds or sevens", 1192, 546, 640)}<figcaption>The calm one. Three cherries hand back half your bet. Five sevens pay 100 times it.</figcaption></figure>
    <figure>${image("pays-wild", "The wild game’s prizes in Emotiona, from 0.2 times the bet for three cherries to 750 times for five sevens", 1192, 546, 640)}<figcaption>The wild one. Three cherries hand back a fifth of your bet. Five sevens pay 750 times it.</figcaption></figure>
  </div>

  <p>The calm game took a few tries. First it hit its numbers by throwing the sevens off two of the reels, so nobody could win them. We locked a seven on every reel, and it hid the diamonds. We locked those, and it hid the stars. Now one of each is locked, and every prize can be won.</p>
  <p>The wild one behaved perfectly. Of course it did.</p>

  <h2>Did it work?</h2>
  <div class="shots s2">
    <figure>${image("match-calm", "Emotiona’s check of the calm game: return 96.00 percent, hit rate 43.73 percent, volatility 2.67 times the bet", 1236, 242, 640)}<figcaption>The calm one.</figcaption></figure>
    <figure>${image("match-wild", "Emotiona’s check of the wild game: return 96.00 percent, hit rate 15.38 percent, volatility 13.60 times the bet", 1236, 242, 640)}<figcaption>The wild one. Same return, five times the swing.</figcaption></figure>
  </div>
  <p>The hit rate and the volatility there come from 8,192 test spins. So we checked them ourselves, on every one of the 100,000 ways the reels can stop:</p>
  <figure class="graphic counted">
    <table>
      <thead><tr><td></td><th scope="col">Return</th><th scope="col">Hit rate</th><th scope="col">Volatility</th></tr></thead>
      <tbody><tr class="calm"><th scope="row">Calm</th><td>95.996%</td><td>43.9%</td><td>2.6×</td></tr><tr class="wild"><th scope="row">Wild</th><td>96.003%</td><td>16.4%</td><td>13.6×</td></tr></tbody>
    </table>
    <figcaption>Out of every $100 bet, the two games are less than a penny apart.</figcaption>
  </figure>

  <h2>No names this time</h2>
  <p class="mood-interactive">Same two games, 40 spins each. Which one is wild?</p>
  <figure class="toy" id="guess"><div class="view">
      ${strip("A")}
      ${strip("B")}
    </div>
    <figcaption><button class="pause" type="button" aria-label="Play the guessing game" hidden></button><span data-says><span class="mouse">Click the wild one.</span><span class="touch">Tap the wild one.</span> Each square is a spin, and a coin shows what it won, to the nearest dollar. Small coins are under $1.</span><button class="again" type="button" hidden>Deal again</button></figcaption>
    <p class="sr" role="status"></p>
  </figure>
  <p>Less than a penny apart, and you can tell them apart in seconds. That’s exactly what we wanted.</p>

  <h2>The short version</h2>
  <p>The return says how much comes back. The volatility says what kind of night it’ll be.</p>

  <h2>Pick your night</h2>
  <p>A cozy game for a quiet evening, or a wild one with a prize people talk about for years? In Emotiona, that’s the first thing you choose, not something you find out at the end. Set the return, pick the mood, lock the parts you love (or the ones it keeps hiding), and watch it find the math.</p>
  <p>Emotiona is available today, in private early access. Request an invite to try it.</p>
  <p class="ask"><a class="btn go" href="/emotiona#access">Request an invite</a></p>
  ${emotionaCard}
  <figure class="finale">${image("night", calmOrWildMetadata.imageAlt, 1728, 910, 1152, "(max-width: 1192px) calc(100vw - 40px), 1152px")}<figcaption>Good night, everybody. Somebody please fetch the one on the moon.</figcaption></figure>
  <p class="about">Emotiona is a hobby project in early development. Both games were made in it, and the crowds play their real reels and prizes. The money is pretend. In the long run, both games keep about $4 of every $100 bet, whatever kind of night it is.</p>
</article>
</main>
<script src="/calm-or-wild.js" type="module"></script>`;
}
