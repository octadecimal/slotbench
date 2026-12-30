import { z } from 'zod';
import { contains, Dimensions, GridPlacement, Id, Region, SceneIdentity } from '@slotbench/scene';

export {
  BuiltScene,
  Color,
  Element,
  Hierarchy,
  Layout,
  Lock,
  Look,
  Placement,
  PortraitLayout,
  SceneDocument,
  SceneIdentity,
  SceneNight,
  SceneSymbol,
  SymbolId,
  UnbuiltScene,
  VariantRef,
} from '@slotbench/scene';

const named = { id: Id, name: z.string().trim().min(1) };
const children = z.array(Id).min(1);
const group = z.strictObject({ ...named, kind: z.literal('group'), children });
const reels = z.strictObject({ ...named, kind: z.literal('reels') });

type TreeNode = { id: string; kind: string; children?: string[] };

// Walk from the ordered roots. A second visit means a cycle or a second
// parent. Checking coverage also catches cycles disconnected from every root.
function validTree({ roots, elements }: { roots: string[]; elements: TreeNode[] }): boolean {
  const nodes = new Map(elements.map(node => [node.id, node]));
  if (nodes.size !== elements.length) return false;
  const pending = [...roots];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    const node = nodes.get(id);
    if (!node || visited.has(id)) return false;
    visited.add(id);
    for (const child of node.children ?? []) pending.push(child);
  }
  return visited.size === elements.length;
}

function validRoles({ roots, elements }: { roots: string[]; elements: TreeNode[] }): boolean {
  const ids = (kind: string) => elements.filter(e => e.kind === kind).map(e => e.id);
  const [reels, foregrounds, panels] = [ids('reels'), ids('foreground'), ids('panel')];
  return ids('background').length === 1 && reels.length === 1 && ids('frame').length <= 1
    && foregrounds.length <= 1 && foregrounds.every(id => roots.includes(id))
    && panels.length <= 1 && panels.every(id => elements.some(e => e.children?.includes(id) && e.children.includes(reels[0]!)));
}

export const ApprovedBreakdown = SceneIdentity.extend({
  approvalId: Id,
  planRevision: z.int().positive(),
  conceptId: Id,
  source: Dimensions,
  grid: GridPlacement,
  roots: children,
  elements: z.array(z.discriminatedUnion('kind', [
    group, reels,
    // The build finds a Panel. Nobody approves one.
    z.strictObject({ ...named, kind: z.enum(['background', 'frame', 'prop', 'foreground']), region: Region }),
  ])),
}).refine(validTree, 'Expected one ordered tree')
  .refine(validRoles, 'Expected one background and reels, and at most one frame and foreground')
  .refine(plan => contains(plan.source, plan.grid.opening)
    && plan.elements.every(e => !('region' in e) || contains(plan.source, e.region)),
  'Opening and subjects must fit the approved concept');
export type ApprovedBreakdown = z.infer<typeof ApprovedBreakdown>;
