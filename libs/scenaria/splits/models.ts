// Names a method's missing models in words an artist can act on.
import type { Workflow, WorkflowDependencies } from '../contracts/index.ts';
import { splitWorkflows, type MethodStatus, type SplitMethod } from './index.ts';

export type CheckModels = (workflow: Workflow, signal?: AbortSignal) => Promise<WorkflowDependencies>;

const layered = 'Qwen-Image-Layered', kontext = 'FLUX.1 Kontext', checkpoint = 'FLUX.1 dev';

/** What a workflow is missing. A file that isn't one of the models we name keeps its own name. */
export function missingNames({ id }: Workflow, files: readonly string[]) {
  const names = files.map(file => /^qwen/.test(file) ? layered : /kontext/.test(file) ? kontext : /^flux1-dev/.test(file) && !/controlnet/.test(file) ? checkpoint : file);
  return names.length ? [...new Set(names)]
    : [`the ComfyUI nodes for ${
      id === 'qwen-image-layered' ? layered
      : id === 'flux-layer-fill' || id === 'flux-concept' ? checkpoint
      : id === 'ultrasharp-board' ? '4x-UltraSharp'
      : kontext
    }`];
}

/** Shown beside a method and in Chat. */
export function missingSentence(names: readonly string[]) {
  const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1)! : names[0]!;
  const several = names.length > 1 || list.startsWith('the ');
  return `Needs ${list}, which ${several ? 'aren’t' : 'isn’t'} installed on the computer that runs ComfyUI.`;
}

/** Checks every workflow of a method. */
export async function checkMethod(method: SplitMethod, check: CheckModels, limitMs?: number): Promise<MethodStatus> {
  return { method, ...await checkWorkflows(Object.values(splitWorkflows(method)), check, limitMs) };
}

type ModelStatus = { status: 'ready' | 'unknown' } | { status: 'missing'; reason: string };

/** A check that takes too long tells nothing about the models. */
export async function checkWorkflows(workflows: readonly Workflow[], check: CheckModels, limitMs = 3000): Promise<ModelStatus> {
  const signal = AbortSignal.timeout(limitMs);
  const found = await Promise.all(workflows.map(async workflow => ({ workflow,
    ...await check(workflow, signal).catch((): WorkflowDependencies => ({ status: 'offline', missingFiles: [] })) })));
  const missing = found.filter(({ status }) => status === 'missing_dependency' || status === 'unknown_workflow');
  if (missing.length) {
    const names = missing.flatMap(({ workflow, missingFiles }) => missingNames(workflow, missingFiles));
    return { status: 'missing', reason: missingSentence([...new Set(names)]) };
  }
  return { status: found.every(({ status }) => status === 'ready') ? 'ready' : 'unknown' };
}
