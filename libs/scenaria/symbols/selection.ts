export interface PieceAssignment {
  readonly pieceIndex: number;
  readonly symbolId: string | null;
  readonly usable: boolean;
}

export interface SelectionCheck {
  readonly canTakeSet: boolean;
  readonly missing: readonly string[];
  readonly duplicates: readonly string[];
  readonly assignedBySymbol: ReadonlyMap<string, readonly number[]>;
}

/**
 * Check whether every expected symbol ID has at least one usable piece assigned.
 */
export function evaluateSymbolSelection(
  expectedIds: readonly string[],
  assignments: readonly PieceAssignment[],
  validPieceIndices?: ReadonlySet<number>,
): SelectionCheck {
  if (expectedIds.length !== 6 || new Set(expectedIds).size !== 6) {
    return {
      canTakeSet: false,
      missing: [...expectedIds],
      duplicates: [],
      assignedBySymbol: new Map(),
    };
  }
  const assignedBySymbol = new Map<string, number[]>();
  const usedPieces = new Set<number>();
  let reusedPiece = false;

  for (const item of assignments) {
    if (!item.usable || !item.symbolId) continue;
    if (validPieceIndices && !validPieceIndices.has(item.pieceIndex)) continue;
    if (usedPieces.has(item.pieceIndex)) {
      reusedPiece = true;
      continue;
    }
    usedPieces.add(item.pieceIndex);
    const list = assignedBySymbol.get(item.symbolId) ?? [];
    list.push(item.pieceIndex);
    assignedBySymbol.set(item.symbolId, list);
  }

  const missing: string[] = [];
  const duplicates: string[] = [];
  for (const id of expectedIds) {
    const pieces = assignedBySymbol.get(id);
    if (!pieces || pieces.length === 0) {
      missing.push(id);
    } else if (pieces.length > 1) {
      duplicates.push(id);
    }
  }

  return {
    canTakeSet: !reusedPiece && missing.length === 0,
    missing,
    duplicates,
    assignedBySymbol,
  };
}

/**
 * Merge newly picked symbols into existing picks, preserving every already-chosen
 * symbol untouched and filling only missing symbols.
 */
export function mergeSymbolPicks<T>(
  existing: ReadonlyMap<string, T>,
  incoming: ReadonlyMap<string, T>,
): Map<string, T> {
  const merged = new Map(existing);
  for (const [id, pick] of incoming) {
    if (!merged.has(id)) {
      merged.set(id, pick);
    }
  }
  return merged;
}
