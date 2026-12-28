import { z } from "zod";
import type { Movement, Rig } from "@slotbench/motion";
import { mountVersionPlayer, type ActivePlayer } from "./player-mount.js";

type VersionItem = {
  slotId: string;
  clip: Movement | null;
};

type JudgeCase = {
  itemId: string;
  subjectName: string;
  request: string;
  rig: Rig;
  imageUrls: Record<string, string>;
  fitFactor?: number;
  versions: VersionItem[];
};

type SavedAnswer = {
  itemId: string;
  keptSlots: string[];
  none: boolean;
  revision: number;
  updatedAt: string;
};

type JudgeRound = {
  roundIndex: number;
  optional?: boolean;
  items: JudgeCase[];
};

type CasesResponse = {
  rounds: JudgeRound[];
  answers: Record<string, SavedAnswer>;
};

type Draft = {
  keptSlots: string[];
  baseRevision: number;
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

const DraftSchema = z.object({
  keptSlots: z.array(z.string()),
  baseRevision: z.number().int().min(0),
});

const SavedAnswerSchema = z.object({
  itemId: z.string(),
  keptSlots: z.array(z.string()),
  none: z.boolean(),
  revision: z.number(),
  updatedAt: z.string(),
});

let casesData: CasesResponse | null = null;
let currentRoundIndex = 0;
let currentIndex = 0;
let playing = true;
let clockStartMs = performance.now();
let pausedElapsedMs = 0;
let rafId: number | null = null;
let activePlayers: ActivePlayer[] = [];
let tab2Loaded = false;
let saving = false;
let pendingRetryKind: "next" | "none" | "finish" | null = null;
let unsavedNoneItemId: string | null = null;
let renderCaseSeq = 0;

function draftKey(itemId: string): string {
  return `judge-draft:${itemId}`;
}

function loadDraft(itemId: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(itemId));
    if (!raw) return null;
    return DraftSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveDraft(itemId: string, draft: Draft) {
  try {
    localStorage.setItem(draftKey(itemId), JSON.stringify(draft));
  } catch {
    // ignore storage quota errors
  }
}

function clearDraft(itemId: string) {
  try {
    localStorage.removeItem(draftKey(itemId));
  } catch {
    // ignore
  }
}

function isJudged(ans: SavedAnswer | undefined): boolean {
  return Boolean(ans && (ans.none || ans.keptSlots.length > 0));
}

function isItemDone(itemId: string): boolean {
  if (loadDraft(itemId) !== null) return false;
  return isJudged(casesData?.answers[itemId]);
}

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

function showSaveError(msg: string | null, retryable = true) {
  const box = document.getElementById("save-error");
  const textEl = document.getElementById("save-error-text");
  const retryBtn = document.getElementById("btn-retry-save");
  if (!box || !textEl) return;
  if (!msg) {
    box.style.display = "none";
    return;
  }
  textEl.textContent = msg;
  if (retryBtn) {
    retryBtn.style.display = retryable ? "inline-block" : "none";
  }
  box.style.display = "block";
}

function setLocked(locked: boolean) {
  saving = locked;
  const statusEl = document.getElementById("saving-status");
  if (statusEl) {
    statusEl.style.display = locked ? "block" : "none";
  }
  const ids = [
    "btn-none",
    "btn-next",
    "btn-prev",
    "btn-round-1",
    "btn-round-2",
    "tab-judge",
    "tab-optional",
    "btn-another-round",
    "btn-retry-save",
  ];
  for (const id of ids) {
    const btn = document.getElementById(id);
    if (btn instanceof HTMLButtonElement) btn.disabled = locked;
  }
  document
    .querySelectorAll<HTMLButtonElement>("button[data-slot]")
    .forEach((b) => {
      b.disabled = locked;
    });
}

function destroyActivePlayers() {
  renderCaseSeq++;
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

function currentRoundItems(): JudgeCase[] {
  return casesData?.rounds[currentRoundIndex]?.items ?? [];
}

function showPanel(which: "start" | "judge" | "done" | "optional") {
  const start = document.getElementById("panel-start");
  const judge = document.getElementById("panel-judge");
  const done = document.getElementById("panel-done");
  const opt = document.getElementById("panel-optional");
  if (start) start.style.display = which === "start" ? "block" : "none";
  if (judge) judge.style.display = which === "judge" ? "block" : "none";
  if (done) done.style.display = which === "done" ? "block" : "none";
  if (opt) opt.style.display = which === "optional" ? "block" : "none";
}

function updateOptionalTabVisibility() {
  if (!casesData) return;
  const round1Items = casesData.rounds[0]?.items ?? [];
  const round1Done =
    round1Items.length > 0 && round1Items.every((it) => isItemDone(it.itemId));
  const items = currentRoundItems();
  const allJudged =
    items.length > 0 && items.every((it) => isItemDone(it.itemId));
  const tabBtn = document.getElementById("tab-optional");
  if (tabBtn) {
    tabBtn.style.display = allJudged ? "inline-block" : "none";
  }
  const switcher = document.getElementById("round-switcher");
  if (switcher) {
    switcher.style.display =
      round1Done && casesData.rounds.length > 1 ? "inline-flex" : "none";
  }
  const r1Btn = document.getElementById("btn-round-1");
  const r2Btn = document.getElementById("btn-round-2");
  if (r1Btn) r1Btn.classList.toggle("active", currentRoundIndex === 0);
  if (r2Btn) r2Btn.classList.toggle("active", currentRoundIndex === 1);
}

function effectiveChoice(itemId: string): {
  keptSlots: string[];
  none: boolean;
  isDraft: boolean;
} {
  if (unsavedNoneItemId === itemId) {
    return { keptSlots: [], none: true, isDraft: false };
  }
  const draft = loadDraft(itemId);
  if (draft) {
    return {
      keptSlots: [...draft.keptSlots],
      none: false,
      isDraft: true,
    };
  }
  const ans = casesData?.answers[itemId];
  return {
    keptSlots: ans ? [...ans.keptSlots] : [],
    none: Boolean(ans?.none),
    isDraft: false,
  };
}

function renderCurrentCaseControls() {
  if (!casesData) return;
  const items = currentRoundItems();
  const item = items[currentIndex];
  if (!item) return;
  const choice = effectiveChoice(item.itemId);
  const answeredCount = items.filter((it) => isItemDone(it.itemId)).length;
  const progressEl = document.getElementById("progress-line");
  if (progressEl) {
    progressEl.textContent = `${currentIndex + 1} of ${items.length} (${answeredCount} judged)`;
  }
  const draftBadge = document.getElementById("draft-badge");
  if (draftBadge) {
    draftBadge.style.display = choice.isDraft ? "block" : "none";
  }
  for (const v of item.versions) {
    const btn = document.querySelector<HTMLButtonElement>(
      `button[data-slot="${v.slotId}"]`,
    );
    if (btn) {
      const active = !choice.none && choice.keptSlots.includes(v.slotId);
      btn.classList.toggle("selected", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  }
  const nextBtn = document.getElementById("btn-next");
  if (nextBtn) {
    nextBtn.style.display =
      !choice.none && choice.keptSlots.length > 0 ? "block" : "none";
  }
  const noneBtn = document.getElementById("btn-none");
  if (noneBtn) {
    noneBtn.classList.toggle("selected", choice.none);
    noneBtn.setAttribute("aria-pressed", String(choice.none));
  }
  updateOptionalTabVisibility();
}

function renderDoneScreen() {
  if (!casesData) return;
  destroyActivePlayers();
  updateOptionalTabVisibility();
  showPanel("done");
  const anotherBtn = document.getElementById("btn-another-round");
  if (anotherBtn) {
    const nextRound = casesData.rounds[currentRoundIndex + 1];
    anotherBtn.style.display = nextRound ? "block" : "none";
    if (nextRound) {
      anotherBtn.textContent = nextRound.optional
        ? `Round ${nextRound.roundIndex + 1} (optional)`
        : `Round ${nextRound.roundIndex + 1}`;
    }
  }
  const list = document.getElementById("done-list");
  if (!list) return;
  list.innerHTML = "";
  const items = currentRoundItems();
  items.forEach((it, idx) => {
    const ans = casesData?.answers[it.itemId];
    const summary = !ans
      ? "Not judged"
      : ans.none
        ? "None"
        : ans.keptSlots.length > 0
          ? `Kept ${ans.keptSlots.join(", ")}`
          : "Not judged";
    const li = el("li", "done-row");
    const left = el("div");
    left.appendChild(el("strong", undefined, `${it.subjectName}: `));
    left.appendChild(document.createTextNode(it.request));
    li.appendChild(left);
    li.appendChild(el("span", undefined, summary));
    li.addEventListener("click", () => {
      if (saving) return;
      showPanel("judge");
      void renderCase(idx);
    });
    list.appendChild(li);
  });
}

async function renderCase(index: number) {
  const items = currentRoundItems();
  if (!casesData || items.length === 0) return;
  showPanel("judge");
  showSaveError(null);
  pendingRetryKind = null;
  unsavedNoneItemId = null;
  currentIndex = Math.max(0, Math.min(index, items.length - 1));
  const item = items[currentIndex]!;
  destroyActivePlayers();
  const mySeq = ++renderCaseSeq;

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
    if (v.clip === null) {
      stageHost.appendChild(el("div", "empty-msg", "No motion"));
      card.appendChild(stageHost);
      const emptyBtn = el("button", "keep-btn", "No motion");
      emptyBtn.type = "button";
      emptyBtn.disabled = true;
      card.appendChild(emptyBtn);
    } else {
      const btn = el("button", "keep-btn", `Keep ${v.slotId}`);
      btn.type = "button";
      btn.dataset.slot = v.slotId;
      btn.addEventListener("click", () => {
        if (saving) return;
        unsavedNoneItemId = null;
        const prev = effectiveChoice(item.itemId);
        const currentKept = !prev.none ? [...prev.keptSlots] : [];
        const nextKept = currentKept.includes(v.slotId)
          ? currentKept.filter((s) => s !== v.slotId)
          : [...currentKept, v.slotId];
        if (nextKept.length === 0) {
          const hasSaved = isJudged(casesData?.answers[item.itemId]);
          if (hasSaved) {
            const baseRevision =
              loadDraft(item.itemId)?.baseRevision ??
              casesData?.answers[item.itemId]?.revision ??
              0;
            saveDraft(item.itemId, { keptSlots: [], baseRevision });
          } else {
            clearDraft(item.itemId);
          }
        } else {
          const baseRevision =
            loadDraft(item.itemId)?.baseRevision ??
            casesData?.answers[item.itemId]?.revision ??
            0;
          saveDraft(item.itemId, { keptSlots: nextKept, baseRevision });
        }
        renderCurrentCaseControls();
      });
      card.appendChild(stageHost);
      card.appendChild(btn);
      hosts.push({ host: stageHost, v });
    }
    grid.appendChild(card);
  }

  renderCurrentCaseControls();

  playing = true;
  pausedElapsedMs = 0;
  clockStartMs = performance.now();
  const playBtn = document.getElementById("btn-play-pause");
  if (playBtn) playBtn.textContent = "Pause";

  const players = await Promise.all(
    hosts
      .filter(
        (
          h,
        ): h is { host: HTMLElement; v: { slotId: string; clip: Movement } } =>
          h.v.clip !== null,
      )
      .map(({ host, v }) =>
        mountVersionPlayer(
          host,
          item.rig,
          v.clip,
          item.imageUrls,
          item.fitFactor,
        ),
      ),
  );
  if (mySeq !== renderCaseSeq) {
    for (const p of players) {
      try {
        p.player.destroy();
      } catch {
        // ignore
      }
      try {
        p.app.destroy(true, { children: true });
      } catch {
        // ignore
      }
    }
    return;
  }
  activePlayers = players;
  startAnimationLoop();
}

async function tryFinishRound() {
  if (!casesData) return;
  const items = currentRoundItems();
  const firstDraft = items.findIndex((it) => loadDraft(it.itemId) !== null);
  if (firstDraft >= 0) {
    await renderCase(firstDraft);
    return;
  }

  setLocked(true);
  try {
    const freshRes = await fetch("/api/cases", {
      signal: AbortSignal.timeout(10_000),
    });
    if (!freshRes.ok) {
      pendingRetryKind = "finish";
      showSaveError("Could not check. Try again", true);
      return;
    }
    const fresh = z
      .object({
        rounds: z.array(z.custom<JudgeRound>()),
        answers: z.record(z.string(), SavedAnswerSchema),
      })
      .parse(await freshRes.json());
    casesData.answers = fresh.answers;
    const firstMissing = items.findIndex((it) => !isItemDone(it.itemId));
    if (firstMissing >= 0) {
      await renderCase(firstMissing);
      return;
    }
    pendingRetryKind = null;
    showSaveError(null);
    renderDoneScreen();
  } catch {
    pendingRetryKind = "finish";
    showSaveError("Could not check. Try again", true);
  } finally {
    setLocked(false);
  }
}

async function saveCurrentAndAdvance(mode: "next" | "none") {
  if (!casesData || saving) return;
  const items = currentRoundItems();
  const item = items[currentIndex];
  if (!item) return;

  const draft = loadDraft(item.itemId);
  const keptSlots =
    mode === "none"
      ? []
      : (draft?.keptSlots ?? effectiveChoice(item.itemId).keptSlots);
  const none = mode === "none";
  if (!none && keptSlots.length === 0) return;

  const expectedRevision =
    draft?.baseRevision ?? casesData.answers[item.itemId]?.revision ?? 0;

  if (none) {
    clearDraft(item.itemId);
    unsavedNoneItemId = item.itemId;
    renderCurrentCaseControls();
  }

  setLocked(true);
  try {
    const res = await fetch("/api/judge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        itemId: item.itemId,
        keptSlots,
        none,
        expectedRevision,
      }),
    });
    if (res.status === 409) {
      const conflict = z
        .object({
          error: z.string(),
          current: SavedAnswerSchema.nullable(),
        })
        .parse(await res.json());
      if (conflict.current) {
        casesData.answers[item.itemId] = conflict.current;
      } else {
        delete casesData.answers[item.itemId];
      }
      clearDraft(item.itemId);
      unsavedNoneItemId = null;
      pendingRetryKind = null;
      showSaveError(
        "Saved from another window — showing the latest answer.",
        false,
      );
      renderCurrentCaseControls();
      return;
    }
    if (!res.ok) {
      pendingRetryKind = mode;
      showSaveError("Could not save. Try again", true);
      return;
    }
    const saved = SavedAnswerSchema.parse(await res.json());
    casesData.answers[item.itemId] = saved;
    clearDraft(item.itemId);
    unsavedNoneItemId = null;
    pendingRetryKind = null;
    showSaveError(null);
    setLocked(false);

    const nextAfter = items.findIndex(
      (it, idx) => idx > currentIndex && !isItemDone(it.itemId),
    );
    if (nextAfter >= 0) {
      await renderCase(nextAfter);
    } else {
      const anyUnjudged = items.findIndex((it) => !isItemDone(it.itemId));
      if (anyUnjudged >= 0) {
        await renderCase(anyUnjudged);
      } else {
        await tryFinishRound();
      }
    }
  } catch {
    pendingRetryKind = mode;
    showSaveError("Could not save. Try again", true);
  } finally {
    if (saving) setLocked(false);
  }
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
    const statusMsg = el("div", "progress");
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
      statusMsg.textContent = "Saving…";
      void (async () => {
        try {
          const r = await fetch("/api/tab2/joints", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              subjectId: subj.id,
              markedJoints: subj.markedJoints,
            }),
          });
          if (r.ok) {
            statusMsg.textContent = "Saved";
          } else {
            statusMsg.textContent = `Could not save (HTTP ${r.status})`;
          }
        } catch {
          statusMsg.textContent = "Could not reach server to save";
        }
      })();
    });

    wrap.appendChild(dotsLayer);
    card.appendChild(select);
    card.appendChild(wrap);
    card.appendChild(statusMsg);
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
    const statusMsg = el("div", "progress");
    saveBtn.addEventListener("click", () => {
      const listedChanges = textarea.value
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      statusMsg.textContent = "Saving…";
      void (async () => {
        try {
          const r = await fetch("/api/tab2/pairs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pairId: pp.id, listedChanges }),
          });
          if (r.ok) {
            statusMsg.textContent = "Saved";
          } else {
            statusMsg.textContent = `Could not save (HTTP ${r.status})`;
          }
        } catch {
          statusMsg.textContent = "Could not reach server to save";
        }
      })();
    });
    card.appendChild(textarea);
    card.appendChild(saveBtn);
    card.appendChild(statusMsg);
    pairGrid.appendChild(card);
  }
  host.appendChild(pairGrid);
}

