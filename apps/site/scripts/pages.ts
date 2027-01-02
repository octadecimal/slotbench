import { gold, goldEntry, goldMetadata } from "./gold.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { belong, belongEntry, belongMetadata } from "./belong.ts";
import { breed, breedEntry, breedMetadata } from "./breed.ts";
import { calmOrWild, calmOrWildEntry, calmOrWildMetadata } from "./calm-or-wild.ts";
import { onePicture, onePictureEntry, onePictureMetadata } from "./one-picture.ts";

type PostMetadata = {
  path: string;
  title: string;
  description: string;
  image: string;
  imageAlt: string;
};

type Product = {
  id: string;
  name: string;
  tag: string;
  mark: string;
  title: string;
  description: string;
  color: string;
  card: string;
  earlyAccess: boolean;
  signin?: string;
  workflow: string;
  slides: [string, string, string, string][];
};

const products: Product[] = [
  {
    id: "emotiona",
    name: "Emotiona",
    tag: "Math",
    mark: "emotiona-mark.svg",
    title: "Emotiona: math for slot games | Slotbench",
    description: "Plan the payouts, then see how the game will really behave.",
    color: "#0b0f16",
    card: "Plan payouts, shape symbols and reel strips, then replay results to see how the game will behave.",
    earlyAccess: true,
    signin: "https://emotiona.app",
    workflow: "It comes first. Its math goes to Mechanaria, which runs the game.",
    slides: [
      ["Reels","3× Diamond · 10×","Reels, paylines & features","Build lines, ways, clusters, cascades, Free Spins & Hold & Spin."],
      ["Targets","96.00% RTP","Live payout targets","Tune RTP, hit rate, and tiers with auto-balancing."],
      ["Optimize","Gen 32 · Δ 0.04%","Genetic math search","Evolve unlocked parameters while locks stay fixed."],
      ["Generate","18.4k seeds/s","Rust seed pool search","Fill every payout vessel with real, diverse seeds."],
      ["Export","Verified","Byte-verified export","Re-verify every archive for exact client replay."],
    ],
  },
  {
    id: "scenaria",
    name: "Scenaria",
    tag: "Visuals",
    mark: "scenaria-icon.svg",
    title: "Scenaria: visuals for slot games | Slotbench",
    description: "Describe a scene, then edit every element on a canvas.",
    color: "#1d1a19",
    card: "Start from a prompt, direct the scene in conversation, and edit every element on a canvas.",
    earlyAccess: false,
    signin: "https://www.scenaria.app",
    workflow: "Its artwork goes to Animatica for motion, and its scenes go to Mechanaria.",
    slides: [
      ["Prompt","Scene prompt","Describe the scene","Write the setting, mood and elements in your own words."],
      ["Concept","Scene approved","Approve a painted direction","Explore variations, then build from the one you choose."],
      ["Layers","5 editable layers","Built in layers you can edit","The background, frame, reels and props stay separate."],
      ["Arrange","Background intact","Move a prop, keep the scenery","Drag, resize or hide it. The view behind is already painted."],
      ["Refine","Original saved","Refine one prop by prompt","A new variant keeps the placement and the original."],
    ],
  },
  {
    id: "animatica",
    name: "Animatica",
    tag: "Motion",
    mark: "animatica-mark.svg",
    title: "Animatica: motion for slot games | Slotbench",
    description: "Made to give the artwork motion, ready for the engine.",
    color: "#11110f",
    card: "Made to take the artwork from Scenaria and give it motion: symbols, wins and transitions.",
    earlyAccess: false,
    workflow: "It takes the artwork from Scenaria and hands the motion to Mechanaria.",
    slides: [
      ["Describe","4 versions made","Say how it should move","Write the motion in your own words, then keep the best of four."],
      ["Adjust","","Adjust it by hand or by chat","Strength, feel, hold and loop change while the clip plays."],
      ["Parts","","Bend first, cut when needed","Bones bend one picture. Cut a part only when it must cross."],
      ["Effects","","Effects that play live","Coins, sparkles and embers are worked out as they play."],
      ["Timing","","Arrange a big win","Line up your clips, with markers that the sounds can follow."],
    ],
  },
  {
    id: "mechanaria",
    name: "Mechanaria",
    tag: "Engine",
    mark: "mechanaria-mark.svg",
    title: "Mechanaria: engine for slot games | Slotbench",
    description: "Made to run the math, scenes and motion as one playable slot.",
    color: "#0c0b14",
    card: "Made to run the math, the scenes and the motion together as a real, playable slot.",
    earlyAccess: false,
    workflow: "It comes last. It takes the math, the scenes and the motion, and runs the game.",
    slides: [
      ["Modules","Every part linked","Assemble the game from modules","Reels, wins and controls each take hold of their part of the scene."],
      ["Tune","","Tune it while it runs","Change a setting and the preview follows at once, with undo."],
      ["Events","","Every event gets an answer","Blocks say what happens: mark each win, then count it up."],
      ["Rounds","","Scrub a real round, step by step","The math recorded it. Step forward or back to any event."],
    ],
  },
];

