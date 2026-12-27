/** The controls a tour can find. Changing a control's label never breaks a step. */
export type Control = 'candidate' | 'apply' | 'board' | 'composer' | 'divider' | 'draw' | 'flag-right' | 'generate' | 'history' | 'in-scene' | 'inspector'
  | 'isolated' | 'keep' | 'layer-right' | 'layer-urn' | 'lock-urn' | 'layer-foreground' | 'lock-foreground' | 'marks' | 'paint' | 'part' | 'prompt' | 'radius' | 'redo' | 'refine'
  | 'refine-marks' | 'remove' | 'resize' | 'scene' | 'selection' | 'side-by-side' | 'stretch' | 'undo' | 'width' | 'zoom'
  | 'close-review' | 'find' | 'found' | 'hit' | 'restore' | 'review-opening' | 'snapshot-opening'
  // The pages before a scene, and what the tour that goes through them uses on the scene.
  | 'scene-prompt' | 'generate-concept' | 'exact-grid' | 'edit-plan' | 'plan-moved' | `grid-${'x' | 'y' | 'width' | 'height'}` | 'build-scene'
  | 'confirmation' | 'confirm-build' | 'spin' | 'stop' | 'visibility' | 'folded';

/** Marks the real control, so that a step can find it by name. */
export const tour = (name: Control | `flag-${string}` | `layer-${string}` | `lock-${string}` | `review-${string}` | `snapshot-${string}`) => ({ 'data-tour': name });
