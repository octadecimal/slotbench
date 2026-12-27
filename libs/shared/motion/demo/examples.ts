import { clipEnd, type Clip, type MotionDocument } from "@slotbench/motion";
import type { MotionPlayer } from "@slotbench/motion/pixi";

const kite = { kind: "element", id: "kite" } as const;

export function stageProof(
  player: MotionPlayer,
  win: Clip,
  start: number,
  finished: (id: number) => void,
) {
  player.play("idle", 0, { target: kite });
  const position = (column: number) => ({ column, row: 0 });
  const celebration = player.play(win.name, start, { position: position(0) })!;
  const sparks = [0, 1, 2].map((column) =>
    player.play("Sparkle", start, { position: position(column) })!,
  );
  player.stop(sparks[1]!, start + 30);
  player.draw(start + 60);
  const missing = player.play("Missing effect", start);
  const end = start + clipEnd(win);
  player.draw(end);
  finished(celebration);
  const interrupted = player.play(win.name, end + 120, {
    position: position(0),
  })!;
  player.draw(end + 240);
  player.stop(interrupted);
  player.forget(end + 240);
  return missing;
}

export function previewProof(player: MotionPlayer, motion: MotionDocument) {
  player.play("Big win", 0, { position: { column: 0, row: 0 } });
  for (const time of [1049, 720, 510, 180, 0]) player.draw(time);
  const clips = motion.clips.map((clip) =>
    clip.kind === "movement" && clip.name === "Swing"
      ? { ...clip, strength: 0.5 }
      : clip,
  );
  player.update({ ...motion, clips });
  player.draw(510);
}