const brand = `<a class="brand" href="/" aria-label="Slotbench home"><img src="/assets/slotbench-mark.svg" alt=""><svg role="img" focusable="false" xmlns="http://www.w3.org/2000/svg" viewBox="-2.6 -53.2 302 58"><title>Slotbench</title><path d="M18.8 0.7Q13 0.7 8.9-1.3Q4.8-3.3 1.4-7.2L7.5-13.3Q9.7-10.5 12.4-9Q15.2-7.5 19.2-7.5Q22.8-7.5 25-8.9Q27.1-10.3 27.1-12.9Q27.1-15 25.9-16.4Q24.7-17.7 22.7-18.7Q20.7-19.7 18.3-20.4Q15.8-21.2 13.4-22.2Q11-23.3 9-24.8Q7-26.3 5.8-28.7Q4.6-31.1 4.6-34.8Q4.6-39.2 6.7-42.2Q8.8-45.3 12.4-46.9Q16.1-48.6 20.7-48.6Q25.6-48.6 29.6-46.7Q33.5-44.9 36-42L29.9-35.8Q27.8-38.1 25.6-39.2Q23.4-40.3 20.6-40.3Q17.4-40.3 15.6-39.1Q13.7-37.9 13.7-35.6Q13.7-33.6 15-32.4Q16.2-31.1 18.2-30.3Q20.2-29.4 22.6-28.6Q25-27.7 27.4-26.7Q29.9-25.7 31.9-24.1Q33.9-22.4 35.1-19.9Q36.3-17.3 36.3-13.6Q36.3-6.9 31.6-3.1Q26.9 0.7 18.8 0.7M50.5 0L41.6 0L41.6-49.2L50.5-49.2L50.5 0M72.8 0.7Q67.9 0.7 63.9-1.6Q59.9-3.9 57.6-7.8Q55.2-11.7 55.2-16.5Q55.2-21.4 57.5-25.2Q59.8-29 63.9-31.3Q67.9-33.6 72.8-33.6Q77.8-33.6 81.8-31.3Q85.7-29 88.1-25.2Q90.4-21.4 90.4-16.5Q90.4-11.7 88.1-7.8Q85.7-3.9 81.8-1.6Q77.8 0.7 72.8 0.7M72.8-7.6Q75.3-7.6 77.2-8.7Q79.2-9.9 80.2-11.9Q81.3-13.9 81.3-16.5Q81.3-19 80.2-21Q79.1-23 77.2-24.1Q75.3-25.2 72.8-25.2Q70.3-25.2 68.4-24.1Q66.5-23 65.4-21Q64.3-19 64.3-16.5Q64.3-13.9 65.4-11.9Q66.5-9.9 68.4-8.7Q70.3-7.6 72.8-7.6M108 0L99.1 0L99.1-25L91.4-25L91.4-32.8L99.1-32.8L99.1-46.5L108-46.5L108-32.8L115.7-32.8L115.7-25L108-25L108 0M137.9 0.7Q134.4 0.7 131.5-0.8Q129.8-1.7 128.5-3L128.5 0L119.7 0L119.7-49.2L128.6-49.2L128.6-30Q129.9-31.3 131.6-32.1Q134.4-33.5 137.9-33.5Q142.5-33.5 146.1-31.3Q149.7-29 151.7-25.2Q153.8-21.3 153.8-16.4Q153.8-11.6 151.7-7.7Q149.7-3.8 146.1-1.6Q142.5 0.7 137.9 0.7M136.4-7.5Q138.9-7.5 140.7-8.7Q142.6-9.8 143.7-11.8Q144.7-13.8 144.7-16.5Q144.7-19 143.7-21Q142.6-23.1 140.7-24.2Q138.8-25.3 136.3-25.3Q133.9-25.3 132-24.2Q130.2-23.1 129.1-21Q128-19 128-16.5Q128-13.8 129.1-11.8Q130.2-9.8 132.1-8.7Q134-7.5 136.4-7.5M174.4 0.7Q169.2 0.7 165.2-1.5Q161.2-3.7 158.8-7.6Q156.5-11.5 156.5-16.5Q156.5-21.4 158.7-25.2Q161-29 165-31.3Q168.9-33.6 173.7-33.6Q178.5-33.6 182.1-31.5Q185.8-29.3 187.8-25.6Q189.9-21.9 189.9-17.2Q189.9-16.3 189.8-15.4Q189.7-14.5 189.4-13.3L165.4-13.3Q165.7-12.2 166.2-11.4Q167.3-9.2 169.4-8Q171.5-6.8 174.3-6.8Q176.8-6.8 178.8-7.7Q180.9-8.5 182.4-10.2L187.6-5Q185.2-2.2 181.8-0.7Q178.4 0.7 174.4 0.7M165.4-19.9L181.4-20Q181.1-21.1 180.7-22.1Q179.7-24.1 178-25.1Q176.3-26.2 173.7-26.2Q171.1-26.2 169.1-25Q167.1-23.8 166.1-21.7Q165.7-20.9 165.4-19.9M225.4 0L216.5 0L216.5-18.8Q216.5-21.8 214.7-23.6Q212.8-25.4 209.9-25.4Q208-25.4 206.5-24.6Q205-23.8 204.2-22.3Q203.3-20.8 203.3-18.8L203.3 0L194.4 0L194.4-32.8L203.3-32.8L203.3-29.8Q204.5-31 206.2-31.9Q209.1-33.5 212.8-33.5Q216.4-33.5 219.3-31.7Q222.2-29.9 223.8-27Q225.4-24.1 225.4-20.8L225.4 0M247.1 0.7Q242.1 0.7 238.1-1.6Q234.1-3.8 231.7-7.7Q229.4-11.6 229.4-16.4Q229.4-21.3 231.7-25.2Q234.1-29 238.1-31.3Q242.1-33.6 247.1-33.6Q251-33.6 254.3-32.2Q257.5-30.7 259.9-28.1L254.2-22.3Q252.9-23.7 251.1-24.5Q249.3-25.2 247.1-25.2Q244.7-25.2 242.7-24.1Q240.8-23 239.7-21Q238.5-19.1 238.5-16.5Q238.5-13.9 239.7-11.9Q240.8-9.9 242.7-8.7Q244.7-7.6 247.1-7.6Q249.4-7.6 251.2-8.4Q253-9.2 254.3-10.7L260-4.9Q257.5-2.2 254.3-0.7Q251 0.7 247.1 0.7M295.1 0L286.1 0L286.1-18.8Q286.1-21.8 284.3-23.6Q282.5-25.4 279.5-25.4Q277.6-25.4 276.1-24.6Q274.7-23.8 273.8-22.3Q273-20.8 273-18.8L273 0L264 0L264-49.2L273-49.2L273-29.9Q274.1-31 275.7-31.9Q278.5-33.5 282.3-33.5Q286-33.5 288.9-31.9Q291.8-30.3 293.4-27.4Q295.1-24.5 295.1-20.8" fill="currentColor"/></svg></a>`;

