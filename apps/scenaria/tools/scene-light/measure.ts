import { prepareLightPictures, prepareSceneDrawing } from '@slotbench/scene';
import { createSceneRenderer } from '../../../../libs/scenaria/renderer/index.ts';
import { syntheticLightImages, syntheticScene } from './synthetic.ts';

const canvas = document.querySelector('canvas')!;
const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
const show = (id: string, value: number) => { document.getElementById(id)!.textContent = value.toFixed(2) + ' ms'; };

async function measure() {
  const scene = syntheticScene(true);
  const images = syntheticLightImages(scene);
  const draw = prepareSceneDrawing(scene);
  const renderer = await createSceneRenderer(canvas);
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
  if (!gl) throw new Error('WebGL is unavailable');
  const size = scene.layouts.landscape.size;
  const parents = new Map<string, string>();
  const start = performance.now();
  for (const sprite of draw(0, { lighting: false }).sprites) {
    if (sprite.kind === 'artwork') prepareLightPictures(sprite, images);
  }
  show('preparation', performance.now() - start);
  let lightOn = true;
  toggle.addEventListener('click', () => {
    lightOn = !lightOn;
    toggle.setAttribute('aria-pressed', String(lightOn));
  });

  const renderUnlit = () => renderer.render({ ...draw(0, { lighting: false }), size, parents }, images);
  const renderLit = (time: number) => {
    const position = { x: 1152 + 910 * Math.sin(time / 1800), y: 504 + 260 * Math.cos(time / 1500) };
    renderer.render({ ...draw(0, undefined, position), size, parents }, images);
  };
  const sum = { lit: 0, unlit: 0 };
  const last = document.getElementById('last')!;
  const peak = document.getElementById('peak')!;
  const worst = { lit: 0, delta: 0 };
  let count = 0;
  let warmup = 12;
  function frame(time: number) {
    const t0 = performance.now();
    if (lightOn) renderLit(time);
    else renderUnlit();
    gl!.finish();
    const lit = performance.now() - t0;
    // Draw the comparison to a second frame during the same callback, then leave
    // the selected drawing visible. Keep the extra draw out of the measurements.
    if (lightOn) {
      const t1 = performance.now();
      renderUnlit();
      gl!.finish();
      const unlit = performance.now() - t1;
      renderLit(time);
      gl!.finish();
      if (warmup) warmup--;
      else {
        const delta = lit - unlit;
        last.textContent = `Last frame pair: ${lit.toFixed(2)} ms with light, ${unlit.toFixed(2)} ms without.`;
        worst.lit = Math.max(worst.lit, lit);
        worst.delta = Math.max(worst.delta, delta);
        peak.textContent = `Worst frame: ${worst.lit.toFixed(2)} ms. Largest light delta: ${worst.delta.toFixed(2)} ms.`;
        sum.lit += lit;
        sum.unlit += unlit;
        count++;
        if (count === 12) {
          show('lit', sum.lit / count);
          show('unlit', sum.unlit / count);
          show('delta', (sum.lit - sum.unlit) / count);
          sum.lit = 0;
          sum.unlit = 0;
          count = 0;
        }
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
void measure().catch((error: unknown) => {
  document.getElementById('error')!.textContent = String(error);
});
