import { mountVersionPlayer, type ActivePlayer } from "./player-mount.js";

type VersionItem = {
  slotId: string;
  clip: Movement;
};

type JudgeCase = {
  itemId: string;
  subjectName: string;
  request: string;
  rig: Rig;
  imageUrls: Record<string, string>;
  versions: VersionItem[];
};

type SavedAnswer = {
  itemId: string;
  keptSlots: string[];
  none: boolean;
  updatedAt: string;
};

type CasesResponse = {
  notice: string | null;
  items: JudgeCase[];
  answers: Record<string, SavedAnswer>;
};

type Tab2Subject = {
  id: string;
  name: string;
  imageUrl: string;
  markedJoints: { id: string; name: string; x: number; y: number }[];
};

type Tab2Pair = {
  id: string;
  subjectName: string;
  beforeUrl: string;
  afterUrl: string;
  listedChanges: string[];
};

import { z } from "zod";
import type { Movement, Rig } from "@slotbench/motion";

let casesData: CasesResponse | null = null;
let currentIndex = 0;
let playing = true;
let clockStartMs = performance.now();
let pausedElapsedMs = 0;
let rafId: number | null = null;
let activePlayers: ActivePlayer[] = [];
let tab2Loaded = false;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function destroyActivePlayers() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  for (const p of activePlayers) {
    try {
      p.player.destroy();
    } catch {
      // ignore cleanup errors
    }
    try {
      p.app.destroy(true, { children: true });
    } catch {
      // ignore cleanup errors
    }
  }
  activePlayers = [];
}

function startAnimationLoop() {
  if (rafId !== null) cancelAnimationFrame(rafId);
  const tick = (now: number) => {
    if (playing) {
      const elapsed = now - clockStartMs;
      for (const ap of activePlayers) {
        const t = ap.looping
          ? elapsed % Math.max(ap.durationMs, 1)
          : elapsed % (ap.durationMs + 400);
        ap.player.draw(Math.min(t, ap.durationMs));
      }
      rafId = requestAnimationFrame(tick);
    }
  };
  if (playing) {
    rafId = requestAnimationFrame(tick);
  }
}

async function saveJudgment(
  itemId: string,
  keptSlots: string[],
  none: boolean,
) {
  const res = await fetch("/api/judge", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ itemId, keptSlots, none }),
  });
  if (res.ok && casesData) {
    const saved = z
      .object({
        itemId: z.string(),
        keptSlots: z.array(z.string()),
        none: z.boolean(),
        updatedAt: z.string(),
      })
      .parse(await res.json());
    casesData.answers[itemId] = saved;
    renderCurrentCaseControls();
  }
}

