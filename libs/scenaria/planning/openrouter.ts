import { constants, existsSync, fstatSync, openSync, readFileSync, closeSync } from 'node:fs';
import { z } from 'zod';
import { rulesFor } from './idea.ts';
import { PlanningError, type PlanSources, type PlanningIssue } from './service.ts';

export const openRouterEndpoint = 'https://openrouter.ai/api/v1/chat/completions';
export const OpenRouterKey = z.string().regex(/^sk-or-v1-[a-f0-9]{64}$/);

const failures: Record<number, PlanningIssue> = {
  401: 'key_refused', 402: 'no_credit', 403: 'key_refused', 404: 'model_missing',
  408: 'timeout', 429: 'busy', 503: 'busy', 504: 'timeout',
};
const reply = z.object({
  choices: z.tuple([z.object({ finish_reason: z.literal('stop'), message: z.object({ content: z.string() }) })]),
});

function readKey(path: string): string {
  if (!existsSync(path)) throw new PlanningError('no_key');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 128 || (process.platform !== 'win32' && (stat.mode & 0o077))) {
      throw new PlanningError('key_refused');
    }
    const key = OpenRouterKey.safeParse(readFileSync(fd, 'utf8').trim());
    if (!key.success) throw new PlanningError('key_refused');
    return key.data;
  } finally {
    closeSync(fd);
  }
}

export function openRouterPlanSource(
  keyPath: string,
  model: string,
  estimatedCostUsd: number,
  request = fetch,
  options?: { autofillShapes?: boolean },
): PlanSources['openrouter'] {
  const systemRules = rulesFor(options);
  return {
    model, estimatedCostUsd,
    supportsImages: true,
    hasKey: () => existsSync(keyPath),
    async ask(data, signal, image, instructions) {
      const userContent = image
        ? [
            { type: 'text', text: data },
            { type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.bytes.toString('base64')}` } },
          ]
        : data;
      const response = await request(openRouterEndpoint, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readKey(keyPath)}` },
        body: JSON.stringify({
          model, max_tokens: 4096, response_format: { type: 'json_object' },
          provider: { allow_fallbacks: false, require_parameters: true },
          messages: [{ role: 'system', content: instructions ?? systemRules }, { role: 'user', content: userContent }],
        }),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new PlanningError(failures[response.status] ?? 'failed');
      }
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 128 * 1024) throw new PlanningError('bad_reply');
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      let json: unknown;
      try {
        json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return '';
      }
      const result = reply.safeParse(json);
      return result.success ? result.data.choices[0].message.content : '';
    },
  };
}
