// The head script hears the page-change events before the first paint.
const ORDER = ['emotiona', 'scenaria', 'animatica', 'mechanaria'];
const SLIDE = 5.2;
const FINISHED = 4.6;
const POSTER = 3;
const root = document.documentElement;
root.classList.add('js');
const product = root.dataset.product;

/** @param {string} url */
function productOf(url) {
  const { origin, pathname } = new URL(url, location.href);
  return origin === location.origin ? ORDER.find((id) => pathname === '/'+id) : undefined;
}

/** @param {string} url */
function isHome(url) {
  const { origin, pathname } = new URL(url, location.href);
  return origin === location.origin && pathname === '/';
}

/** @param {Element} element @param {number} least */
function showing(element, least) {
  const rect = element.getBoundingClientRect();
  return Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 64) >= least;
}

const PARTS = { card: '', picture: '.pic', mark: '.mark', tag: '.tagc', name: 'h3' };
let settled = Promise.resolve();
let move = 0;

function clearMove() {
  delete root.dataset.vt;
  document.querySelectorAll('.away').forEach((element) => element.classList.remove('away'));
  document.querySelectorAll('.card').forEach((card) => {
    for (const part of Object.values(PARTS)) {
      const element = part ? card.querySelector(part) : card;
      if (element instanceof HTMLElement) element.style.viewTransitionName = '';
    }
  });
}

/** @param {string | undefined} id */
function nameCard(id) {
  const card = id && document.querySelector('.card[data-product="'+id+'"]');
  if (!card || !showing(card, 80)) return false;
  for (const [name, part] of Object.entries(PARTS)) {
    const element = part ? card.querySelector(part) : card;
    if (element instanceof HTMLElement) element.style.viewTransitionName = name;
  }
  for (const key of ['accent', 'tile', 'ground']) {
    root.style.setProperty('--vt-'+key, getComputedStyle(card).getPropertyValue('--'+key));
  }
  return true;
}

addEventListener('pageswap', (event) => {
  move += 1;
  clearMove();
  if (!event.viewTransition) return;
  const url = event.activation?.entry?.url;
  const to = url ? productOf(url) : undefined;
  let kind = 'fade';
  if (product && to) {
    kind = ORDER.indexOf(to) > ORDER.indexOf(product) ? 'next' : 'prev';
    if (scrollY > 60) {
      document.querySelectorAll('.product, .intro .mark, .intro h1, .sky, .hills').forEach((element) => element.classList.add('away'));
    }
  } else if (product && url && isHome(url)) {
    kind = 'close';
    document.querySelectorAll('.player .screen, .intro .mark, .intro .tagc, .intro h1')
      .forEach((element) => element.classList.toggle('away', !showing(element, 8)));
  } else if (isHome(location.href) && nameCard(to)) {
    kind = 'open';
  }
  root.dataset.vt = kind;
  sessionStorage.setItem('vt', kind);
});

addEventListener('pagereveal', (event) => {
  clearMove();
  let kind = sessionStorage.getItem('vt') ?? 'fade';
  sessionStorage.removeItem('vt');
  const fromUrl = window.navigation?.activation?.from?.url ?? document.referrer;
  const from = fromUrl ? productOf(fromUrl) : undefined;
  if (from && isHome(location.href)) root.classList.add('returned');
  if (!event.viewTransition) return;
  if (kind === 'close' && !nameCard(from)) kind = 'fade';
  root.dataset.vt = kind;
  const mine = ++move;
  // An interrupted move only clears its own names.
  const finish = () => { if (mine === move) clearMove(); };
  settled = event.viewTransition.finished.then(finish, finish);
});

/** @param {MouseEvent} event */
function goHome(event) {
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !product) return;
  const nav = window.navigation;
  if (!nav?.currentEntry) return;
  const past = nav.entries().slice(0, nav.currentEntry.index).reverse()
    .find((entry) => entry.url && isHome(entry.url));
  if (!past) return;
  event.preventDefault();
  nav.traverseTo(past.key);
}