function renderCurrentCaseControls() {
  if (!casesData) return;
  const item = casesData.items[currentIndex];
  if (!item) return;
  const ans = casesData.answers[item.itemId];
  const answeredCount = Object.keys(casesData.answers).length;
  const progressEl = document.getElementById("progress-line");
  if (progressEl) {
    progressEl.textContent = `${currentIndex + 1} of ${casesData.items.length} (${answeredCount} judged)`;
  }
  for (const v of item.versions) {
    const btn = document.querySelector<HTMLButtonElement>(
      `button[data-slot="${v.slotId}"]`,
    );
    if (btn) {
      const active = Boolean(
        ans && !ans.none && ans.keptSlots.includes(v.slotId),
      );
      btn.classList.toggle("selected", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  }
  const noneBtn = document.getElementById("btn-none");
  if (noneBtn) {
    const active = Boolean(ans?.none);
    noneBtn.classList.toggle("selected", active);
    noneBtn.setAttribute("aria-pressed", String(active));
  }
}

async function renderCase(index: number) {
  if (!casesData || casesData.items.length === 0) return;
  currentIndex = Math.max(0, Math.min(index, casesData.items.length - 1));
  const item = casesData.items[currentIndex]!;
  destroyActivePlayers();

  const titleEl = document.getElementById("case-subject");
  const reqEl = document.getElementById("case-request");
  if (titleEl) titleEl.textContent = item.subjectName;
  if (reqEl) reqEl.textContent = item.request;

  const grid = document.getElementById("versions-grid");
  if (!grid) return;
  grid.innerHTML = "";

  const hosts: { host: HTMLElement; v: VersionItem }[] = [];
  for (const v of item.versions) {
    const card = el("div", "version-card");
    const stageHost = el("div", "stage-host");
    const btn = el("button", "keep-btn", `Keep ${v.slotId}`);
    btn.type = "button";
    btn.dataset.slot = v.slotId;
    btn.addEventListener("click", () => {
      const prev = casesData?.answers[item.itemId];
      const currentKept = prev && !prev.none ? [...prev.keptSlots] : [];
      const nextKept = currentKept.includes(v.slotId)
        ? currentKept.filter((s) => s !== v.slotId)
        : [...currentKept, v.slotId];
      void saveJudgment(item.itemId, nextKept, false);
    });
    card.appendChild(stageHost);
    card.appendChild(btn);
    grid.appendChild(card);
    hosts.push({ host: stageHost, v });
  }

  renderCurrentCaseControls();

  playing = true;
  pausedElapsedMs = 0;
  clockStartMs = performance.now();
  const playBtn = document.getElementById("btn-play-pause");
  if (playBtn) playBtn.textContent = "Pause";

  const players = await Promise.all(
    hosts.map(({ host, v }) =>
      mountVersionPlayer(host, item.rig, v.clip, item.imageUrls),
    ),
  );
  activePlayers = players;
  startAnimationLoop();
}

async function loadTab2() {
  if (tab2Loaded) return;
  tab2Loaded = true;
  const host = document.getElementById("tab2-content");
  if (!host) return;
  host.textContent = "Loading...";
  const res = await fetch("/api/tab2");
  if (!res.ok) {
    host.textContent = "Could not load joints and picture pairs.";
    return;
  }
  const data = z
    .object({
      subjects: z.array(z.custom<Tab2Subject>()),
      pairs: z.array(z.custom<Tab2Pair>()),
    })
    .parse(await res.json());
  host.innerHTML = "";

  const jointsHeading = el(
    "h2",
    "tab2-heading",
    "Marked Joints (Click to adjust)",
  );
  host.appendChild(jointsHeading);

  const subjGrid = el("div", "tab2-grid");
  for (const subj of data.subjects) {
    const card = el("div", "tab2-card");
    card.appendChild(el("div", "tab2-title", subj.name));
    const wrap = el("div", "joint-canvas-wrap");
    const img = el("img", "joint-img");
    img.src = subj.imageUrl;
    img.alt = subj.name;
    wrap.appendChild(img);

    const dotsLayer = el("div", "joint-dots");
    let selectedJointIdx = 0;
    const select = el("select", "joint-select");
    subj.markedJoints.forEach((j, idx) => {
      const opt = el("option", undefined, `${j.name} (${j.x}, ${j.y})`);
      opt.value = String(idx);
      select.appendChild(opt);
    });
    select.addEventListener("change", () => {
      selectedJointIdx = Number(select.value);
    });

    const renderDots = () => {
      dotsLayer.innerHTML = "";
      subj.markedJoints.forEach((j, idx) => {
        const dot = el(
          "div",
          idx === selectedJointIdx ? "joint-dot active" : "joint-dot",
        );
        dot.style.left = `${(j.x / 768) * 100}%`;
        dot.style.top = `${(j.y / 768) * 100}%`;
        dot.title = `${j.name}: (${j.x}, ${j.y})`;
        dotsLayer.appendChild(dot);
      });
    };
    renderDots();

    wrap.addEventListener("click", (ev) => {
      const rect = wrap.getBoundingClientRect();
      const x = Math.round(((ev.clientX - rect.left) / rect.width) * 768);
      const y = Math.round(((ev.clientY - rect.top) / rect.height) * 768);
      const j = subj.markedJoints[selectedJointIdx];
      if (!j) return;
      j.x = Math.max(0, Math.min(768, x));
      j.y = Math.max(0, Math.min(768, y));
      const opt = select.options[selectedJointIdx];
      if (opt) opt.textContent = `${j.name} (${j.x}, ${j.y})`;
      renderDots();
      void fetch("/api/tab2/joints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjectId: subj.id,
          markedJoints: subj.markedJoints,
        }),
      });
    });

    wrap.appendChild(dotsLayer);
    card.appendChild(select);
    card.appendChild(wrap);
    subjGrid.appendChild(card);
  }
  host.appendChild(subjGrid);

  const pairsHeading = el(
    "h2",
    "tab2-heading",
    "Picture Pairs (Edit listed changes)",
  );
  host.appendChild(pairsHeading);

  const pairGrid = el("div", "tab2-grid");
  for (const pp of data.pairs) {
    const card = el("div", "tab2-card");
    card.appendChild(el("div", "tab2-title", pp.subjectName));
    const imgs = el("div", "pair-imgs");
    const img1 = el("img", "pair-img");
    img1.src = pp.beforeUrl;
    img1.alt = `${pp.subjectName} before`;
    const img2 = el("img", "pair-img");
    img2.src = pp.afterUrl;
    img2.alt = `${pp.subjectName} after`;
    imgs.appendChild(img1);
    imgs.appendChild(img2);
    card.appendChild(imgs);

    const textarea = el("textarea", "pair-textarea");
    textarea.rows = 4;
    textarea.value = pp.listedChanges.join("\n");
    const saveBtn = el("button", "nav-btn", "Save list");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => {
      const listedChanges = textarea.value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      void (async () => {
        await fetch("/api/tab2/pairs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pairId: pp.id, listedChanges }),
        });
        saveBtn.textContent = "Saved";
        setTimeout(() => {
          saveBtn.textContent = "Save list";
        }, 1200);
      })();
    });
    card.appendChild(textarea);
    card.appendChild(saveBtn);
    pairGrid.appendChild(card);
  }
  host.appendChild(pairGrid);
}

