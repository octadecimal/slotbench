import {
  computeSizeCosts,
  type SizeCostsInput,
} from "@slotbench/animatica-document";

addEventListener("message", (event: MessageEvent<SizeCostsInput>) => {
  const { scene, motion, pictureFiles } = event.data;
  // A failure here reaches the page as the worker's "error" event.
  postMessage(computeSizeCosts(scene, motion, pictureFiles));
});