/** @param {unknown} slide @returns {slide is [string, string, string, string]} */
function isSlide(slide) {
  return Array.isArray(slide) && slide.length === 4 && slide.every((value) => typeof value === 'string');
}

/** @template {Element} T @param {T | null} element @returns {T} */
function required(element) {
  if (!element) throw new Error('Missing carousel element');
  return element;
}

/** @param {unknown} value @returns {value is [string, string, string, string][]} */
function isSlides(value) {
  return Array.isArray(value) && value.every(isSlide);
}

/** @param {HTMLElement} box @param {string} id */
function player(box, id) {
  /** @type {unknown} */
  const data = JSON.parse(box.dataset.slides ?? '[]');
  if (!isSlides(data)) return;
  const slides = data;
  const video = required(box.querySelector('video'));
  const tabs = [...box.querySelectorAll('button')].filter((item) => item.getAttribute('role') === 'tab');
  if (tabs.length !== slides.length || !tabs.length) return;
  const button = required(box.querySelector('.pause'));
  const tablist = required(box.querySelector('.tabs'));
  const number = required(box.querySelector('.n'));
  const chip = required(box.querySelector('.chip'));
  const title = required(box.querySelector('.cap strong'));
  const caption = required(box.querySelector('.cap p span'));
  const view = required(box.querySelector('.view'));
  video.preload = 'auto';

  const still = matchMedia('(prefers-reduced-motion: reduce)');
  /** @type {null | AbortController | string} */
  let clip = null;
  /** @type {string | null} */
  let clipFile = null;
  let current = 0;
  let held = still.matches;
  let visitorPaused = false;
  let requested = false;
  let onScreen = false;
  let active = true;
  let moving = true;
  let failed = false;
  let playAttempt = 0;
  let playPending = false;
  let frame = 0;
  let paintedFrame = 0;
  let confirmedFrame = false;
  let reveal = 0;
  /** @type {number | null} */
  let seek = POSTER;

  /** @param {number} index */
  function show(index) {
    const slide = slides[index];
    const tab = tabs[index];
    if (!slide || !tab) return;
    current = index;
    const [label, badge, heading, copy] = slide;
    number.textContent = '0'+(index + 1)+' · '+label;
    chip.textContent = badge;
    title.textContent = heading;
    caption.textContent = copy;
    view.setAttribute('aria-labelledby', tab.id);
    video.setAttribute('aria-label', 'Recording: '+heading);
    tabs.forEach((item, key) => {
      item.setAttribute('aria-selected', String(key === index));
      item.tabIndex = key === index ? 0 : -1;
    });
  }

  function paint() {
    const time = video.currentTime;
    if (seek === null && !video.seeking) {
      const index = Math.min(Math.floor(time / SLIDE + 1e-4), slides.length - 1);
      if (index !== current) show(index);
    }
    // Check video.paused first so still.matches is not read on every playing frame (Chromium drops its change event).
    const progress = video.paused && still.matches ? 1 : Math.max(0, Math.min((time - current * SLIDE) / SLIDE, 1));
    tabs.forEach((tab, index) => tab.style.setProperty('--p', index === current ? progress.toFixed(4) : '0'));
  }

  function loop() {
    paint();
    frame = video.paused ? 0 : requestAnimationFrame(loop);
  }

  function label() {
    button.classList.toggle('on', !held);
    button.setAttribute('aria-label', held ? 'Play' : 'Pause');
  }

  function pause() {
    playAttempt += 1;
    playPending = false;
    video.pause();
    cancelAnimationFrame(frame);
    frame = 0;
  }

  /** @param {number} time */
  function revealFrame(time) {
    confirmedFrame = false;
    if (typeof video.requestVideoFrameCallback !== 'function') return;
    if (paintedFrame) video.cancelVideoFrameCallback(paintedFrame);
    // Keep the matching 3 s poster through source assignment and the initial seek.
    paintedFrame = video.requestVideoFrameCallback(function ready(_now, metadata) {
      if (metadata.mediaTime + 0.15 < time) {
        paintedFrame = video.requestVideoFrameCallback(ready);
        return;
      }
      paintedFrame = 0;
      confirmedFrame = true;
      revealDecodedFrame();
    });
  }

  function revealDecodedFrame() {
    if (seek !== null || video.seeking || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      video.classList.contains('painted')) return;
    if (typeof video.requestVideoFrameCallback === 'function') {
      if (confirmedFrame) video.classList.add('painted');
      return;
    }
    const source = clip;
    // Older WebKit exposes seek completion but no video frame callback.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (source === clip && typeof clip === 'string' && seek === null &&
        !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        video.classList.add('painted');
      }
    }));
  }

  async function loadClip() {
    const controller = new AbortController();
    clip = controller;
    clipFile ??= id + (matchMedia('(max-width: 699.98px)').matches ? '-phone' : '') + '.mp4';
    try {
      const response = await fetch('/clips/' + clipFile, { signal: controller.signal });
      if (!response.ok) throw new Error('Clip request failed');
      const bytes = await response.arrayBuffer();
      if (clip !== controller) return;
      clip = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
      video.src = clip;
      sync();
    } catch {
      if (clip !== controller) return;
      clip = null;
      failed = true;
      held = true;
      sync();
    }
  }

  function sync() {
    label();
    if (!active || moving || !onScreen || document.hidden) {
      pause();
      return;
    }
    if (held) pause();
    if (clip === null && !failed && (!held || requested)) void loadClip();
    if (typeof clip !== 'string') return;

    // Some browsers defer metadata until play() is called. Only the seek waits.
    if (seek !== null && video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      if (!video.classList.contains('painted')) revealFrame(seek);
      if (video.currentTime !== seek) video.currentTime = seek;
      seek = null;
    }
    revealDecodedFrame();
    if (held) {
      paint();
    } else if (!playPending && video.paused) {
      const attempt = ++playAttempt;
      playPending = true;
      video.play().then(() => {
        if (attempt === playAttempt) playPending = false;
      }, () => {
        if (attempt !== playAttempt) return;
        failed = true;
        held = true;
        sync();
      });
    }
  }

  /** @param {number} index */
  function go(index) {
    requested = true;
    failed = false;
    visitorPaused = false;
    held = still.matches;
    show(index);
    seek = index * SLIDE + (still.matches ? FINISHED : 0);
    paint();
    sync();
  }

  tabs.forEach((tab, index) => tab.addEventListener('click', () => go(index)));
  tablist.addEventListener('keydown', (event) => {
    if (!(event instanceof KeyboardEvent) || event.altKey || event.ctrlKey || event.metaKey) return;
    const count = tabs.length;
    const index = { ArrowRight: (current + 1) % count, ArrowLeft: (current + count - 1) % count, Home: 0, End: count - 1 }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    go(index);
    tabs[index]?.focus();
  });
  button.addEventListener('click', () => {
    requested = true;
    failed = false;
    visitorPaused = !held;
    held = visitorPaused;
    sync();
  });

  video.addEventListener('loadedmetadata', sync);
  video.addEventListener('loadeddata', sync);
  video.addEventListener('seeked', sync);
  video.addEventListener('playing', () => {
    revealDecodedFrame();
    if (!frame) loop();
  });
  video.addEventListener('pause', () => { cancelAnimationFrame(frame); frame = 0; });
  video.addEventListener('error', () => {
    if (typeof clip !== 'string') return;
    clearClip();
    failed = true;
    held = true;
    seek = still.matches ? current * SLIDE + FINISHED : current === 0 ? POSTER : current * SLIDE;
    sync();
  });

  still.addEventListener('change', () => {
    if (still.matches) held = true;
    else if (!visitorPaused && !failed) held = false;
    sync();
    paint();
  });
  document.addEventListener('visibilitychange', sync);
  new IntersectionObserver(([entry]) => {
    onScreen = (entry?.intersectionRatio ?? 0) >= 0.35;
    sync();
  }, { threshold: 0.35 }).observe(video.parentElement ?? video);

  function afterMove() {
    moving = true;
    const thisReveal = ++reveal;
    requestAnimationFrame(() => {
      void settled.then(() => {
        if (reveal !== thisReveal) return;
        moving = false;
        sync();
      });
    });
  }

  function clearClip() {
    pause();
    if (clip instanceof AbortController) clip.abort();
    if (typeof clip === 'string') URL.revokeObjectURL(clip);
    clip = null;
    if (paintedFrame) video.cancelVideoFrameCallback(paintedFrame);
    paintedFrame = 0;
    confirmedFrame = false;
    video.classList.remove('painted');
    video.removeAttribute('src');
    video.load();
  }

  addEventListener('pagehide', () => {
    active = false;
    reveal += 1;
    if (typeof clip === 'string') {
      seek ??= video.readyState >= HTMLMediaElement.HAVE_METADATA ? video.currentTime : POSTER;
    }
    clearClip();
  });
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    active = true;
    afterMove();
  });

  label();
  paint();
  afterMove();
}

