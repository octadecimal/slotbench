import type { DocumentSizes } from "@slotbench/animatica-document";

export function formatKb(bytes: number): string {
  const k = bytes / 1000;
  if (k < 0.05) {
    return "under 0.1 KB";
  }
  return `${k < 10 ? k.toFixed(1) : Math.round(k).toString()} KB`;
}

export function formatClipRowKb(bytes: number): {
  readonly text: string;
  readonly ariaLabel?: string;
} {
  const k = bytes / 1000;
  if (k < 0.05) {
    return { text: "< 0.1 KB", ariaLabel: "under 0.1 KB" };
  }
  return { text: formatKb(bytes) };
}

export function formatMb(bytes: number): string {
  return (bytes / 1_000_000).toFixed(2);
}

export function formatOverBudget(bytes: number): string {
  const mb = bytes / 1_000_000;
  return mb < 0.005 ? "under 0.01 MB" : `${mb.toFixed(2)} MB`;
}

export function formatSeconds(ms: number): string {
  const s = ms / 1000;
  const rounded = Math.round(s * 100) / 100;
  const text = (s * 10) % 1 > 0.01 ? rounded.toFixed(2) : rounded.toFixed(1);
  return `${text} s`;
}

export function barSegments(sizes: DocumentSizes): {
  readonly artPct: number;
  readonly clientPct: number;
  readonly aniPct: number;
} {
  const budget = sizes.budgetBytes > 0 ? sizes.budgetBytes : 1;
  const art = sizes.artworkBytes === "not-known" ? 0 : sizes.artworkBytes;
  const client = sizes.clientBytes === "not-known" ? 0 : sizes.clientBytes;
  const ani = sizes.animationBytes === "not-known" ? 0 : sizes.animationBytes;
  return {
    artPct: (art / budget) * 100,
    clientPct: (client / budget) * 100,
    aniPct: ani > 0 ? Math.max(2.5, (ani / budget) * 100) : 0,
  };
}
