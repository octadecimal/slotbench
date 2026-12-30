import type { PlaceBox } from "@slotbench/motion";

export interface SpinSlotContainer {
  y: number;
}

export interface WinFrameGraphics {
  clear(): void;
  roundRect(x: number, y: number, w: number, h: number, r: number): unknown;
  stroke(style: { width: number; color: number }): unknown;
}

export interface ReelCellSlotGeometry {
  readonly key: string;
  readonly column: number;
  readonly row: number;
  readonly container: SpinSlotContainer;
  readonly box: PlaceBox;
  readonly restY: number;
}

export interface ColumnSpinGeometry {
  readonly column: number;
  readonly topY: number;
  readonly cycleHeight: number;
  readonly slots: readonly ReelCellSlotGeometry[];
  readonly wrapContainer: { y: number; visible: boolean } | undefined;
  readonly shadowContainer: SpinSlotContainer | undefined;
  readonly shadowWrapContainer: { y: number; visible: boolean } | undefined;
}

export function buildColumnSpinGeometry(
  cellSlots: readonly {
    readonly key: string;
    readonly container: SpinSlotContainer;
    readonly box: PlaceBox;
  }[],
  wrapContainers?: ReadonlyMap<number, { y: number; visible: boolean }>,
  shadowContainers?: ReadonlyMap<number, SpinSlotContainer>,
  shadowWrapContainers?: ReadonlyMap<number, { y: number; visible: boolean }>,
): readonly ColumnSpinGeometry[] {
  const byCol = new Map<number, ReelCellSlotGeometry[]>();
  for (const slot of cellSlots) {
    const [colStr, rowStr] = slot.key.split(",");
    const column = Number(colStr);
    const row = Number(rowStr);
    if (!Number.isFinite(column) || !Number.isFinite(row)) continue;
    const entry: ReelCellSlotGeometry = {
      key: slot.key,
      column,
      row,
      container: slot.container,
      box: slot.box,
      restY: slot.box.y,
    };
    const list = byCol.get(column);
    if (list) list.push(entry);
    else byCol.set(column, [entry]);
  }

  const columns: ColumnSpinGeometry[] = [];
  for (const [column, slots] of byCol) {
    slots.sort((a, b) => a.restY - b.restY);
    const first = slots[0];
    const last = slots[slots.length - 1];
    if (!first || !last) continue;
    const topY = first.restY;
    const bottomY = last.restY + last.box.height;
    const second = slots[1];
    const gap = second
      ? Math.max(0, second.restY - (first.restY + first.box.height))
      : 0;
    const cycleHeight = Math.max(1, bottomY - topY + gap);
    columns.push({
      column,
      topY,
      cycleHeight,
      slots,
      wrapContainer: wrapContainers?.get(column),
      shadowContainer: shadowContainers?.get(column),
      shadowWrapContainer: shadowWrapContainers?.get(column),
    });
  }
  columns.sort((a, b) => a.column - b.column);
  return columns;
}

export function applyColumnSpin(
  columns: readonly ColumnSpinGeometry[],
  elapsedMs: number,
  reelStopMs: readonly number[],
): void {
  for (const col of columns) {
    const stopMs = reelStopMs[col.column] ?? 0;
    if (stopMs <= 0 || elapsedMs >= stopMs) {
      for (const slot of col.slots) {
        slot.container.y = 0;
      }
      if (col.wrapContainer) {
        col.wrapContainer.y = 0;
        col.wrapContainer.visible = false;
      }
      if (col.shadowContainer) {
        col.shadowContainer.y = 0;
      }
      if (col.shadowWrapContainer) {
        col.shadowWrapContainer.y = 0;
        col.shadowWrapContainer.visible = false;
      }
      continue;
    }
    const q = Math.max(0, Math.min(1, elapsedMs / stopMs));
    const turns = 4 + col.column;
    const offset =
      (col.cycleHeight * turns * (1 - Math.pow(1 - q, 1.5))) % col.cycleHeight;
    for (const slot of col.slots) {
      slot.container.y = offset;
    }
    if (col.wrapContainer) {
      col.wrapContainer.y = offset - col.cycleHeight;
      col.wrapContainer.visible = offset > 0;
    }
    if (col.shadowContainer) {
      col.shadowContainer.y = offset;
    }
    if (col.shadowWrapContainer) {
      col.shadowWrapContainer.y = offset - col.cycleHeight;
      col.shadowWrapContainer.visible = offset > 0;
    }
  }
}

export function resetColumnSpin(columns: readonly ColumnSpinGeometry[]): void {
  for (const col of columns) {
    for (const slot of col.slots) {
      slot.container.y = 0;
    }
    if (col.wrapContainer) {
      col.wrapContainer.y = 0;
      col.wrapContainer.visible = false;
    }
    if (col.shadowContainer) {
      col.shadowContainer.y = 0;
    }
    if (col.shadowWrapContainer) {
      col.shadowWrapContainer.y = 0;
      col.shadowWrapContainer.visible = false;
    }
  }
}

export function drawWinFrames(
  graphics: WinFrameGraphics,
  winningBoxes: readonly PlaceBox[],
  sceneWidth: number,
): void {
  graphics.clear();
  if (winningBoxes.length === 0) return;
  const strokeWidth = Math.max(1, (7 * sceneWidth) / 1600);
  const radius = Math.max(2, (10 * sceneWidth) / 1600);
  for (const box of winningBoxes) {
    graphics.roundRect(box.x, box.y, box.width, box.height, radius);
  }
  graphics.stroke({ width: strokeWidth, color: 0xffd25e });
}