/** @param {HTMLElement} box */
function timelapse(box) {
  const video = required(box.querySelector('video'));
  const control = box.querySelector('button.pause');
  const source = video.src;
  if (!(control instanceof HTMLButtonElement) || !control.hidden || !source || typeof IntersectionObserver !== 'function') return;
  const button = control;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const poster = video.getAttribute('poster') ?? '';
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  /** @type {boolean | undefined} */
  let wanted;
  /** @type {AbortController | string | undefined} */
  let clip;
  let active = true;
  let near = false;
  let onScreen = false;
  let automaticPauses = 0;

  /** @param {boolean} playing */
  function label(playing) {
    button.classList.toggle('on', playing);
    button.setAttribute('aria-label', playing ? 'Pause the timelapse' : 'Play the timelapse');
  }

  function updatePoster() {
    if (!video.played.length) video.poster = still.matches ? video.dataset.end ?? poster : poster;
  }

  function fallback() {
    listeners.abort();
    proximity.disconnect();
    visibility.disconnect();
    if (typeof clip === 'string') URL.revokeObjectURL(clip);
    clip = undefined;
    video.src = source;
    video.controls = true;
    button.hidden = true;
  }

  async function loadClip() {
    const request = new AbortController();
    clip = request;
    try {
      const response = await fetch(source, { signal: request.signal });
      if (!response.ok) throw new Error('Timelapse request failed');
      const bytes = await response.arrayBuffer();
      if (clip !== request) return;
      // A local blob can seek even when the host serves no byte ranges.
      clip = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
      video.src = clip;
    } catch {
      if (clip === request) fallback();
      return;
    }
    sync();
  }

  function sync() {
    if (listeners.signal.aborted) return;
    const play = wanted ?? !still.matches;
    if (active && play && near && !clip) void loadClip();
    if (!active || !play || !onScreen || document.hidden) {
      if (!video.paused) {
        automaticPauses += 1;
        video.pause();
      }
    } else if (typeof clip === 'string' && video.paused) {
      void video.play().catch((error) => {
        if (!active || listeners.signal.aborted || !video.paused ||
          (error instanceof DOMException && error.name === 'AbortError')) return;
        wanted = false;
        label(false);
      });
    }
  }

  const proximity = new IntersectionObserver((entries) => {
    near = entries.at(-1)?.isIntersecting ?? false;
    sync();
  }, { rootMargin: '200px' });
  const visibility = new IntersectionObserver((entries) => {
    onScreen = (entries.at(-1)?.intersectionRatio ?? 0) >= 0.4;
    sync();
  }, { threshold: 0.4 });

  video.removeAttribute('src');
  video.load();
  video.controls = false;
  button.hidden = false;
  updatePoster();
  proximity.observe(video);
  visibility.observe(video);

  const playing = () => label(!video.paused);
  video.addEventListener('play', playing, options);
  video.addEventListener('playing', playing, options);
  video.addEventListener('pause', () => {
    label(false);
    if (automaticPauses) automaticPauses -= 1;
    else if (onScreen) wanted = false;
  }, options);
  video.addEventListener('error', () => {
    if (typeof clip === 'string') fallback();
  }, options);
  button.addEventListener('click', () => {
    wanted = !button.classList.contains('on');
    if (wanted && !onScreen) video.scrollIntoView({ block: 'center' });
    sync();
  }, options);
  still.addEventListener('change', () => {
    if (still.matches && wanted) wanted = undefined;
    updatePoster();
    sync();
  }, options);
  document.addEventListener('visibilitychange', sync, options);
  addEventListener('pagehide', () => {
    active = false;
    if (clip instanceof AbortController) {
      const request = clip;
      clip = undefined;
      request.abort();
    }
    sync();
  }, options);
  addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    active = true;
    sync();
  }, options);
}

