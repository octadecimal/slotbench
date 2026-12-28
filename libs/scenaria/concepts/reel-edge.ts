type Side = 'top' | 'bottom' | 'left' | 'right';
type Size = { width: number; height: number };

export function missingReelEdges(
  rgba: Uint8Array,
  size: Size,
  opening: Size & { x: number; y: number },
  grid: { columns: number; rows: number },
): Side[] {
  const { x, y, width, height } = opening;
  const sides: Side[] = ['top', 'bottom', 'left', 'right'];
  return sides.filter(side => {
    const across = side === 'top' || side === 'bottom';
    const start = across ? x : y;
    const length = across ? width : height;
    const edge = side === 'top' ? y : side === 'bottom' ? y + height : side === 'left' ? x : x + width;
    const radius = Math.max(3, Math.round(Math.min(width / grid.columns, height / grid.rows) / 4));
    const stride = across ? size.width * 4 : 4;
    const alongStride = across ? 4 : size.width * 4;
    const normalLimit = across ? size.height : size.width;
    const trim = Math.max(2, Math.floor(length / 12));
    const span = length - 2 * trim;
    const low = Math.max(3, edge - radius);
    const high = Math.min(normalLimit - 3, edge + radius);
    if (span <= 0 || high < low) return true;
    // Follow locally straight stretches of an edge. A muted divider can
    // repeat across a side even when individual pixels have little contrast.
    let supported = 0, sampled = 0;
    for (let part = 0; part < 4; part++) {
      const startPart = start + trim + Math.floor(span * part / 4);
      const endPart = start + trim + Math.floor(span * (part + 1) / 4);
      const hits = new Uint16Array(high - low + 1);
      for (let along = startPart; along < endPart; along += 2) {
        sampled++;
        for (let normal = low; normal <= high; normal++) {
          const before = along * alongStride + (normal - 3) * stride;
          const after = before + 5 * stride;
          let contrast = 0;
          for (let channel = 0; channel < 3; channel++) {
            let sum = 0;
            for (let offset = -2; offset <= 2; offset++) {
              const tangent = offset * alongStride + channel;
              sum += rgba[after + tangent]! - rgba[before + tangent]!;
            }
            contrast = Math.max(contrast, Math.abs(sum));
          }
          if (contrast >= 60) hits[normal - low]!++;
        }
      }
      supported += Math.max(...hits);
    }
    return supported < sampled * 0.55;
  });
}
