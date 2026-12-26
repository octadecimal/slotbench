import { z } from 'zod';
import { Id, ShapeDrawing } from '../../../../libs/scenaria/contracts/index.ts';

const Saved = z.object({ variantId: Id, prompt: z.string().min(1).max(8192), drawing: ShapeDrawing });
export type SavedDrawing = z.infer<typeof Saved>;

/** Where Save for later keeps one drawing for each prop. It is never part of the project. */
export type Drawings = {
  saved: (elementId: string) => SavedDrawing | undefined;
  // Without a drawing, forget the one that was kept. False means the change was not made.
  keep: (elementId: string, drawing?: SavedDrawing) => boolean;
};

/** A project's drawings stay in this browser. */
export function browserDrawings(projectId: string): Drawings {
  const key = (elementId: string) => 'scenaria:shape:' + projectId + ':' + elementId;
  return {
    saved(elementId) {
      try { return Saved.parse(JSON.parse(localStorage.getItem(key(elementId)) ?? 'null')); }
      catch { /* Nothing usable is saved. */ }
    },
    keep(elementId, drawing) {
      try {
        if (drawing) localStorage.setItem(key(elementId), JSON.stringify(drawing));
        else localStorage.removeItem(key(elementId));
        return true;
      } catch { return false; }
    },
  };
}