async function init() {
  const res = await fetch("/api/cases");
  casesData = z
    .object({
      notice: z.string().nullable(),
      items: z.array(z.custom<JudgeCase>()),
      answers: z.record(z.string(), z.custom<SavedAnswer>()),
    })
    .parse(await res.json());

  const noticeEl = document.getElementById("notice-banner");
  if (noticeEl) {
    if (casesData.notice) {
      noticeEl.textContent = casesData.notice;
      noticeEl.style.display = "block";
    } else {
      noticeEl.style.display = "none";
    }
  }

  document.getElementById("btn-play-pause")?.addEventListener("click", () => {
    const btn = document.getElementById("btn-play-pause");
    if (playing) {
      playing = false;
      pausedElapsedMs = performance.now() - clockStartMs;
      if (btn) btn.textContent = "Play";
    } else {
      playing = true;
      clockStartMs = performance.now() - pausedElapsedMs;
      if (btn) btn.textContent = "Pause";
      startAnimationLoop();
    }
  });

  document.getElementById("btn-replay")?.addEventListener("click", () => {
    pausedElapsedMs = 0;
    clockStartMs = performance.now();
    playing = true;
    const btn = document.getElementById("btn-play-pause");
    if (btn) btn.textContent = "Pause";
    for (const ap of activePlayers) {
      ap.player.draw(0);
    }
    startAnimationLoop();
  });

  document.getElementById("btn-none")?.addEventListener("click", () => {
    const item = casesData?.items[currentIndex];
    if (!item) return;
    void saveJudgment(item.itemId, [], true);
  });

  document.getElementById("btn-prev")?.addEventListener("click", () => {
    void renderCase(currentIndex - 1);
  });

  document.getElementById("btn-next")?.addEventListener("click", () => {
    void renderCase(currentIndex + 1);
  });

  const tab1Btn = document.getElementById("tab-judge");
  const tab2Btn = document.getElementById("tab-optional");
  const tab1Panel = document.getElementById("panel-judge");
  const tab2Panel = document.getElementById("panel-optional");

  tab1Btn?.addEventListener("click", () => {
    tab1Btn.classList.add("active");
    tab2Btn?.classList.remove("active");
    if (tab1Panel) tab1Panel.style.display = "block";
    if (tab2Panel) tab2Panel.style.display = "none";
  });

  tab2Btn?.addEventListener("click", () => {
    tab2Btn.classList.add("active");
    tab1Btn?.classList.remove("active");
    if (tab1Panel) tab1Panel.style.display = "none";
    if (tab2Panel) tab2Panel.style.display = "block";
    void loadTab2();
  });

  // Start on first unjudged item if any
  const firstUnjudged = casesData.items.findIndex(
    (it) => !casesData?.answers[it.itemId],
  );
  await renderCase(firstUnjudged >= 0 ? firstUnjudged : 0);
}

void init();
