import { isDeepStrictEqual } from 'node:util';
import { OperationInput, OperationResult, type ImageOperations } from '../../../libs/scenaria/contracts/index.ts';

export async function runOperation(provider: ImageOperations, raw: unknown, signal: AbortSignal) {
  const input = OperationInput.parse(raw);
  const { requestId, workflow: { id, version } } = input;
  signal.throwIfAborted();
  const result = OperationResult.parse(await provider.run(input, signal));
  signal.throwIfAborted();
  if (result.requestId !== requestId || result.workflow.id !== id || result.workflow.version !== version) {
    throw new Error('Operation response mismatch');
  }
  const { operation, seed } = input;
  const { provenance, layer } = result;
  if (operation.kind !== 'concept' && (!layer || !isDeepStrictEqual(layer.operation, operation)
    || (seed !== undefined && 'prompt' in operation && layer.seed !== seed))) {
    throw new Error('Layer evidence mismatch');
  }
  if (provenance && ((seed !== undefined && seed !== provenance.seed)
    || ('prompt' in operation && provenance.prompt !== operation.prompt))) {
    throw new Error('Operation evidence mismatch');
  }
  if (operation.kind === 'concept' && (!provenance
    || provenance.instructions !== operation.instructions
    || !isDeepStrictEqual(provenance.references, operation.references)
    || !isDeepStrictEqual(result.dimensions, operation.dimensions))) {
    throw new Error('Concept evidence mismatch');
  }
  return result;
}
