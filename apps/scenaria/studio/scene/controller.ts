import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { changesBetween, independent } from '../../../../libs/scenaria/revisions/changes.ts';
import { SnapshotName } from '../../../../libs/scenaria/revisions/snapshot.ts';
import { applyEdit, LockError, SceneConflict } from '../../../../libs/scenaria/scene/index.ts';
import { readSceneLight, type SetSceneLight } from '../../../../libs/scenaria/scene/lights.ts';
import { AccessUnavailable, Rejected, type Change, type Review, type Revisions, type Write } from './revisions.ts';

export type Session = {
  ownerId: string;
  current: () => string | undefined;
  api: Revisions;
  subscribe: (invalidate: (revisionId?: string) => void) => () => void;
};

type Pending = {
  change: Change; id: string; override: boolean; inverse?: Change;
  priorLamp?: SetSceneLight['light'] | undefined;
};
type Confirm = (question: string) => boolean;

function validatePendingLight(next: BuiltScene, item: Pending) {
  if (item.change.edit.type !== 'SetSceneLight' || !item.change.edit.light) return;
  const wasSaved = item.priorLamp;
  if (!wasSaved) return;
  const nowSaved = readSceneLight(next, item.change.target);
  if (!nowSaved) throw new SceneConflict('Lamp was removed');
  if (wasSaved.parent !== item.change.edit.light.parent && nowSaved.parent === item.change.edit.light.parent) {
    throw new SceneConflict('Lamp parent already changed');
  }
}

function prepare(base: BuiltScene, item: Pending, confirm: Confirm) {
  const command = { ...item.change, commandId: item.id, expectedRevision: base.revisionId };
  const actor = 'artist';
  const revisionId = 'local-' + item.id;
  try {
    return { ...applyEdit(base, command, { actor, revisionId }), body: { command } };
  } catch (error) {
    if (!(error instanceof LockError) || !error.confirmation) throw error;
    const details = error.locks.map(({ name, lock }) => `${name} (${lock} lock)`).join(', ');
    const message = details
      ? `Locked: ${details}. Override protection for this adjustment only? The lock will stay on.`
      : 'Override protection for this adjustment only? The lock will stay on.';
    if (!item.override && !confirm(message)) return;
    item.override = true;
    const confirmation = error.confirmation;
    return { ...applyEdit(base, command, { actor, revisionId, confirmation }), body: { command, confirmation } };
  }
}

type Stack = 'undo' | 'redo';
export type HistoryHooks = { onUndo?: () => void; onRedo?: () => void };
type HistoryEntry =
  | { kind: 'command'; change: Change; hooks?: HistoryHooks | undefined }
  | { kind: 'editor'; undo: () => void; redo: () => void };
type Save = { request: Write; prediction?: BuiltScene };

// The server proved independence for the first write only. Compare the
// acknowledged scene back to our prediction (it may contain new variants),
// then validate every remaining edit before advancing any of them.
function replay(saved: BuiltScene, prediction: BuiltScene, queue: Pending[]) {
  // A one-time override belongs to the reviewed base. Even independent
  // changes require the artist to review and confirm that adjustment again.
  if (queue.some(item => item.override)) return;
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const locks = new Map(saved.hierarchy.elements.map(e => [e.id, e.lock]));
  if (prediction.hierarchy.elements.some(e => locks.get(e.id) !== e.lock)) return;
  try {
    const changes = changesBetween(saved, prediction, equal, true, true);
    let next = saved;
    for (const item of queue) {
      if (changes.some(remote => !independent(saved, remote, item.change))) return;
      validatePendingLight(next, item);
      const result = prepare(next, item, () => false);
      if (!result) return;
      next = result.scene;
    }
    return next;
  } catch {
    // Structure, preconditions or variant bindings no longer match.
    return;
  }
}

