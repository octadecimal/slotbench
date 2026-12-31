import { isLamp } from '@slotbench/scene';
import type { BuiltScene, Element, Point, VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import type { LayoutViewName } from '../../../../libs/scenaria/scene/index.ts';
import { readSceneLight } from '../../../../libs/scenaria/scene/lights.ts';
import type { Change } from './revisions.ts';

export function displayedVariantForInspector(
  scene: BuiltScene,
  element: Element,
  layoutName: LayoutViewName,
): {
  variant: VariantRef | undefined;
  pivot: Point | undefined;
  pivotDiffers: boolean;
} {
  if (!('variantId' in element)) {
    return { variant: undefined, pivot: undefined, pivotDiffers: false };
  }
  const baseVariant = scene.variants.find(v => v.id === element.variantId);
  const portraitVariantId = layoutName === 'portrait' && scene.layouts.portrait?.pictures
    ? scene.layouts.portrait.pictures[element.id]
    : undefined;
  const variant = portraitVariantId
    ? scene.variants.find(v => v.id === portraitVariantId)
    : baseVariant;
  const pivotDiffers = !!(portraitVariantId && baseVariant && portraitVariantId !== baseVariant.id);
  const pivot = variant ? (element.pivots?.[variant.id] ?? variant.pivot) : undefined;
  return { variant, pivot, pivotDiffers };
}

export function settledSuggestedTarget(
  scene: BuiltScene,
  layoutName: LayoutViewName,
  change: Change,
): string | undefined {
  const { edit, target } = change;
  if (edit.type === 'MoveElement' || edit.type === 'ResizeElement' || edit.type === 'SetVisibility') {
    return target;
  }
  if (edit.type === 'SetSceneLight') {
    const saved = readSceneLight(scene, target);
    if (!saved || !isLamp(saved.element)) return undefined;
    // Exclude lamp reparenting (tie / untie) from placement detection.
    if (edit.light?.parent !== saved.parent) return undefined;
    if (edit.carrier) {
      const layout = layoutName === 'portrait' ? (scene.layouts.portrait ?? scene.layouts.landscape) : scene.layouts.landscape;
      const beforeCarrier = layout.placements[edit.carrier.id]?.position;
      if (edit.carrier.position && beforeCarrier && (edit.carrier.position.x !== beforeCarrier.x || edit.carrier.position.y !== beforeCarrier.y)) {
        return edit.carrier.id;
      }
      return undefined;
    }
    if (edit.light && isLamp(edit.light.element)) {
      const beforePos = layoutName === 'portrait' ? (saved.portrait ?? saved.landscape).position : saved.landscape.position;
      const afterPos = layoutName === 'portrait' ? edit.light.portrait?.position : edit.light.landscape.position;
      if (afterPos && (afterPos.x !== beforePos.x || afterPos.y !== beforePos.y)) {
        return target;
      }
    }
  }
  return undefined;
}