function home() {
  return `<main id="top">
  <div class="hero wrap">
    <div>
      <span class="eyebrow"><i></i>Invite-only early access begins Q1 2027</span>
      <h1>The workbench for next&#8209;generation slot&nbsp;games.</h1>
      <p class="lede">An AI-native software suite for the people who make slot games, from the math to the engine that runs them.</p>
      ${signup("hero", "Get early access")}
      <p class="fine">We’ll write when your place opens. Nothing else.</p>
    </div>
    <div>
      <div class="frame"><div class="window" role="img" aria-label="Three reels stopping with Emotiona, Slotbench and Scenaria lined up on the payline, and Animatica and Mechanaria waiting one stop above it">
          <div class="reel"><div class="strip s0"><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M26 62A24 24 0 0 1 74 62" fill="none" stroke="rgba(255,244,230,.16)" stroke-width="11"/></svg></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><circle cx="50" cy="50" r="24" fill="rgba(104,229,202,.34)"/></svg></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M44 22A28 28 0 0 1 44 78Z" fill="rgba(255,244,230,.16)"/></svg></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M56 22A28 28 0 0 0 56 78Z" fill="rgba(104,229,202,.34)"/></svg></div><div class="cell win"><img src="/assets/emotiona-mark.svg" alt="Emotiona"></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><circle cx="50" cy="50" r="24" fill="rgba(255,244,230,.16)"/></svg></div></div></div><div class="reel"><div class="strip s1"><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M14 62C32 46 46 46 58 56C70 66 80 60 88 52V78H14Z" fill="rgba(255,138,43,.36)"/></svg></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M18 68C28 68 32 32 44 32C58 32 62 66 84 67" fill="none" stroke="rgba(104,229,202,.34)" stroke-width="9" stroke-linecap="round"/></svg></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><circle cx="50" cy="50" r="24" fill="rgba(255,244,230,.16)"/></svg></div><div class="cell next"><img src="/assets/mechanaria-mark.svg" alt="Mechanaria"></div><div class="cell win"><img src="/assets/slotbench-mark.svg" alt="Slotbench"></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M44 22A28 28 0 0 1 44 78Z" fill="rgba(255,244,230,.16)"/></svg></div></div></div><div class="reel"><div class="strip s2"><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M56 22A28 28 0 0 0 56 78Z" fill="rgba(255,244,230,.16)"/></svg></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M26 62A24 24 0 0 1 74 62" fill="none" stroke="rgba(255,138,43,.36)" stroke-width="11"/></svg></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M18 68C28 68 32 32 44 32C58 32 62 66 84 67" fill="none" stroke="rgba(255,244,230,.16)" stroke-width="9" stroke-linecap="round"/></svg></div><div class="cell next"><img src="/assets/animatica-mark.svg" alt="Animatica"></div><div class="cell win"><img src="/assets/scenaria-icon.svg" alt="Scenaria"></div><div class="cell "><svg aria-hidden="true" focusable="false" viewBox="0 0 100 100"><path d="M26 62A24 24 0 0 1 74 62" fill="none" stroke="rgba(255,244,230,.16)" stroke-width="11"/></svg></div></div></div>
          <div class="payline"></div>
        </div></div>
      <p class="caption">Math, bench, visuals: three in a row. Motion and the engine are next up.</p>
    </div>
  </div>

  <section class="teaser wrap" id="teaser">
    <div>
      <p class="kicker">Teaser</p>
      <h2>Every game starts in the dark.</h2>
      <p class="sub">A golem wakes up. A queen watches an eclipse.</p>
    </div>
    <div>
      <a class="play" href="https://www.youtube.com/watch?v=-6zRWLNsdxs" target="_blank" rel="noopener"><img src="/posters/teaser.jpg" alt="" width="1200" height="675" loading="lazy"><span class="btn">Play<span class="sr"> the teaser</span></span></a>
      <p class="caption">Plays via YouTube. <a href="https://www.youtube.com/watch?v=-6zRWLNsdxs" target="_blank" rel="noopener">Watch on YouTube</a></p>
    </div>
  </section>

  <section id="suite">
    <div class="wrap">
      <p class="kicker">On the bench</p>
      <h2>Four applications. One engine. One game.</h2>
      <p class="sub">Each does one part of the job and hands its work to the next.</p>
      <div class="cards">
        ${products.map(card).join("\n        ")}
      </div>
    </div>
  </section>
  ${access()}
</main>`;
}


