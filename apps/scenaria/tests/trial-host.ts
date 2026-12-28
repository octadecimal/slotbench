// A stand-in for ComfyUI that answers as the real one does, and paints with a function.
import { createServer } from 'node:http';
import sharp from 'sharp';
import { z } from 'zod';
import type { Graph } from '../../../libs/scenaria/provider/workflows.ts';

export type Painting = { size: { width: number; height: number }; rgba: Uint8Array };
/** Gives pictures to encode, or the bytes of a file as they are. */
export type Paint = (graph: Graph, input: Painting | undefined) => (Painting | Buffer)[];
const Prompt = z.object({ prompt_id: z.uuid().optional(), client_id: z.uuid().optional(),
  prompt: z.custom<Graph>(value => typeof value === 'object') });

export async function trialHost(info: object, paint: Paint, inventory?: Record<string, string[]>) {
  const uploads = new Map<string, Buffer>(), pictures = new Map<string, Buffer>(), history = new Map<string, object>();
  const state = {
    /** The method and path of everything that was asked. */
    asked: [] as string[],
    graphs: [] as Graph[], pictures,
    /** Goes away without an answer once that many prompts have been queued. The prompt is painted all the same. */
    leaveAt: Infinity,
  };
  async function answer(method: string, url: URL, body: () => Promise<Response>): Promise<object | Buffer | undefined> {
    const { pathname: path } = url;
    if (path === '/object_info' || path.startsWith('/object_info/')) return info;
    if (path.startsWith('/models/')) return inventory?.[path.slice(8)];
    if (path === '/system_stats') return { devices: [{ vram_total: 12 * 2 ** 30, vram_free: 3 * 2 ** 30 }] };
    if (path === '/queue') return { queue_running: [], queue_pending: [] };
    if (path === '/view') return pictures.get(url.searchParams.get('filename')!);
    if (path.startsWith('/history/')) {
      const id = path.slice(9), entry = history.get(id);
      return entry ? { [id]: entry } : {};
    }
    if (method !== 'POST') return;
    if (path === '/upload/image') {
      const file = (await (await body()).formData()).get('image');
      if (!(file instanceof File)) throw new Error('No picture was uploaded');
      const name = inventory ? file.name : file.name.replace('.png', ' (1).png');
      uploads.set(name, Buffer.from(await file.arrayBuffer()));
      return { name, subfolder: '', type: 'input' };
    }
    const { prompt_id, client_id, prompt } = Prompt.parse(await (await body()).json());
    const id = z.uuid().parse(prompt_id ?? client_id);
    const echoed = inventory && [1, id, prompt, { client_id }, ['8']];
    state.graphs.push(prompt);
    const name = Object.values(prompt).find(({ class_type: type }) => type === 'LoadImage')?.inputs.image, given = typeof name === 'string' ? uploads.get(name) : undefined;
    if (name && !given) throw new Error('The graph names a picture that was not uploaded');
    try {
      const { data, info: size } = given ? await sharp(given).ensureAlpha().raw().toBuffer({ resolveWithObject: true }) : { data: undefined, info: undefined };
      const made = paint(prompt, data && { size: { width: size.width, height: size.height }, rgba: new Uint8Array(data) });
      const images = await Promise.all(made.map(async (one, i) => {
        const filename = inventory ? String(prompt['8']?.inputs.filename_prefix) + '_' + String(i).padStart(5, '0') + '_.png' : `${id}_${i}.png`;
        pictures.set(filename, Buffer.isBuffer(one) ? one : await sharp(one.rgba, { raw: { ...one.size, channels: 4 } }).png().toBuffer());
        return { filename, subfolder: '', type: 'output' };
      }));
      history.set(id, { prompt: echoed, status: { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: 1000 }], ['execution_success', { timestamp: 3500 }]] }, outputs: { 8: { images } } });
    } catch (error) {
      history.set(id, { prompt: echoed, status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_type: 'torch.OutOfMemoryError', exception_message: error instanceof Error ? error.message : String(error) }]] }, outputs: {} });
    }
    return { prompt_id: id, number: 1, node_errors: {} };
  }
  if (inventory) return {
    state,
    origin: 'http://127.0.0.1:4318',
    close: () => Promise.resolve(),
    async fetch(this: void, url: string | URL | Request, init?: RequestInit) {
      const request = new Request(url, init);
      const address = new URL(request.url);
      state.asked.push(request.method + ' ' + address.pathname);
      const reply = await answer(request.method, address, () => Promise.resolve(new Response(request.body, {
        headers: request.headers,
      })));
      return Buffer.isBuffer(reply) ? new Response(Uint8Array.from(reply), { headers: { 'content-type': 'image/png' } })
        : Response.json(reply ?? {}, { status: reply ? 200 : 404 });
    },
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1'), { method = 'GET' } = request;
    state.asked.push(`${method} ${url.pathname.replace(/^(\/history\/).*/, '$1')}`);
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => {
      const body = () => Promise.resolve(new Response(Buffer.concat(chunks), { headers: { 'content-type': request.headers['content-type'] ?? '' } }));
      void answer(method, url, body).then(reply => {
        if (url.pathname === '/prompt' && state.graphs.length >= state.leaveAt) return response.destroy();
        return response.writeHead(reply ? 200 : 404).end(Buffer.isBuffer(reply) ? reply : JSON.stringify(reply ?? {}));
      }, (error: unknown) => response.writeHead(500).end(String(error)));
    });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The stand-in has no port');
  return { state, origin: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => { resolve(); }); }),
    fetch: globalThis.fetch };
}