// One writer per open scene. Freeze the exact request through ambiguous failures.
// Only the first edit has a real expectedRevision until the server acknowledges it.
export class SceneController {
  scene: BuiltScene;
  private base: BuiltScene;
  private session: Session;
  private confirm: Confirm;
  private queue: Pending[] = [];
  private stacks: Record<Stack, HistoryEntry[]> = { undo: [], redo: [] };
  private active: Save | undefined;
  private candidate: {
    send: (signal: AbortSignal) => Promise<{ scene: BuiltScene; inverse: Change }>;
    abort: AbortController;
    abandon?: (() => void) | undefined;
  } | undefined;
  private candidateEpoch = 0;
  private reconciling = false;
  private running = false;
  private refresh = false;
  private reading = false;
  private acknowledged = new Set<string>();
  private listeners = new Set<() => void>();
  private version = 0;
  private mounted = false;
  offline = false;
  localActions = 0;
  resetVersion = 0;
  error = '';
  snapshotName = '';
  snapshotError = '';
  conflict: BuiltScene | undefined;

  constructor(scene: BuiltScene, session: Session, confirm: Confirm) {
    this.base = this.scene = scene;
    this.acknowledged.add(scene.revisionId);
    this.session = session;
    this.confirm = confirm;
  }

  get owner() { return this.session.current() === this.session.ownerId; }
  get dirty() { return !!this.candidate || !!this.active || this.queue.length > 0; }
  get editable() { return this.owner && !this.conflict && !this.candidate && !this.reconciling && this.active?.request.path !== '/restore'; }
  get hasCandidate() { return !!this.candidate; }
  get ready() { return this.editable && !this.dirty && !this.offline && !this.refresh && !this.reading; }
  get pending() { return this.queue.map(item => item.change); }
  private get pendingFrameShadow() {
    return this.queue.some(item => this.writesFrameShadow(item.change));
  }
  private writesFrameShadow({ edit }: Change) {
    return edit.type === 'SetLightShadows' && edit.pieces.some(piece =>
      this.base.hierarchy.elements.some(e => e.id === piece.id && e.kind === 'frame'));
  }
  get canUndo() { return !!this.stacks.undo.length && this.editable && !this.pendingFrameShadow; }
  /** How many edits Undo would take back. */
  get edits() { return this.stacks.undo.length; }
  get canRedo() { return !!this.stacks.redo.length && this.editable && !this.pendingFrameShadow; }
  snapshot = () => this.version;
  subscribe = (listen: () => void) => {
    this.listeners.add(listen);
    return () => { this.listeners.delete(listen); };
  };
  whenReadyAt(revisionId: string, signal: AbortSignal): Promise<boolean> {
    return new Promise(resolve => {
      const stop = () => {
        unsubscribe();
        signal.removeEventListener('abort', check);
      };
      const check = () => {
        const valid = !signal.aborted && this.mounted && this.editable && !this.dirty && !this.offline &&
          this.scene.revisionId === revisionId;
        // A delayed revision notification can reread an already saved revision.
        if (valid && !this.ready && (this.refresh || this.reading)) return;
        stop();
        resolve(valid && this.ready);
      };
      const unsubscribe = this.subscribe(check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });
  }
  private emit() {
    this.version++;
    this.listeners.forEach(fn => fn());
  }

  connect() {
    this.mounted = true;
    const unsubscribe = this.session.subscribe(revisionId => this.sync(revisionId));
    this.retry(); // Close the gap between opening and subscribing.
    return () => { this.mounted = false; unsubscribe(); };
  }

  disconnect = () => {
    this.offline = true;
    this.refresh = true;
    this.emit();
  };
  retry = () => {
    this.offline = false;
    this.refresh = true;
    this.emit();
    void this.drain();
  };
  private sync(revisionId?: string) {
    if (revisionId && !this.offline && this.acknowledged.has(revisionId)) return;
    this.retry();
  }

  edit(change: Change, direction?: Stack, hooks?: HistoryHooks): true | undefined {
    if (!this.editable) return;
    try {
      const item: Pending = {
      change,
      id: crypto.randomUUID(),
      override: false,
      ...(change.edit.type === 'SetSceneLight' && change.edit.light && {
        priorLamp: readSceneLight(this.scene, change.target),
      }),
    };
      const result = prepare(this.scene, item, this.confirm);
      if (!result) return;
      item.inverse = result.inverse;
      const popped = direction ? this.stacks[direction].pop() : undefined;
      if (!direction) this.stacks.redo = [];
      const entryHooks = direction ? (popped?.kind === 'command' ? popped.hooks : undefined) : hooks;
      this.stacks[direction === 'undo' ? 'redo' : 'undo'].push({
        kind: 'command',
        change: result.inverse,
        ...(entryHooks && { hooks: entryHooks }),
      });
      this.scene = result.scene;
      this.queue.push(item);
      this.localActions++;
      this.error = '';
      if (direction === 'undo') entryHooks?.onUndo?.();
      else if (direction === 'redo') entryHooks?.onRedo?.();
      this.emit();
      void this.drain();
      return true;
    } catch (error) {
      this.error = error instanceof SceneConflict ? error.message : 'Check the values for this adjustment.';
      this.emit();
      return;
    }
  }

  recordEditorStep(redo: () => void, undo: () => void) {
    if (!this.editable) return;
    redo();
    this.stacks.redo = [];
    this.stacks.undo.push({ kind: 'editor', undo, redo });
    this.localActions++;
    this.emit();
  }

  step(direction: Stack) {
    if (direction === 'undo' ? !this.canUndo : !this.canRedo) return;
    const entry = this.stacks[direction].at(-1);
    if (!entry) return;
    if (entry.kind === 'editor') {
      this.stacks[direction].pop();
      if (direction === 'undo') entry.undo();
      else entry.redo();
      this.stacks[direction === 'undo' ? 'redo' : 'undo'].push(entry);
      this.localActions++;
      this.emit();
      return;
    }
    this.edit(entry.change, direction);
  }

  draftName(name: string) {
    if (name !== this.snapshotName) this.snapshotError = '';
    this.snapshotName = name;
    this.emit();
  }

  // Apply is a separate guarded endpoint. Serialize its receipt with manual
  // writes so SSE cannot replace the reviewed base or lose the undo record.
  applyCandidate(
    revision: string,
    send: (signal: AbortSignal) => Promise<{ scene: BuiltScene; inverse: Change }>,
    abandon?: () => void,
  ) {
    if (!this.ready || this.base.revisionId !== revision) return;
    this.candidateEpoch++;
    this.candidate = { send, abort: new AbortController(), abandon };
    this.emit();
    void this.drain();
  }

  /**
   * Abandons a pending or failed candidate/split apply without assuming it was
   * unapplied on the server. Reconciles server truth via an authoritative read
   * before resuming editing.
   */
  abandonCandidate() {
    if (!this.candidate) return;
    const { abort, abandon } = this.candidate;
    this.candidate = undefined;
    this.candidateEpoch++;
    this.reconciling = true;
    this.error = '';
    abort.abort();
    abandon?.();
    this.offline = false;
    this.refresh = true;
    this.emit();
    void this.drain();
  }

  /**
   * Applies a change only to the version that was reviewed, never to a later one. Nothing if that version
   * is gone or the artist keeps a lock. Otherwise whether the server took it, once `scene` shows the outcome.
   */
  applyReviewed(revision: string, change: Change): Promise<boolean> | undefined {
    if (!this.ready || this.base.revisionId !== revision) return;
    let prepared: ReturnType<typeof prepare>;
    try {
      prepared = prepare(this.base, { change, id: crypto.randomUUID(), override: false }, this.confirm);
    } catch (error) {
      this.error = error instanceof SceneConflict ? error.message : 'Check the values for this adjustment.';
      this.emit();
      return;
    }
    if (!prepared) return;
    const { body, inverse } = prepared;
    return new Promise(resolve => {
      let settled = false;
      let taken: boolean | undefined;
      const settle = (value: boolean) => {
        if (settled) return;
        settled = true;
        stop();
        resolve(value);
      };
      const stop = this.subscribe(() => {
        if (taken === undefined || this.candidate) return;
        settle(taken);
      });
      this.applyCandidate(revision, async signal => {
        try {
          const scene = await this.session.api.save({ path: '/commands', body }, signal);
          if (!scene) throw new Rejected('The scene could not be read. Check it and apply again.');
          taken = true;
          return { scene, inverse };
        } catch (error) {
          if (!(error instanceof Rejected)) throw error;
          taken = false;
          throw error.saved ? new Rejected('The scene changed, so nothing was applied. Check the latest version, then apply again.') : error;
        }
      }, () => settle(false));
    });
  }

  private async selectCandidate(entry: NonNullable<SceneController['candidate']>, epoch: number) {
    try {
      const { scene, inverse } = await entry.send(entry.abort.signal);
      if (!this.owner || !this.mounted || this.candidateEpoch !== epoch) return;
      this.acknowledged.add(scene.revisionId);
      this.base = this.scene = scene;
      this.stacks.undo.push({ kind: 'command', change: inverse });
      this.stacks.redo = [];
      this.localActions++;
      this.error = '';
    } catch (error) {
      if (this.candidateEpoch !== epoch) return;
      if (!(error instanceof Rejected)) throw error;
      this.error = error.message;
      this.refresh = true;
    }
    if (this.candidateEpoch === epoch) {
      this.candidate = undefined;
      this.emit();
    }
  }

  name(name: string) {
    if (!this.ready) return;
    this.snapshotName = name;
    const parsed = SnapshotName.safeParse(name);
    if (!parsed.success) {
      this.snapshotError = 'Snapshot names need 1–160 characters without control characters.';
      this.emit();
      return;
    }
    this.snapshotError = '';
    this.active = { request: { path: '/history', body: {
      commandId: crypto.randomUUID(), expectedRevision: this.base.revisionId, name: parsed.data,
    } } };
    this.emit();
    void this.drain();
  }

  restore(review: Review) {
    if (!this.ready || review.changes === null || review.current.revisionId !== this.base.revisionId) return;
    if (!this.confirm('Restore the whole scene and clear session undo and redo? Current locks stay in place.')) return;
    this.active = { request: { path: '/restore', body: {
      commandId: crypto.randomUUID(), expectedRevision: review.current.revisionId, revisionId: review.target.revisionId,
    } } };
    this.emit();
    void this.drain();
  }

  resolve(selected: Set<number>) {
    if (!this.owner || !this.conflict) return;
    const pending: Pending[] = [];
    const undo: Change[] = [];
    let next = this.conflict;
    try {
      for (const [index, original] of this.queue.entries()) {
        if (!selected.has(index)) continue;
        validatePendingLight(next, original);
        const item: Pending = {
          change: original.change,
          id: crypto.randomUUID(),
          override: false,
          ...(original.priorLamp !== undefined && { priorLamp: original.priorLamp }),
        };
        const result = prepare(next, item, this.confirm);
        if (!result) return;
        next = result.scene;
        pending.push({ ...item, inverse: result.inverse });
        undo.push(result.inverse);
      }
    } catch {
      this.error = 'A selected edit no longer applies. Deselect it or include its earlier changes.';
      this.emit();
      return;
    }
    const dropped = this.queue.length - pending.length;
    if (dropped && !this.confirm('Discard ' + dropped + ' pending edit(s)? This cannot be undone.')) return;
    this.base = this.conflict;
    this.conflict = undefined;
    this.stacks = { undo: undo.map(change => ({ kind: 'command', change })), redo: [] };
    this.resetVersion++;
    this.scene = next;
    this.queue = pending;
    this.localActions++;
    this.error = '';
    this.retry();
  }

  private nextSave(): Save {
    const result = prepare(this.base, this.queue[0]!, () => false);
    if (!result) throw new Rejected('Protection changed. Review the saved scene.');
    return { request: { path: '/commands', body: result.body }, prediction: result.scene };
  }

  private async write() {
    let save: Save;
    let saved: BuiltScene | undefined;
    let rebased = false;
    let inverse: Change | undefined;
    let frameWrite: boolean;
    try {
      save = this.active ??= this.nextSave();
      const request = save.request;
      frameWrite = request.path === '/commands' && this.writesFrameShadow(request.body.command);
      saved = await this.session.api.save(request.path === '/commands'
        ? { ...request, onRebase: () => { rebased = true; },
          ...(frameWrite && { onInverse: (value: Change) => { inverse = value; } }),
        } : request);
    } catch (error) {
      if (!(error instanceof Rejected)) throw error;
      if (!this.owner || !this.mounted) return;
      const snapshot = this.active?.request.path === '/history';
      this.active = undefined;
      if (snapshot) {
        this.snapshotError = 'Snapshot was not saved. ' + error.message;
        // Keep the queued edits on their original base. The server must
        // decide whether each edit can safely cross the intervening changes.
        if (!this.queue.length && error.saved) {
          this.acknowledged.add(error.saved.revisionId);
          this.scene = this.base = error.saved;
        }
        return;
      }
      this.error = error.message;
      if (this.queue.length) this.conflict = error.saved ?? this.base;
      else if (error.saved) {
        this.acknowledged.add(error.saved.revisionId);
        this.scene = this.base = error.saved;
      }
      return;
    }
    if (!this.owner || !this.mounted) return;
    this.active = undefined;
    this.error = '';
    if (save.request.path === '/history' && this.snapshotName.trim() === save.request.body.name) {
      this.snapshotName = '';
    }
    if (save.request.path === '/commands') {
      const previousInverse = this.queue.shift()?.inverse;
      if (inverse && previousInverse) for (const stack of Object.values(this.stacks)) {
        const index = stack.findIndex(entry => entry.kind === 'command' && entry.change === previousInverse);
        if (index !== -1) {
          const current = stack[index]!;
          if (current.kind === 'command') stack[index] = { ...current, change: inverse };
        }
      }
    }
    if (save.request.path === '/restore') {
      this.stacks = { undo: [], redo: [] };
      this.resetVersion++;
      this.localActions++;
    }
    if (saved) {
      this.acknowledged.add(saved.revisionId);
      this.base = saved;
      if (!this.queue.length) this.scene = saved;
      else if (save.prediction && (rebased ||
        JSON.stringify({ ...saved, revisionId: save.prediction.revisionId }) !== JSON.stringify(save.prediction))) {
        const predictedFrame = frameWrite ? save.prediction.hierarchy.elements.find(e => e.kind === 'frame') : undefined;
        const savedFrame = frameWrite ? saved.hierarchy.elements.find(e => e.kind === 'frame') : undefined;
        if (predictedFrame?.kind === 'frame' && predictedFrame.lit && savedFrame?.kind === 'frame' && savedFrame.lit) {
          predictedFrame.lit.feet = savedFrame.lit.feet;
        }
        const next = replay(saved, save.prediction, this.queue);
        if (next) this.scene = next;
        else this.conflict = saved;
      }
    }
  }

  private async readCurrent() {
    // Opening a scene can include artwork preparation after the network read.
    // Bound the whole refresh so a stalled adapter cannot hold the writer.
    this.reading = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Scene refresh timed out')), 30_000);
      });
      return await Promise.race([this.session.api.open(), deadline]);
    } finally {
      clearTimeout(timer);
      this.reading = false;
    }
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.mounted && this.owner && !this.offline && !this.conflict) {
        if (this.candidate) {
          await this.selectCandidate(this.candidate, this.candidateEpoch);
          continue;
        }
        if (!this.dirty) {
          if (!this.refresh) break;
          // Keep generation and history writes paused until the notified
          // revision is in view, even if another invalidation arrives.
          this.refresh = false;
          const previous = this.base;
          const current = await this.readCurrent();
          if (!this.owner || !this.mounted) break;
          if (this.error === AccessUnavailable.hint) this.error = '';
          if (!this.dirty && previous === this.base) {
            this.acknowledged.add(current.revisionId);
            this.base = this.scene = current;
            if (this.reconciling && current.revisionId !== previous.revisionId) {
              this.stacks = { undo: [], redo: [] };
              this.resetVersion++;
            }
          }
          if (!this.refresh) this.reconciling = false;
          this.emit();
          continue;
        }
        await this.write();
        this.emit();
      }
    } catch (error) {
      if (error instanceof AccessUnavailable) this.error = error.message;
      this.disconnect();
    } finally {
      this.running = false;
    }
  }
}