function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function signup(id: string, label: string) {
  return `<form class="signup" method="post" action="/api/signup" data-signup>
        <label class="sr" for="email-${id}">Email address</label>
        <input id="email-${id}" type="email" name="email" placeholder="you@studio.com" autocomplete="email" maxlength="254" required>
        <input type="text" name="company" tabindex="-1" autocomplete="off" aria-hidden="true" hidden>
        <button type="submit">${label}</button>
        <p id="status-${id}" class="done" role="status" tabindex="-1" data-success="Thanks. You’re on the list."></p>
      </form>`;
}

function status(product: Product) {
  return `<span class="pill${product.earlyAccess ? "" : " dev"}"><i></i>${product.earlyAccess ? "Private early access" : "In development"}</span>`;
}

function card(product: Product) {
  const { id, mark, tag, name } = product;
  return `<a class="card" data-product="${id}" href="/${id}">
          <picture><source media="(max-width: 699.98px)" srcset="/posters/${id}-phone.jpg" width="1146" height="492"><img class="pic" src="/posters/${id}.jpg" alt="" width="1100" height="472"></picture>
          <span class="who"><img class="mark" src="/assets/${mark}" alt=""><span><span class="tagc">${tag}</span><h3>${name}</h3></span></span>
          <p>${product.card}</p>
          <span class="foot">${status(product)}<span class="arrow" aria-hidden="true">→</span></span>
        </a>`;
}

