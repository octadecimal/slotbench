const backdropProperty =
  /(?:^|[;{\s])(-webkit-backdrop-filter|backdrop-filter)\s*:\s*([^;{}]+)/gi;

const allowedBackdropValue =
  /^(?:none|initial|unset|inherit)(?:\s*!important)?$/i;

/**
 * Finds CSS declarations that apply a backdrop filter (such as blur) over what lies
 * behind an element. Elements over the game canvas must use a plain dark ground.
 */
export function findCssBackdropFilters(css: string): string[] {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const violations: string[] = [];
  for (const match of cleaned.matchAll(backdropProperty)) {
    const property = match[1]?.trim() ?? "";
    const value = match[2]?.trim() ?? "";
    if (!allowedBackdropValue.test(value)) {
      violations.push(`${property}: ${value}`);
    }
  }
  return violations;
}