async function init() {
  const res = await fetch("/api/cases");
  casesData = z
    .object({
      rounds: z.array(z.custom<JudgeRound>()),
      answers: z.record(z.string(), SavedAnswerSchema),
    })
    .parse(await res.json());

  const firstPendingRound = casesData.rounds.findIndex((r) =>
    r.items.some((it) => !isItemDone(it.itemId)),
  );
  currentRoundIndex = firstPendingRound >= 0 ? firstPendingRound : 0;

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
    void saveCurrentAndAdvance("none");
  });

  document.getElementById("btn-next")?.addEventListener("click", () => {
    void saveCurrentAndAdvance("next");
  });

  document.getElementById("btn-retry-save")?.addEventListener("click", () => {
    if (saving) return;
    if (pendingRetryKind === "finish") {
      void tryFinishRound();
      return;
    }
    const item = currentRoundItems()[currentIndex];
    if (!item) return;
    const draft = loadDraft(item.itemId);
    if (draft && draft.keptSlots.length > 0) {
      void saveCurrentAndAdvance("next");
    } else {
      void saveCurrentAndAdvance("none");
    }
  });

  document.getElementById("btn-round-1")?.addEventListener("click", () => {
    if (!casesData || saving) return;
    currentRoundIndex = 0;
    const firstUnjudged = currentRoundItems().findIndex(
      (it) => !isItemDone(it.itemId),
    );
    void renderCase(firstUnjudged >= 0 ? firstUnjudged : 0);
  });

  document.getElementById("btn-round-2")?.addEventListener("click", () => {
    if (!casesData || casesData.rounds.length < 2 || saving) return;
    currentRoundIndex = 1;
    const firstUnjudged = currentRoundItems().findIndex(
      (it) => !isItemDone(it.itemId),
    );
    void renderCase(firstUnjudged >= 0 ? firstUnjudged : 0);
  });

  document.getElementById("btn-prev")?.addEventListener("click", () => {
    if (saving) return;
    void renderCase(currentIndex - 1);
  });

  document.getElementById("btn-start")?.addEventListener("click", () => {
    if (saving) return;
    void renderCase(0);
  });

  document
    .getElementById("btn-another-round")
    ?.addEventListener("click", () => {
      if (
        casesData &&
        !saving &&
        currentRoundIndex + 1 < casesData.rounds.length
      ) {
        currentRoundIndex++;
        void renderCase(0);
      }
    });

  const tab1Btn = document.getElementById("tab-judge");
  const tab2Btn = document.getElementById("tab-optional");

  tab1Btn?.addEventListener("click", () => {
    if (saving) return;
    tab1Btn.classList.add("active");
    tab2Btn?.classList.remove("active");
    const items = currentRoundItems();
    const allDone =
      items.length > 0 && items.every((it) => isItemDone(it.itemId));
    if (allDone) {
      void tryFinishRound();
    } else {
      void renderCase(currentIndex);
    }
  });

  tab2Btn?.addEventListener("click", () => {
    if (saving) return;
    tab2Btn.classList.add("active");
    tab1Btn?.classList.remove("active");
    destroyActivePlayers();
    showPanel("optional");
    void loadTab2();
  });

  updateOptionalTabVisibility();
  const items = currentRoundItems();
  const answeredInRound = items.filter((it) => isItemDone(it.itemId)).length;
  const estMins = Math.max(1, Math.round((items.length * 15) / 60));
  const estEl = document.getElementById("start-estimate");
  if (estEl) {
    estEl.textContent = `About ${estMins} minutes (${items.length} items).`;
  }

  const hasAnyDraft = items.some((it) => loadDraft(it.itemId) !== null);
  if (answeredInRound === 0 && !hasAnyDraft) {
    showPanel("start");
  } else if (answeredInRound >= items.length) {
    await tryFinishRound();
  } else {
    const firstUnjudged = items.findIndex((it) => !isItemDone(it.itemId));
    await renderCase(firstUnjudged >= 0 ? firstUnjudged : 0);
  }
}

void init();