function access(product?: Product) {
  const label = product ? product.earlyAccess ? "Ask for a place" : "Tell me when it opens" : "Get early access";
  const heading = product?.id === "emotiona" ? "Ask for an invite to Emotiona"
    : product ? product.earlyAccess ? `Want ${product.name} when it opens up?` : `Want to hear when ${product.name} opens?` : "Pull up a seat at the bench.";
  const description = product && !product.earlyAccess
    ? "It’s still being built. Leave your email and we’ll write when it opens."
    : "Early access opens in stages. Leave your email and we’ll save you a place.";
  return `<section class="cta" id="access">
    <div class="wrap">
      <h2>${heading}</h2>
      <p class="sub">${description}</p>
      ${signup("cta", label)}
      ${product ? '<p class="fine">One list for all of Slotbench.</p>' : ""}
    </div>
  </section>`;
}

function productPage(product: Product, index: number) {
  const { id, name, tag, mark, description, slides, earlyAccess, signin } = product;
  const [tab, chip, title, caption] = slides[0]!;
  const prev = products[index - 1];
  const next = products[index + 1];
  return `<div class="ground" aria-hidden="true"></div><div class="sweep" aria-hidden="true"></div>
<main class="product">
  <div class="first">
  <div class="intro col">
    <div class="who"><img class="mark" src="/assets/${mark}" alt=""><div><span class="tagc">${tag}</span><h1>${name}</h1></div></div>
    ${status(product)}
    <p class="line">${escapeHtml(description)}</p>
    <div class="do"><a class="btn go" href="#access">${earlyAccess ? "Ask for a place" : "Tell me when it opens"}</a>${signin ? `<a class="quiet" href="${signin}" target="_blank" rel="noopener">Sign in <span aria-hidden="true">→</span></a>` : ""}</div>
  </div>
  <section class="player col" id="player" aria-label="${name} in ${slides.length} short clips" data-slides="${escapeHtml(JSON.stringify(slides))}">
    <div class="phead"><span class="n">01 · ${escapeHtml(tab)}</span><span class="chip">${escapeHtml(chip)}</span></div>
    <div class="view" id="view" role="tabpanel" aria-labelledby="tab-0">
      <div class="screen">
        <picture class="poster"><source media="(max-width: 699.98px)" srcset="/posters/${id}-phone.jpg" width="1146" height="492"><img src="/posters/${id}.jpg" alt="" width="1100" height="472"></picture>
        <video width="1100" height="472" muted playsinline loop preload="none" aria-label="Recording: ${escapeHtml(title)}"></video>
      </div>
      <div class="cap"><p><strong>${escapeHtml(title)}</strong><span>${escapeHtml(caption)}</span></p><button type="button" class="pause" aria-label="Play"></button></div>
    </div>
    <div class="tabs" role="tablist" aria-label="Clips">
      ${slides.map(([label], i) => `<button type="button" role="tab" id="tab-${i}" aria-controls="view" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><span class="num">0${i + 1} </span>${escapeHtml(label)}<i></i></button>`).join("\n      ")}
    </div>
    <ol class="plain">
      ${slides.map(([, , heading, copy]) => `<li><strong>${escapeHtml(heading)}.</strong> ${escapeHtml(copy)}</li>`).join("\n      ")}
    </ol>
  </section>
  <div class="land" aria-hidden="true"><img class="sky" src="/landscapes/sky-${id}.svg" alt=""><img class="hills" src="/landscapes/hills-${id}.svg" alt=""></div>
  </div>

  <div class="below">
  <section class="sits col" aria-labelledby="sits">
    <h2 id="sits">Where it sits</h2>
    <p class="sub">${product.workflow}</p>
    <ol class="pipe">
      ${products.map((item) => `<li><a ${productLink(item, product)}><img src="/assets/${item.mark}" alt=""><span class="tagc">${item.tag}</span><b>${item.name}</b></a></li>`).join("\n      ")}
    </ol>
    <nav class="pn" aria-label="Previous and next product">
      ${prev ? `<a rel="prev" href="/${prev.id}"><span aria-hidden="true">←</span> ${prev.name} · ${prev.tag}</a>` : ""}
      ${next ? `<a rel="next" href="/${next.id}">${next.name} · ${next.tag} <span aria-hidden="true">→</span></a>` : '<a class="end" href="#access">Get early access <span aria-hidden="true">→</span></a>'}
    </nav>
  </section>
  ${access(product)}
  </div>
</main>`;
}

