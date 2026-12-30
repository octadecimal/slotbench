import { ideaData, readProposal, type IdeaReply, type IdeaRequest } from './idea.ts';
import {
  buildSymbolPlanData, buildSymbolPlanInstructions, readSymbolPlanReply, type SymbolPlanReply, type SymbolPlanRequest,
} from './symbols.ts';

export const defaultSubscriptionModel = 'gemini-4-neon-low';

export type PlanningIssue = 'disabled' | 'missing' | 'signed_out' | 'allowance' | 'timeout' | 'busy'
  | 'no_key' | 'key_refused' | 'no_credit' | 'model_missing' | 'bad_reply' | 'failed' | 'cleanup';

export class PlanningError extends Error {
  readonly code: PlanningIssue;

  constructor(code: PlanningIssue) {
    super(code);
    this.code = code;
  }
}

export interface PlanImageInput {
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly bytes: Buffer;
}

export interface PlanProvider {
  model: string;
  supportsImages?: boolean;
  ask(data: string, signal: AbortSignal, image?: PlanImageInput, instructions?: string): Promise<string>;
}

export interface PlanSources {
  subscription: PlanProvider & { enabled: boolean; installed(): boolean };
  openrouter: PlanProvider & { hasKey(): boolean; estimatedCostUsd: number };
}

export function ideaPlanner(
  sources?: PlanSources,
  stop?: AbortSignal,
  options?: { autofillShapes?: boolean },
) {
  let busy = false;
  return {
    status() {
      return {
        subscription: {
          enabled: sources?.subscription.enabled ?? false,
          installed: sources?.subscription.installed() ?? false,
          model: sources?.subscription.model ?? defaultSubscriptionModel,
        },
        openrouter: {
          hasKey: sources?.openrouter.hasKey() ?? false,
          model: sources?.openrouter.model ?? 'openai/gpt-6.1-terra',
          estimatedCostUsd: sources?.openrouter.estimatedCostUsd ?? 0.001,
        },
      };
    },
    async plan(input: IdeaRequest, disconnect: AbortSignal): Promise<IdeaReply> {
      if (busy) throw new PlanningError('busy');
      if (!sources) throw new PlanningError(input.source === 'subscription' ? 'disabled' : 'no_key');
      const provider = sources[input.source];
      const signal = AbortSignal.any([disconnect, AbortSignal.timeout(60_000), ...(stop ? [stop] : [])]);
      busy = true;
      try {
        let feedback: string[] | undefined;
        for (let attempt = 0; attempt < 2; attempt++) {
          signal.throwIfAborted();
          const response = await provider.ask(ideaData(input, feedback, options), signal);
          signal.throwIfAborted();
          const result = readProposal(input, response, options);
          if (!Array.isArray(result)) return result;
          feedback = result;
        }
        throw new PlanningError('bad_reply');
      } catch (error) {
        if (signal.aborted) throw new PlanningError('timeout');
        throw error instanceof PlanningError ? error : new PlanningError('failed');
      } finally {
        busy = false;
      }
    },
    async planSymbols(
      input: SymbolPlanRequest,
      image: PlanImageInput | undefined,
      disconnect: AbortSignal,
    ): Promise<SymbolPlanReply> {
      if (busy) throw new PlanningError('busy');
      if (!sources) throw new PlanningError(input.source === 'subscription' ? 'disabled' : 'no_key');
      const provider = sources[input.source];
      const usedImage = Boolean(image && provider.supportsImages);
      const signal = AbortSignal.any([disconnect, AbortSignal.timeout(60_000), ...(stop ? [stop] : [])]);
      busy = true;
      try {
        let feedback: string[] | undefined;
        for (let attempt = 0; attempt < 2; attempt++) {
          signal.throwIfAborted();
          const response = await provider.ask(
            buildSymbolPlanData(input, usedImage, feedback),
            signal,
            usedImage ? image : undefined,
            buildSymbolPlanInstructions(input.mode),
          );
          signal.throwIfAborted();
          const result = readSymbolPlanReply(input, response, usedImage);
          if (!Array.isArray(result)) return result;
          feedback = result;
        }
        throw new PlanningError('bad_reply');
      } catch (error) {
        if (signal.aborted) throw new PlanningError('timeout');
        throw error instanceof PlanningError ? error : new PlanningError('failed');
      } finally {
        busy = false;
      }
    },
  };
}
