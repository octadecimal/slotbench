import { useEffect, useId, useRef, useState } from 'react';
import { SplitMethod, splitMethodText, type MethodStatus } from '../../../../libs/scenaria/splits/saved.ts';

/** The ways this app can split a concept. Undefined when splitting isn't enabled. */
export type Splits = {
  /** Asks which ways can run now. */
  load: () => Promise<MethodStatus[] | { methods: MethodStatus[]; checked?: boolean | undefined }>;
  /** The way a saved approval uses. Only Edit plan can change it. */
  fixed?: SplitMethod | undefined;
  /** The way the last build used. */
  last?: SplitMethod | undefined;
  /** The way a finished scene was split, when it is split again. It is chosen first. */
  again?: SplitMethod | undefined;
  /** The local app made this concept with version 5 of the concept workflow. */
  localV5?: boolean | undefined;
};

/** The way a first build starts with. */
const firstMethod = (splits: Splits | undefined): SplitMethod => splits?.localV5 ? 'step-by-step' : 'combined';

/** Which way is chosen: the artist's, or the first one that can run. Nothing is until the check is done. */
export function useSplitChoice(splits: Splits | undefined) {
  const [methods, setMethods] = useState<MethodStatus[]>();
  const [checked, setChecked] = useState(true);
  const [picked, pick] = useState<SplitMethod>();
  const [checks, recheck] = useState(0);
  const load = splits?.load;
  useEffect(() => {
    if (!load) return;
    let active = true;
    void load().then(reply => {
      if (!active) return;
      const found = Array.isArray(reply) ? reply : reply.methods;
      setChecked(Array.isArray(reply) ? true : reply.checked ?? true);
      setMethods(found);
      // A way that has gone since doesn't stay chosen.
      pick(chosen => found.some(({ method, status }) => method === chosen && status === 'missing') ? undefined : chosen);
    });
    return () => { active = false; };
  }, [load, checks]);
  const missing = (method: SplitMethod) => methods?.find(found => found.method === method && found.status === 'missing');
  const method = splits?.fixed ?? picked ?? (methods && [splits?.again ?? firstMethod(splits), ...SplitMethod.options].find(option => !missing(option)));
  return { methods, checked, missing, method, pick, check: () => recheck(checks + 1), ready: !!methods && !!method && !missing(method) };
}

export function SplitChoice({ splits, choice: { methods, checked, missing, method, pick } }: {
  splits: Splits; choice: ReturnType<typeof useSplitChoice>;
}) {
  const { fixed, last, again, localV5 } = splits;
  const [work, first] = again ? ['split', again] as const : ['build', firstMethod(splits)] as const;
  const prefix = useId();
  const note = !methods ? 'Checking which models are installed…'
    : !method || missing(method) ? `The ${work} can’t start until what’s missing is installed. Then open this again.`
    : methods.some(({ status }) => status === 'unknown')
      ? checked
        ? `ComfyUI doesn’t answer, so its models couldn’t be checked. The ${work} waits for it.`
        : `Models are checked when the ${work} starts.`
    : !fixed && missing(first)
      ? `${splitMethodText[method].name} is chosen, because ${splitMethodText[first].name} needs a model that isn’t installed.` : '';
  const choices = useRef<HTMLFieldSetElement>(null);
  const told = methods ? note : '';
  // The dialog's buttons stay in view, so a choice made for the artist, and its reason, must not be behind them.
  useEffect(() => {
    if (!told) return;
    choices.current?.querySelector('[role="status"]')?.scrollIntoView({ block: 'nearest' });
    choices.current?.querySelector('input:checked')?.closest('label')?.scrollIntoView({ block: 'nearest' });
  }, [told]);
  return <fieldset className="cr-split" ref={choices}>
    <legend>How to split the picture</legend>
    {SplitMethod.options.map(option => {
      const { name, description } = splitMethodText[option];
      const found = missing(option);
      return <label key={option}>
        <input type="radio" name={prefix} value={option} checked={option === method}
          disabled={!methods || found !== undefined || (fixed !== undefined && option !== fixed)} aria-labelledby={`${prefix}-${option}`}
          aria-describedby={`${prefix}-${option}-about`}
          onChange={() => pick(option)} />
        <strong id={`${prefix}-${option}`}>{name}</strong>
        <span id={`${prefix}-${option}-about`}>
          {description}{option === last && ' Used in the last build.'}{option === again && ' In use now.'}
          {localV5 && option === 'one-pass' && <em>May leave a side piece in the scenery or on the frame.</em>}
          {found?.status === 'missing' && <em>{found.reason}</em>}
        </span>
      </label>;
    })}
    {fixed && <p>The saved plan uses {splitMethodText[fixed].name}. Choose Edit plan to pick another way.</p>}
    <p role="status">{note}</p>
  </fieldset>;
}