function productLink(item: Product, product: Product) {
  return `href="/${item.id}" data-product="${item.id}"${item === product ? ' aria-current="page"' : ""}`;
}

const blogDescription = "What we’re learning while we build Slotbench.";

function blog() {
  return `<main id="top">
  <div class="posts wrap">
    <h1>Notes from the bench</h1>
    <p class="lede">${blogDescription}</p>
    ${goldEntry()}
    ${belongEntry()}
    ${calmOrWildEntry()}
    ${onePictureEntry()}
    ${breedEntry()}
  </div>
  ${access()}
</main>`;
}

function page(main: string, { product, post, blogIndex = false }: {
  product?: Product;
  post?: PostMetadata;
  blogIndex?: boolean;
} = {}) {
  const title = post?.title ?? product?.title ?? (blogIndex ? "Blog | Slotbench" : "Slotbench: the workbench for next-generation slot games");
  const description = escapeHtml(post?.description ?? product?.description ?? (blogIndex ? blogDescription : "Slotbench is an AI-native software suite for the people who make slot games."));
  const url = `https://slotbench.com/${post?.path ?? product?.id ?? (blogIndex ? "blog" : "")}`;
  const anchorPrefix = post ? "/" : "";
  return `<!doctype html>
<!-- Generated by scripts/pages.ts. -->
<html lang="en"${product ? ` data-product="${product.id}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="theme-color" content="${product?.color ?? "#111116"}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="${post ? "article" : "website"}">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
${post ? `<meta property="og:image" content="https://slotbench.com${post.image}">
<meta property="og:image:alt" content="${post.imageAlt}">\n` : ""}<meta name="twitter:card" content="${post ? "summary_large_image" : "summary"}">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<link rel="icon" type="image/png" sizes="32x32" href="/assets/slotbench-mark-32.png">
<link rel="icon" type="image/svg+xml" href="/assets/${product?.mark ?? "slotbench-mark.svg"}">
<link rel="apple-touch-icon" sizes="180x180" href="/assets/slotbench-mark-180.png">
<link rel="preload" href="/fonts/outfit-latin-600-normal.woff2" as="font" type="font/woff2" crossorigin>
${post ? "" : '<link rel="expect" href="#access" blocking="render">\n'}<link rel="stylesheet" href="/styles.css">
${post || blogIndex ? '<link rel="stylesheet" href="/blog.css">\n' : ""}<script src="/main.js"></script>
</head>
<body>
<header class="top">
  <div class="wrap">
    ${brand}
    ${product ? `<nav class="switch" aria-label="Products">
      ${products.map((item) => `<a ${productLink(item, product)}><img src="/assets/${item.mark}" alt=""><span>${item.name}</span>${item === product ? "<i></i>" : ""}</a>`).join("\n      ")}
    </nav>` : `<a class="link" href="${post || blogIndex ? "/" : ""}#suite">The suite</a>${post || blogIndex ? `
    <a class="link" href="/blog"${blogIndex ? ' aria-current="page"' : ""}>Blog</a>` : ""}`}
    <div class="acts">
      <details class="signin">
        <summary>Sign in</summary>
        <ul>
          ${products.map(({ signin, mark, name }) => signin
            ? `<li><a href="${signin}" target="_blank" rel="noopener"><img src="/assets/${mark}" alt=""><span>${name}</span></a></li>`
            : `<li class="shut"><img src="/assets/${mark}" alt=""><span>${name}<small>Not open yet</small></span></li>`).join("\n          ")}
        </ul>
      </details>
      <a class="btn" href="${anchorPrefix}#access">Get early access</a>
    </div>
  </div>
</header>
${main}
<footer>
  <div class="wrap">
    <span class="meta"><span class="copyright">© 2027 <a href="https://www.octadecimal.com" target="_blank" rel="noopener">Dylan Heyes</a></span><span class="inquiries">Inquiries: <a href="mailto:info@slotbench.com">info@slotbench.com</a></span></span>
    <span class="links">${product
      ? `<a href="/">All of Slotbench</a>${product.signin ? `<a href="${product.signin}" target="_blank" rel="noopener">Sign in to ${product.name}</a>` : ""}`
      : products.map(({ id, name }) => `<a href="/${id}">${name}</a>`).join("") + (post || blogIndex ? '<a href="/blog">Blog</a>' : "")}<a href="${anchorPrefix}#access">Early access</a></span>
  </div>
</footer>
</body>
</html>
`;
}

const scenaria = products.find(({ id }) => id === "scenaria");
assert.ok(scenaria);
const emotiona = products.find(({ id }) => id === "emotiona");
assert.ok(emotiona);
const pages: [string, string][] = [
  ["index", page(home())],
  ...products.map((product, index): [string, string] => [product.id, page(productPage(product, index), { product })]),
  ["blog", page(blog(), { blogIndex: true })],
  [calmOrWildMetadata.path, page(calmOrWild(card(emotiona)), { post: calmOrWildMetadata })],
  [goldMetadata.path, page(gold(card(scenaria)), { post: goldMetadata })],
  [belongMetadata.path, page(belong(card(scenaria)), { post: belongMetadata })],
  [onePictureMetadata.path, page(onePicture(card(scenaria)), { post: onePictureMetadata })],
  [breedMetadata.path, page(breed(card(emotiona)), { post: breedMetadata })],
];
for (const [name, html] of pages) {
  const file = new URL(`../site/${name}.html`, import.meta.url);
  const normalized = html.replace(/[ \t]+$/gm, "");
  if (process.argv.includes("--check")) {
    assert.ok(readFileSync(file, "utf8").replaceAll("\r\n", "\n") === normalized, `Regenerate ${name}.html with nx run site:pages`);
  } else {
    writeFileSync(file, normalized);
  }
}