document.addEventListener('DOMContentLoaded', () => {
  setupSignup();
  const play = document.querySelector('.teaser .play');
  if (play instanceof HTMLAnchorElement) teaser(play);
  const box = document.querySelector('.player');
  if (box instanceof HTMLElement && product) player(box, product);
  const lapse = document.querySelector('.lapse');
  if (lapse instanceof HTMLElement) timelapse(lapse);

  document.querySelectorAll('a[href="/"]').forEach((link) => {
    if (link instanceof HTMLAnchorElement) link.addEventListener('click', goHome);
  });

  const menu = document.querySelector('details.signin');
  if (menu instanceof HTMLDetailsElement) {
    document.addEventListener('click', (event) => {
      if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    });
    menu.addEventListener('focusout', (event) => {
      if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) menu.open = false;
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return;
    const rel = { ArrowLeft: 'prev', ArrowRight: 'next' }[event.key];
    if (!rel || !(event.target instanceof Element) || event.target.closest('input, textarea, select, video, [role=tablist], .signin')) return;
    // The arrow keys pan a zoomed page.
    if (root.scrollWidth > root.clientWidth || (window.visualViewport?.scale ?? 1) > 1) return;
    const link = document.querySelector('a[rel="'+rel+'"]');
    if (link instanceof HTMLAnchorElement) link.click();
  });
});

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

