import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { canChangePicture } from '../../../../libs/scenaria/scene/index.ts';

function joinReasons(reasons: readonly string[]): string {
  if (reasons.length <= 1) return reasons[0] ?? '';
  if (reasons.length === 2) return `${reasons[0]} and ${reasons[1]}`;
  return `${reasons.slice(0, -1).join(', ')}, and ${reasons.at(-1)}`;
}

/**
 * Why a piece cannot change its picture on its own, or `undefined` when it can
 * (or has no picture of its own).
 */
export function pictureProtectionReason(scene: BuiltScene, elementId: string): string | undefined {
  const element = scene.hierarchy.elements.find(e => e.id === elementId);
  if (!element || !('variantId' in element) || canChangePicture(scene, elementId)) return undefined;
  if (element.kind === 'overlay' || element.kind === 'shadow' || element.kind === 'glow') {
    return 'Overlays, shadows, and glows can’t change their picture on their own.';
  }
  if (scene.grid.maskId && element.kind !== 'prop') {
    return 'This layer belongs to a masked reel scene and can’t change its picture on its own.';
  }
  const reasons: string[] = [];
  if (scene.layouts.portrait?.pictures && Object.hasOwn(scene.layouts.portrait.pictures, elementId)) {
    reasons.push('another picture in the portrait layout');
  }
  if (scene.looks?.some(look =>
    (look.pictures && Object.hasOwn(look.pictures, elementId))
    || (look.portraitPictures && Object.hasOwn(look.portraitPictures, elementId)))) {
    reasons.push('another picture in a look');
  }
  const byId = new Map(scene.hierarchy.elements.map(e => [e.id, e]));
  const hasOwnChildEffect = element.kind === 'prop' && element.children.some(childId => {
    const child = byId.get(childId);
    return child !== undefined && (child.kind === 'shadow' || child.kind === 'glow') && 'variantId' in child;
  });
  const hasCastEffect = scene.hierarchy.elements.some(e =>
    (e.kind === 'shadow' || e.kind === 'glow') && 'variantId' in e && e.castBy === elementId);
  if (hasOwnChildEffect || hasCastEffect) {
    reasons.push('a shadow or glow with its own picture');
  }
  if (!reasons.length) return `${element.name} can’t change its picture on its own.`;
  return `${element.name} can’t be redesigned on its own because it has ${joinReasons(reasons)}.`;
}
