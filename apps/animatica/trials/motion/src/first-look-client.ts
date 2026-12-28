import { z } from "zod";
import type { Movement, Rig } from "@slotbench/motion";
import {
  mountSharedWebGLPlayers,
  type SharedPlayerGroup,
} from "./player-mount.js";

type SlotState =
  | { status: "ok"; clip: Movement; still: boolean; moveLabel?: string }
  | { status: "invalid"; moveLabel?: string }
  | { status: "unasked" };

type ModelRow = {
  label: string;
  versions: SlotState[];
};

type RequestBlock = {
  id: string;
  heading: string;
  rows: ModelRow[];
};

type FirstLookPayload = {
  rig: Rig;
  imageUrls: Record<string, string>;
  ways: {
    direct: RequestBlock[];
    moves: RequestBlock[];
  };
  largeModelNote: string;
  notGoodYet: string[];
};

let payload: FirstLookPayload | null = null;
let currentWay: "direct" | "moves" = "direct";
let activeGroup: SharedPlayerGroup | null = null;
let rafId: number | null = null;
let clockStartMs = performance.now();

function destroyPlayers() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (activeGroup) {
    activeGroup.destroy();
    activeGroup = null;
  }
}

function startLoop() {
  if (rafId !== null) cancelAnimationFrame(rafId);
  const tick = (now: number) => {
    if (activeGroup) {
      activeGroup.drawAll(now - clockStartMs);
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

async function renderWay(way: "direct" | "moves") {
  if (!payload) return;
  currentWay = way;
  destroyPlayers();

  const btnDirect = document.getElementById("switch-direct");
  const btnMoves = document.getElementById("switch-moves");
  btnDirect?.classList.toggle("active", way === "direct");
  btnMoves?.classList.toggle("active", way === "moves");

  const container = document.getElementById("blocks-host");
  if (!container) return;
  container.innerHTML = "";

  const mounts: { host: HTMLElement; clip: Movement }[] = [];
  const blocks = payload.ways[way];

  for (const block of blocks) {
    const section = document.createElement("section");
    section.className = "req-block";
    const h2 = document.createElement("h2");
    h2.className = "req-heading";
    h2.textContent = block.heading;
    section.appendChild(h2);

    for (const row of block.rows) {
      const rowWrap = document.createElement("div");
      rowWrap.className = "model-row";
      const label = document.createElement("div");
      label.className = "model-label";
      label.textContent = row.label;
      rowWrap.appendChild(label);

      const grid = document.createElement("div");
      grid.className = "versions-grid";

      for (const ver of row.versions) {
        const card = document.createElement("div");
        card.className = "version-card";
        const stageHost = document.createElement("div");
        stageHost.className = "stage-host";
        if (ver.status === "unasked") {
          const msg = document.createElement("div");
          msg.className = "empty-msg unasked";
          msg.textContent = "Not asked in the practice";
          stageHost.appendChild(msg);
          card.appendChild(stageHost);
        } else if (ver.status === "invalid") {
          const msg = document.createElement("div");
          msg.className = "empty-msg";
          msg.textContent = "No usable answer";
          stageHost.appendChild(msg);
          card.appendChild(stageHost);
        } else {
          card.appendChild(stageHost);
          if (ver.moveLabel) {
            const ml = document.createElement("div");
            ml.className = "move-label";
            ml.textContent = ver.moveLabel;
            card.appendChild(ml);
          }
          if (ver.still) {
            const note = document.createElement("div");
            note.className = "still-note";
            note.textContent = "Doesn't move";
            card.appendChild(note);
          }
          mounts.push({ host: stageHost, clip: ver.clip });
        }
        grid.appendChild(card);
      }
      rowWrap.appendChild(grid);
      section.appendChild(rowWrap);
    }
    container.appendChild(section);
  }

  clockStartMs = performance.now();
  activeGroup = await mountSharedWebGLPlayers(
    mounts.map((m) => ({
      canvasHost: m.host,
      rig: payload!.rig,
      clip: m.clip,
    })),
    payload.imageUrls,
  );
  startLoop();
}

async function init() {
  const res = await fetch("/api/first-look");
  const FirstLookSchema = z.object({
    rig: z.custom<Rig>(),
    imageUrls: z.record(z.string(), z.string()),
    ways: z.object({
      direct: z.array(z.custom<RequestBlock>()),
      moves: z.array(z.custom<RequestBlock>()),
    }),
    largeModelNote: z.string(),
    notGoodYet: z.array(z.string()),
  });
  payload = FirstLookSchema.parse(await res.json());

  const largeEl = document.getElementById("large-model-note");
  if (largeEl) {
    largeEl.textContent = payload.largeModelNote;
  }

  const list = document.getElementById("not-good-list");
  if (list) {
    list.innerHTML = "";
    for (const line of payload.notGoodYet) {
      const li = document.createElement("li");
      li.textContent = line;
      list.appendChild(li);
    }
  }

  document.getElementById("switch-direct")?.addEventListener("click", () => {
    if (currentWay !== "direct") void renderWay("direct");
  });
  document.getElementById("switch-moves")?.addEventListener("click", () => {
    if (currentWay !== "moves") void renderWay("moves");
  });

  await renderWay("direct");
}

void init();
