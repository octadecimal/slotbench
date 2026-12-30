import { shadowPictureSprites, prepareSceneDrawing } from '@slotbench/scene';
import { createSceneRenderer } from '../../../../libs/scenaria/renderer/index.ts';
import { benchmarkLightPosition, syntheticLightImages, syntheticScene, withDaylight } from './synthetic.ts';

const params = new URLSearchParams(location.search);
const daylight = params.has('sun');
const nightMode = params.has('night');
const canvas = document.querySelector('canvas')!;
const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
const show = (id: string, value: number) => { document.getElementById(id)!.textContent = value.toFixed(2) + ' ms'; };

async function measure() {
  const baseScene = daylight ? withDaylight(syntheticScene(true)) : syntheticScene(true);
  const scene = nightMode ? { ...baseScene, night: { amount: 1, tint: '#263666', reels: 0.5 } } : baseScene;
  const images = syntheticLightImages(scene);
  const draw = prepareSceneDrawing(scene);
  const renderer = await createSceneRenderer(canvas);
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
  if (!gl) throw new Error('WebGL is unavailable');
  const size = scene.layouts.landscape.size;
  const parents = new Map<string, string>();
  renderer.render({ ...draw(0, { lighting: false }), size, parents }, images);
  gl.finish();
  const start = performance.now();
  const first = draw();
  const shadowPictures = daylight ? [] : first.sprites.flatMap(sprite => sprite.kind === 'artwork' ? shadowPictureSprites(sprite) : []);
  // Render the atlas pictures once to include upload and mipmaps in preparation.
  renderer.render({ ...first, sprites: [...first.sprites, ...shadowPictures], size, parents }, images);
  gl.finish();
  show('preparation', performance.now() - start);
  let lightOn = true;
  toggle.addEventListener('click', () => {
    lightOn = !lightOn;
    toggle.setAttribute('aria-pressed', String(lightOn));
  });

  const timed = (render: () => void) => {
    const start = performance.now();
    render();
    gl.finish();
    return performance.now() - start;
  };
  const sum = { lit: 0, unlit: 0 };
  const last = document.getElementById('last')!;
  const peak = document.getElementById('peak')!;
  const worst = { lit: 0, delta: 0 };
  let count = 0;
  let warmup = 12;
  let litFirst = true;
  function frame(time: number) {
    const positions = daylight ? undefined : new Map([['lamp', benchmarkLightPosition(time)]]);
    const options = daylight ? { sun: { direction: (time / 28) % 360, rise: 45 } } : undefined;
    const renderUnlit = () => renderer.render({ ...draw(0, { lighting: false }, positions), size, parents }, images);
    if (lightOn) {
      const renderLight = () => renderer.render({ ...draw(0, options, positions), size, parents }, images);
      const lit = litFirst ? timed(renderLight) : undefined;
      const unlit = timed(renderUnlit);
      const litTime = lit ?? timed(renderLight);
      if (litFirst) renderLight();
      gl!.finish();
      litFirst = !litFirst;
      if (warmup) warmup--;
      else {
        const delta = litTime - unlit;
        last.textContent = `Last frame pair: ${litTime.toFixed(2)} ms with light, ${unlit.toFixed(2)} ms without.`;
        worst.lit = Math.max(worst.lit, litTime);
        worst.delta = Math.max(worst.delta, delta);
        peak.textContent = `Worst frame: ${worst.lit.toFixed(2)} ms. Largest light delta: ${worst.delta.toFixed(2)} ms.`;
        sum.lit += litTime;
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
    } else renderUnlit();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
void measure().catch((error: unknown) => {
  document.getElementById('error')!.textContent = String(error);
});
