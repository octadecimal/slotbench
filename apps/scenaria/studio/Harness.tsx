import { useEffect, useRef, useState } from 'react';
import { SceneDocument, type Hierarchy } from '../../../libs/scenaria/contracts/index.ts';
import { approval, scene, syntheticImages, unbuilt } from '../../../libs/scenaria/testing/index.ts';

const fixtures = new Map([
  ['five', SceneDocument.parse(scene())],
  ['nested', SceneDocument.parse(scene(true))],
  ['unbuilt', SceneDocument.parse(unbuilt)],
]);

function Concept() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height } = approval.source;
  useEffect(() => {
    const pixels = syntheticImages().get(approval.conceptId)!;
    const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
    canvas.current!.getContext('2d')!.putImageData(image, 0, 0);
  }, [width, height]);
  return <canvas role="img" aria-label="Synthetic concept" width={width} height={height} ref={canvas} />;
}

function Tree({ hierarchy }: { hierarchy: Hierarchy }) {
  const byId = new Map(hierarchy.elements.map(e => [e.id, e]));
  function branch(ids: string[]) {
    return <ul>{ids.map(id => {
      const node = byId.get(id)!;
      return <li key={id}>
        <span>{node.name}</span>
        {'children' in node && branch(node.children)}
      </li>;
    })}</ul>;
  }
  return branch(hierarchy.roots);
}

export function Harness() {
  const [key, setKey] = useState('five');
  const document = fixtures.get(key)!;
  return <>
    <header>
      <h1>Scenaria <span>/</span> Scene contracts</h1>
      <label>Fixture
        <select value={key} onChange={event => setKey(event.target.value)}>
          <option value="five">Five roles</option>
          <option value="nested">Nested group</option>
          <option value="unbuilt">Unbuilt scene</option>
        </select>
      </label>
    </header>
    {document.state === 'built' ? <section>
      <article>
        <h2>Synthetic concept</h2>
        <Concept />
        <p>{document.grid.columns} × {document.grid.rows} grid · {document.variants.length} variants · Schema v{document.schemaVersion}</p>
      </article>
      <aside><h2>Hierarchy</h2><Tree hierarchy={document.hierarchy} /></aside>
    </section> : <article><h2>Unbuilt scene</h2><p>No revision yet</p></article>}
    <details>
      <summary>Validated JSON</summary>
      <pre>{JSON.stringify(document, null, 2)}</pre>
    </details>
  </>;
}