function setupSignup() {
  // The forms also work without this script: they then post to /api/signup
  // directly, and the page they come back to shows the success line.
  for (const form of /** @type {NodeListOf<HTMLFormElement>} */ (
    document.querySelectorAll('[data-signup]')
  )) {
    const email = /** @type {HTMLInputElement} */ (form.querySelector('[name="email"]'));
    const company = /** @type {HTMLInputElement} */ (form.querySelector('[name="company"]'));
    const button = /** @type {HTMLButtonElement} */ (form.querySelector('button'));
    const message = /** @type {HTMLElement} */ (form.querySelector('.done'));
    const label = button.textContent;

    /** @param {string} text @param {boolean} [isError] */
    const show = (text, isError = false) => {
      message.classList.toggle('error', isError);
      message.textContent = text;
    };

    const clear = () => {
      message.textContent = '';
      email.removeAttribute('aria-invalid');
      email.removeAttribute('aria-describedby');
    };

    const showInvalid = () => {
      show('Enter a valid email address.', true);
      email.setAttribute('aria-invalid', 'true');
      email.setAttribute('aria-describedby', message.id);
      email.focus();
    };

    const post = async () => {
      try {
        const response = await fetch(form.action, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: email.value, company: company.value }),
        });
        if (response.ok) return 'joined';
        const { error } = await response.json();
        return error === 'invalid_email' ? 'invalid' : 'failed';
      } catch {
        return 'failed';
      }
    };

    // This script shows its own messages instead of the browser's.
    form.noValidate = true;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!email.checkValidity()) {
        showInvalid();
        return;
      }

      clear();
      button.disabled = true;
      button.textContent = 'Sending…';
      const result = await post();
      button.disabled = false;
      button.textContent = label;

      if (result === 'joined') {
        form.classList.add('sent');
        show(message.dataset.success ?? '');
        message.focus(); // The control that had focus is gone.
      } else if (result === 'invalid') {
        showInvalid();
      } else {
        show('That didn’t go through. Please try again.', true);
      }
    });
  }
}
