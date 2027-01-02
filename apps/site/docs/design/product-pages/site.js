// Loaded in the head so the page-change events are heard before the first paint.
const ORDER = ['emotiona', 'scenaria', 'animatica', 'mechanaria'];
const SLIDE = 5.2;
const FINISHED = 4.6;
const POSTER = 3; // The poster is the clip at 3 s, so play picks up from the picture on screen.
const root = document.documentElement;
root.classList.add('js');

/* ---- Moving between pages ----
   Both pages learn the kind of move (see site.css) just before they are pictured. The page
   being left also tells the next one, because only it knows whether the card was in view. */
const productOf = (url) => ORDER.find((id) => new URL(url, location.href).pathname.endsWith(`/${id}.html`));
const isHome = (url) => /\/(index\.html)?$/.test(new URL(url, location.href).pathname);
const showing = (el, least = 1) => { const r = el.getBoundingClientRect(); return Math.min(r.bottom, innerHeight) - Math.max(r.top, 64) >= least; };
const PARTS = { card: '', picture: '.pic', mark: '.mark', tag: '.tagc', name: 'h3' };
let settled = Promise.resolve();
let move = 0;

function clearMove() {
  delete root.dataset.vt;
  document.querySelectorAll('.away').forEach((el) => el.classList.remove('away'));
  document.querySelectorAll('.card').forEach((card) => Object.values(PARTS).forEach((part) => {
    (part ? card.querySelector(part) : card).style.viewTransitionName = '';
  }));
}
// Gives the shared names to this product's card, if enough of it is on screen.
function nameCard(id) {
  const card = id && document.querySelector(`.card[data-product="${id}"]`);
  if (!card || !showing(card, 80)) return false;
  for (const [name, part] of Object.entries(PARTS)) (part ? card.querySelector(part) : card).style.viewTransitionName = name;
  for (const key of ['accent', 'tile', 'ground']) root.style.setProperty(`--vt-${key}`, getComputedStyle(card).getPropertyValue(`--${key}`));
  return true;
}
const along = (from, to) => (ORDER.indexOf(to) > ORDER.indexOf(from) ? 'next' : 'prev');

addEventListener('pageswap', (e) => {
  move += 1;
  clearMove();
  if (!e.viewTransition) return;
  const url = e.activation?.entry?.url;
  const here = root.dataset.product, to = url && productOf(url);
  let kind = 'fade';
  if (here && to) {
    kind = along(here, to);
    if (scrollY > 60) document.querySelectorAll('.product, .intro .mark, .intro h1, .sky, .hills').forEach((el) => el.classList.add('away'));
  } else if (here && url && isHome(url)) {
    kind = 'close';
    document.querySelectorAll('.player video, .intro .mark, .intro .tagc, .intro h1').forEach((el) => el.classList.toggle('away', !showing(el, 8)));
  } else if (!here && nameCard(to)) kind = 'open';
  root.dataset.vt = kind;
  sessionStorage.setItem('vt', kind);
});

addEventListener('pagereveal', (e) => {
  clearMove();
  let kind = sessionStorage.getItem('vt') ?? 'fade';
  sessionStorage.removeItem('vt');
  const fromUrl = window.navigation?.activation?.from?.url ?? document.referrer;
  const from = fromUrl && productOf(fromUrl);
  if (from && !root.dataset.product) root.classList.add('returned');
  if (!e.viewTransition) return;
  if (kind === 'close' && !nameCard(from)) kind = 'fade';
  root.dataset.vt = kind;
  const mine = ++move;
  // A second move may start before this one ends; then the names on the page are its own.
  settled = e.viewTransition.finished.catch(() => {}).then(() => { if (mine === move) clearMove(); });
});

// The Slotbench mark goes back to the home page the reader left, where they left it.
function goHome(e) {
  if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !window.navigation?.entries) return;
  const past = navigation.entries().slice(0, navigation.currentEntry.index).reverse().find((entry) => entry.url && isHome(entry.url));
  if (!past || !root.dataset.product) return;
  e.preventDefault();
  navigation.traverseTo(past.key);
}

