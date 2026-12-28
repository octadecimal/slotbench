const pictures = "/blog/breed";
const wide = "(max-width: 1120px) calc(100vw - 40px), 1024px";
const two = "(max-width: 699.98px) calc(100vw - 40px), 512px";
const headline = "How to breed a slot game";
const date = '<time datetime="2026-12-26">December 26, 2026</time>';
export const breedMetadata = {
  path: "blog/how-to-breed-a-slot-game",
  title: `${headline} | Slotbench`,
  description: "We took a demo game that paid back almost nothing and bred thousands of versions of it. One handed back about 1,800 times every bet. This is us figuring out Emotiona, told mostly in pictures.",
  image: `${pictures}/share.jpg`,
  imageAlt: "Little slot machines wandering over dark hills, one of them standing in a pond",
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

export function breedEntry() {
  return `<a class="entry" href="/${breedMetadata.path}">
      ${image("hill-lost", "", 1152, 607, 640, "(max-width: 699.98px) calc(100vw - 70px), 560px", "eager")}
      <div>
        <p class="kicker">${date}</p>
        <h2>${headline}</h2>
        <p>${breedMetadata.description}</p>
      </div>
    </a>`;
}

/* Graphics. Real numbers unless the caption says "Illustration". */
const squares = (now: number, wanted: number) => Array.from({ length: 100 }, (_, i) => `<i${i < now ? ' class="now"' : i < wanted ? ' class="want"' : ""}></i>`).join("");
const waffle = (title: string, now: number, wanted: number, label: string) => `<div class="waffle">
        <h3>${title}</h3>
        <div class="grid" role="img" aria-label="${label}">${squares(now, wanted)}</div>
        <p class="now"><b>${now}</b> now</p>
        <p class="want"><b>${wanted}</b> wanted</p>
      </div>`;

const done = (title: string, was: number, now: number, label: string) => `<div class="waffle">
        <h3>${title}</h3>
        <div class="grid" role="img" aria-label="${label}">${Array.from({ length: 100 }, (_, i) => `<i${i < was ? ' class="was"' : i < now ? ' class="got"' : ""}></i>`).join("")}</div>
        <p class="now"><b>${was}</b> before</p>
        <p class="got"><b>${now}</b> now</p>
      </div>`;

const width = 480;
const height = 250;
const hill = (x: number) => 206 - 62 * Math.exp(-(((x - 112) / 50) ** 2)) - 150 * Math.exp(-(((x - 366) / 62) ** 2)) - 22 * Math.exp(-(((x - 236) / 28) ** 2));
const curve = Array.from({ length: 97 }, (_, i) => `${i * 5},${hill(i * 5).toFixed(1)}`).join(" ");
const dot = (x: number, r = 6, c = "t") => `<circle class="${c}" cx="${x}" cy="${(hill(x) - r - 1).toFixed(1)}" r="${r}"/>`;
const land = (inside: string, label: string) => `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}"><polygon class="hill" points="0,${height} ${curve} ${width},${height}"/><polyline class="ridge" points="${curve}"/><path class="flag" d="M366 ${hill(366).toFixed(1)}v-30l18 7-18 7"/>${inside}</svg>`;
const walker = land(`<circle class="lamp" cx="112" cy="${(hill(112) - 10).toFixed(1)}" r="34"/>${dot(112, 8, "o")}`, "One walker standing on top of a small hill. Every way is down. The flag is on a taller hill far away.");
const crowd = land([26, 74, 112, 146, 190, 236, 262, 300, 318, 331, 343, 392, 412, 456].map((x) => dot(x)).join(""), "Many walkers spread over the same land. Several are already climbing the tall hill with the flag.");

const mini = (body: string) => `<svg viewBox="0 0 160 84" aria-hidden="true">${body}</svg>`;
const circle = (x: number, y: number, k = "t", r = 7) => `<circle class="${k}" cx="${x}" cy="${y}" r="${r}"/>`;
const steps = [
  ["Make a crowd", "24 versions of the game: mostly small tweaks, plus a few complete strangers.",
    mini(([[68, 40], [84, 32], [80, 52], [96, 44], [66, 58], [98, 62], [84, 68]] as const).map(([x, y]) => circle(x, y)).join("") + circle(22, 20, "o") + circle(140, 18, "o") + circle(134, 70, "o"))],
  ["Keep the best", "Score them all. The top four stay, and better scores mean more children.",
    mini(([[20, 66, "x"], [44, 58, "x"], [68, 48, "t"], [92, 36, "t"], [116, 28, "t"], [140, 20, "t"]] as const).map(([x, y, k]) => circle(x, y, k) + `<path class="bar" d="M${x} ${y + 9}V80"/>`).join(""))],
  ["Mix two parents", "Most children take after both. Each setting comes from one, the other, or in between.",
    mini(([["tttt", 14, 14], ["oooo", 14, 50], ["tomo", 100, 32]] as const).map(([row, x, y]) => [...row].map((k, i) => `<rect class="${k}" x="${x + i * 13}" y="${y}" width="11" height="20" rx="3"/>`).join("")).join("") + '<path class="link" d="M72 24C84 24 84 40 94 41M72 60C84 60 84 44 94 43"/>')],
  ["Nudge", "Change a few settings at random. Now and then, let a stranger in.",
    mini([..."tomo"].map((kind, i) => `<rect class="${kind}" x="${34 + i * 24}" y="${i === 2 ? 14 : 28}" width="20" height="36" rx="5"/>`).join("") + '<path class="link" d="M92 74V58m-6 6 6-7 6 7"/>')],
];

const line = (points: string, k: string) => `<polyline class="${k}" points="${points}"/>`;
const reel = (x: number, y: number, k: string, o = 1) => `<g opacity="${o}"><rect class="${k}" x="${x}" y="${y}" width="26" height="30" rx="5"/><path class="cut" d="M${x + 9} ${y + 6}v18M${x + 17} ${y + 6}v18"/></g>`;
const ideas = [
  ["Calm or wild?", "The same game in two moods: many small wins, or few big ones. The player picks.",
    mini(line("8,26 24,22 40,28 56,21 72,27 88,22 104,28 120,21 136,27 152,23", "tl") + line("8,72 40,71 52,40 60,72 98,72 110,46 118,71 152,72", "ol"))],
  ["New for the season", "Snow in December, and new math to go with it.",
    mini(circle(38, 42, "t", 13) + circle(80, 42, "o", 13) + '<path class="flake" d="M122 26v32M108 34l28 16M108 50l28-16"/>')],
  ["Paint first", "Draw the game you see in your head, then breed math to match its mood.",
    mini('<rect class="sky" x="14" y="16" width="74" height="52" rx="6"/><circle class="o" cx="68" cy="31" r="6"/><path class="t" d="M14 58c14-16 24-16 37-4 10-8 20-8 37 4v4a6 6 0 0 1-6 6H20a6 6 0 0 1-6-6z"/><path class="link" d="M98 42h12"/>' + reel(120, 27, "o"))],
  ["Made for one", "Math tailored to one player: their pace, their lucky symbol, their kind of thrill.",
    mini(circle(44, 30, "t", 10) + '<path class="t" d="M26 66c0-14 8-22 18-22s18 8 18 22z"/><path class="link" d="M72 42h18"/>' + reel(104, 27, "o"))],
];

const genes = { a: "from A", b: "from B", mid: "between", nudge: "nudged" };
const gene = (kind: keyof typeof genes) => `<span class="${kind}">${genes[kind]}</span>`;
const family = [["3 bells", "1.6×", "1.5×", "1.6×", "a"], ["4 bells", "2.2×", "2.7×", "2.7×", "b"], ["4 cherries", "1.6×", "1.9×", "1.7×", "mid"], ["3 diamonds", "1.8×", "1.6×", "1.8×", "a"], ["5 diamonds", "24.7×", "24.7×", "25×", "nudge"]] as const;

const luck = [[96.1, 103], [95.6, 88.2], [95.9, 77.2], [95.9, 71.5], [95.9, 55.4], [95.9, 54.7], [96.4, 29.2], [95.9, 17]] as const;
const at = (v: number) => `${((v / 110) * 100).toFixed(2)}%`;

export function breed(emotionaCard: string) {
  return `<main id="top">
<article class="post wrap">
  <div class="head">
    <p class="kicker"><a href="/blog">Blog</a> · ${date}</p>
    <h1>How to breed a&nbsp;slot&nbsp;game</h1>
    <p class="lede">${breedMetadata.description}</p>
  </div>
  <div class="shots s1">
    <figure>${image("hill-lost", "Little slot machines with legs wandering over dark hills at night, far from a small teal light", 1152, 607, 640, wide, "eager")}<figcaption>The first generation, looking for the light. One is in a pond.</figcaption></figure>
  </div>

  <h2>The question</h2>
  <p>This is Orchard Lines, one of the starter games in <a href="/emotiona">Emotiona</a>, our tool for slot game math. The screenshots here are real, straight from the app.</p>
  <div class="shots s2 level left">
    <figure>${image("orchard", "Five reels of cherries, lemons, bells, stars and diamonds in Emotiona", 1152, 543, 640)}<figcaption>The game. Three or more of a kind along a line, starting from the left, win.</figcaption></figure>
    <figure>${image("pays", "A table of prizes in Emotiona, from 0.1 times the bet for three cherries to 100 times for five sevens", 1040, 1063, 600)}<figcaption>The prizes. Five sevens pay 100 times the bet. Three cherries pay a tenth of it.</figcaption></figure>
  </div>
  <p>Two numbers decide how a slot game feels. <strong>Return</strong> is how much of the money comes back to players over time. The industry calls it RTP, for return to player. <strong>Hit rate</strong> is how often a spin wins anything.</p>
  <p>We wanted 96% and 35%. We had this:</p>
  <figure class="graphic waffles">
      ${waffle("Per $100 bet", 12, 96, "Of every 100 dollars bet, 12 come back now and 96 should")}
      ${waffle("Per 100 spins", 23, 35, "Of every 100 spins, 23 win now and 35 should")}
    <figcaption>Counted over all 100,000 ways the reels can stop. That’s not a slot game, it’s a parking meter.</figcaption>
  </figure>
  <p>You can change the 18 prizes, and how many of each symbol sit on each reel. That’s 48 settings, and they pull on each other. Raise the cherry prize and the return goes up. Remove some cherries and it drops again.</p>

  <h2>First try: one step at a time</h2>
  <p>Our first version tried small changes, one after another. All 48 settings were too many for it, so we gave it just the prizes. After 64 tries, about $2 more came back from every $100. We needed $84.</p>
  <div class="shots s1 mid">
    <figure>${image("step", "A chart in Emotiona with the best result almost on top of the starting point, far from the target", 1040, 716, 600, "(max-width: 720px) calc(100vw - 40px), 680px")}<figcaption>The ring is where we started. The white dot is the best it found. The dashed lines cross where we want to be.</figcaption></figure>
  </div>
  <p>Its best idea: pay a bit more for three cherries.</p>
  <p>Small steps have a deeper problem too. You can end up on a small hill, where every step leads down, and never learn there’s a mountain next door.</p>
  <figure class="graphic lands">
    <div><h3>One walker</h3>${walker}</div>
    <div><h3>A crowd</h3>${crowd}</div>
    <figcaption>Illustration. Higher is better, and nobody can see the flag.</figcaption>
  </figure>
  <p>And you can’t try everything. With just ten choices per setting, the number of possible games is a 1 with 48 zeros.</p>

  <h2>So we borrowed from nature</h2>
  <p>A <strong>genetic algorithm</strong> doesn’t send one walker. It keeps a crowd, and lets the best ones have children.</p>
  <ol class="graphic steps">
    ${steps.map(([title, text, art]) => `<li>${art}<h3>${title}</h3><p>${text}</p></li>`).join("\n    ")}
    <li class="again">Then do it again. And again.</li>
  </ol>
  <p>Here’s a real child, bred from two of our finalists:</p>
  <figure class="graphic family">
    <table>
      <thead><tr><th scope="col">Prize</th><th scope="col">Parent A</th><th scope="col">Parent B</th><th scope="col">Child</th></tr></thead>
      <tbody>${family.map(([name, a, b, child, kind]) => `<tr><th scope="row">${name}</th><td><i${kind === "a" ? ' class="a"' : ""}>${a}</i></td><td><i${kind === "b" ? ' class="b"' : ""}>${b}</i></td><td class="child"><b>${child}</b>${gene(kind)}</td></tr>`).join("")}</tbody>
    </table>
    <figcaption>Five of its prizes. It has one parent’s three bells and the other one’s four.</figcaption>
  </figure>
  <p>That’s the power of it. Many settings change at once, and good combinations get passed on. Nobody has to explain the game to it. It never knows why a child is better, only that it is.</p>

  <h2>Generation zero: chaos</h2>
  <div class="shots s1 mid">
    <figure>${image("swarm-0", "A chart in Emotiona with most dots huddled around the start and a few at the far edges", 1040, 730, 600, "(max-width: 720px) calc(100vw - 40px), 680px")}<figcaption>Each dot is one version of the game. Further right pays back more. Higher up wins more often.</figcaption></figure>
  </div>
  <p>Most of the crowd huddles around the original. The six strangers pile up at the edges. Two never paid anything. The other four are way off the chart: they paid back between 300 and 1,800 times every bet.</p>
  <p>Players would love those. Briefly.</p>

  <h2>Then they start walking</h2>
  <div class="shots s2 pairs">
    <figure>${image("swarm-6", "Generation 6: the dots begin to spread to the right", 1040, 730, 600)}<figcaption>Generation 6</figcaption></figure>
    <figure>${image("swarm-10", "Generation 10: the dots are strung out between the start and the target", 1040, 730, 600)}<figcaption>Generation 10</figcaption></figure>
    <figure>${image("swarm-14", "Generation 14: many dots are close to the target", 1040, 730, 600)}<figcaption>Generation 14</figcaption></figure>
    <figure>${image("swarm-20", "Generation 20: most dots are gathered near the target", 1040, 730, 600)}<figcaption>Generation 20</figcaption></figure>
    <p class="note">Nobody told them which way to go.</p>
  </div>
  <p>After 24 generations and 504 different games, we had a winner. On its practice spins, it paid back 95.1%. So close!</p>

  <h2>It got lucky</h2>
  <p>Practice was 512 spins. Then Emotiona played it on 16,384 spins it had never seen.</p>
  <div class="shots s1 mid">
    <figure>${image("figures-first", "Emotiona showing a return of 100.67 percent and a hit rate of 46.8 percent", 1040, 248, 600, "(max-width: 720px) calc(100vw - 40px), 680px")}<figcaption>Not 95.1%. It gives away more than it takes. (“Natural” means what the reels pay on their own.)</figcaption></figure>
  </div>
  <p>Breed for a short test, and you get something that’s good at that test. To see how bad it gets, we cut practice to 64 spins and ran eight searches. Every winner said it paid back about 96%.</p>
  <figure class="graphic luck">
    <p class="key"><span class="said">What it said</span> <span class="paid">What it really paid</span></p>
    <ol>${luck.map(([said, paid]) => `<li><span class="track"><i class="line" style="left:${at(Math.min(said, paid))};width:${at(Math.abs(said - paid))}"></i><i class="paid" style="left:${at(paid)}"></i><i class="said" style="left:${at(said)}"></i></span><span class="value"><span class="sr">Said ${Math.round(said)}%, really paid </span>${Math.round(paid)}%</span></li>`).join("")}</ol>
    <figcaption>Eight winners, each checked on 100,000 fresh spins. The last one has some explaining to do.</figcaption>
  </figure>

  <h2>The fix: spins it has never seen</h2>
  <p>So practice doesn’t get the last word. Finalists play fresh spins, and you can tell Emotiona to keep breeding until a winner holds up on 256,000 of them.</p>
  <figure class="graphic areas">
    <div><i style="--n:.0447"></i><p><b>512</b> practice</p></div>
    <div><i style="--n:.253"></i><p><b>16,384</b> check</p></div>
    <div><i style="--n:1"></i><p><b>256,000</b> final check</p></div>
    <figcaption>Spins at each stage, drawn to scale. Practice grows to 2,048 when the crowd gets close.</figcaption>
  </figure>
  <p>That took 439 generations and 8,970 different games. On a desktop PC, it was done in under ten seconds. Emotiona’s backend is written in Rust and built for exactly this: heavy math, split across the computer’s cores and run in parallel.</p>
  <div class="shots s1 mid">
    <figure>${image("figures-confirmed", "Emotiona showing a return of 96.18 percent and a hit rate of 35.2 percent", 1040, 248, 600, "(max-width: 720px) calc(100vw - 40px), 680px")}<figcaption>On target! We ran it three times, and it got there three times.</figcaption></figure>
  </div>

  <h2>Right numbers, wrong game</h2>
  <p>So we’re done? Not quite. Here’s what won:</p>
  <div class="shots s2 level right">
    <figure>${image("pays-after", "The winner’s prizes, with five sevens at 100.7 times the bet", 1040, 1063, 600)}<figcaption>Five sevens now pay 100.7 times the bet. Lovely.</figcaption></figure>
    <figure>${image("reels-after", "The winner’s reels in Emotiona. The last reel is marked: no Seven", 1040, 460, 600)}<figcaption>But look at the last reel: “no Seven”. Nobody can ever win it.</figcaption></figure>
  </div>
  <p>It hit both numbers, so it was happy. It has no taste. That part is our job.</p>
  <p>So we locked the sevens, which means it can’t touch them, and ran it again. It found the diamonds instead.</p>
  <div class="shots s1 mid">
    <figure>${image("diamonds", "New diamond prizes: three go from 1 to 1845.8 times the bet, four from 5 to 3020.2, five from 25 to 3094.8", 882, 270, 600, "(max-width: 720px) calc(100vw - 40px), 680px")}<figcaption>Guess how many diamonds are left on the second reel. (None.)</figcaption></figure>
  </div>

  <h2>So we gave it house rules</h2>
  <ul class="graphic rules">
    <li><b>Every symbol</b> keeps a place on every reel.</li>
    <li><b>The big prizes</b> stay put: sevens and diamonds.</li>
    <li><b>Everything else</b> is up for grabs.</li>
  </ul>
  <p>Then we let it breed one more time. Here’s the whole search, from the game we had to the game we wanted:</p>
  <figure class="lapse">
    <video src="${pictures}/timelapse.mp4" poster="${pictures}/timelapse-start.webp" data-end="${pictures}/timelapse-end.webp" width="1180" height="712" muted loop playsinline controls preload="none" aria-label="Timelapse of Emotiona’s Population graph. A crowd of dots starts around the original game, moves to the target within about 20 generations, circles it for hundreds more, and lands on it in generation 816."></video>
    <figcaption><button class="pause" type="button" aria-label="Play the timelapse" hidden></button><span>16,246 different games. The real search took 11 seconds, so this is the slow-motion replay. (It still skips ahead in the middle.)</span></figcaption>
  </figure>

  <h2>And there it is</h2>
  <figure class="graphic waffles">
      ${done("Per $100 bet", 12, 96, "Of every 100 dollars bet, 96 now come back. It was 12.")}
      ${done("Per 100 spins", 23, 35, "Of every 100 spins, 35 now win. It was 23.")}
    <figcaption>Counted over every way the reels can stop. No parking meter in sight.</figcaption>
  </figure>
  <p>We wanted 96% and 35%. We got 95.9% and 35.3%. Rules this strict make a harder search, and five of our 16 runs got there. This is our favorite, and nothing is missing:</p>
  <div class="shots s2 level right">
    <figure>${image("pays-win", "The winning game’s prizes in Emotiona. Five sevens still pay 100 times the bet", 1040, 1063, 600)}<figcaption>Bigger prizes for the small symbols. Five sevens still pay 100 times the bet.</figcaption></figure>
    <figure>${image("reels-win", "The winning game’s reels in Emotiona, with every symbol on every reel", 1040, 460, 600)}<figcaption>Every symbol on every reel, so every prize can be won.</figcaption></figure>
  </div>

  <h2>The short version</h2>
  <p>Keep a crowd. Keep the best. Mix, nudge, repeat. Then test the winner on spins it has never seen.</p>
  <p>You bring the taste. It brings the 16,246 tries.</p>

  <h2>Math for the game you want</h2>
  <p>That’s the power of Emotiona. The tools for making slot math are built in, so you can start from the game you want to make. Lines, ways, clusters, cascades, free spins, hold and spin: pick a kind, set the numbers, lock the parts you love.</p>
  <p>And once good math comes this fast, you can start asking for more of it:</p>
  <figure class="graphic ideas">
    <ul>
      ${ideas.map(([title, text, art]) => `<li>${art}<h3>${title}</h3><p>${text}</p></li>`).join("\n      ")}
    </ul>
    <figcaption>Ideas for later, not features. Yet.</figcaption>
  </figure>

  <h2>Breed your own</h2>
  <p>Emotiona is available today, in private early access. Request an invite to try it.</p>
  <p class="ask"><a class="btn go" href="/emotiona#access">Request an invite</a></p>
  ${emotionaCard}
  <figure class="finale">${image("hill-found", "The same little slot machines gathered happily around a glowing teal light on a hill, with one still standing in the pond", 1728, 910, 864, "(max-width: 1192px) calc(100vw - 40px), 1152px")}<figcaption>Nearly everyone made it. The one in the pond is fine.</figcaption></figure>
  <p class="about">Emotiona is a hobby project in early development. The numbers here come from real runs on a demo game. The hills are made up.</p>
</article>
</main>`;
}