/* ---- Carousel ---- */
function player(box) {
  const slides = JSON.parse(box.dataset.slides);
  const video = box.querySelector('video');
  const tabs = [...box.querySelectorAll('[role=tab]')];
  const button = box.querySelector('.pause');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let current = 0, visible = false, held = still.matches, frame = 0, moving = true, started = false;

  video.controls = false;
  video.muted = true;

  const show = (i) => {
    if (i === current) return;
    current = i;
    const [tab, chip, title, text] = slides[i];
    box.querySelector('.n').textContent = `0${i + 1} · ${tab}`;
    box.querySelector('.chip').textContent = chip;
    box.querySelector('.cap strong').textContent = title;
    box.querySelector('.cap p span').textContent = text;
    box.querySelector('.view').setAttribute('aria-labelledby', tabs[i].id);
    video.setAttribute('aria-label', `Recording: ${title}`);
    tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === i)); t.tabIndex = k === i ? 0 : -1; });
  };
  const paint = () => {
    const t = video.currentTime;
    show(Math.min(Math.floor(t / SLIDE + 1e-4), slides.length - 1));
    const part = still.matches && video.paused ? 1 : Math.min((t - current * SLIDE) / SLIDE, 1);
    tabs.forEach((tab, k) => tab.style.setProperty('--p', k === current ? part.toFixed(4) : 0));
  };
  const loop = () => { paint(); frame = video.paused ? 0 : requestAnimationFrame(loop); };
  const sync = () => {
    if (moving) return;
    if (visible && !held) {
      // A play request that the browser refuses, or that a pause overtakes, leaves the poster and the Play button.
      video.play().catch((error) => { if (error.name !== 'AbortError') { held = true; label(); } });
    } else video.pause();
  };
  const label = () => {
    button.classList.toggle('on', !held);
    button.setAttribute('aria-label', held ? 'Play' : 'Pause');
  };
  const go = (i) => {
    held = still.matches;
    started = true;
    video.currentTime = i * SLIDE + (still.matches ? FINISHED : 0);
    label(); sync(); paint();
  };

  tabs.forEach((tab, i) => tab.addEventListener('click', () => go(i)));
  box.querySelector('.tabs').addEventListener('keydown', (e) => {
    const n = tabs.length;
    const to = { ArrowRight: (current + 1) % n, ArrowLeft: (current + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    go(to);
    tabs[to].focus();
  });
  button.addEventListener('click', () => { held = !held; label(); sync(); });
  video.addEventListener('play', () => { if (!frame) loop(); });
  video.addEventListener('seeked', paint);
  still.addEventListener('change', () => { held = still.matches; label(); sync(); paint(); });
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }, { threshold: 0.35 }).observe(video);
  addEventListener('pageshow', (e) => { if (e.persisted) sync(); });
  label(); paint();
  // Wait for the first frame, when any page transition is known, and then for its end.
  requestAnimationFrame(() => settled.then(() => {
    moving = false;
    if (!started && !still.matches) video.currentTime = POSTER;
    sync();
  }));
}

/** Without this script the picture is a link to YouTube. @param {HTMLAnchorElement} link */
function teaser(link) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = link.className;
  button.append(...link.childNodes);
  button.addEventListener('click', () => {
    const frame = document.createElement('iframe');
    frame.title = 'Slotbench teaser, YouTube player';
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.referrerPolicy = 'strict-origin-when-cross-origin'; // YouTube refuses to play without a referrer.
    frame.src = 'https://www.youtube-nocookie.com/embed/'+new URL(link.href).searchParams.get('v')+'?autoplay=1&playsinline=1&rel=0';
    button.replaceWith(frame);
    frame.focus();
  });
  link.replaceWith(button);
}

document.addEventListener('DOMContentLoaded', () => {
  const play = document.querySelector('.teaser .play');
  if (play instanceof HTMLAnchorElement) teaser(play);
  document.querySelectorAll('.player').forEach(player);

  // Nothing is ever sent from this prototype.
  document.querySelectorAll('[data-signup]').forEach((form) => form.addEventListener('submit', (e) => {
    e.preventDefault();
    form.classList.add('sent');
    const done = form.querySelector('.done');
    done.textContent = 'Thanks. You’re on the list. (Prototype: nothing was sent.)';
    done.focus({ preventScroll: true });
  }));

  document.querySelectorAll('a[href="./"]').forEach((a) => a.addEventListener('click', goHome));

  const menu = document.querySelector('.signin');
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
  menu.addEventListener('focusout', (e) => { if (e.relatedTarget && !menu.contains(e.relatedTarget)) menu.open = false; });

  // Left and right move along the bench, unless the keys already mean something here.
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return;
    const rel = { ArrowLeft: 'prev', ArrowRight: 'next' }[e.key];
    if (!rel || e.target.closest('input, textarea, select, video, [role=tablist], .signin')) return;
    if (root.scrollWidth > root.clientWidth || (window.visualViewport?.scale ?? 1) > 1) return; // The keys pan a zoomed page.
    document.querySelector(`.pn a[rel=${rel}]`)?.click();
  });
});
