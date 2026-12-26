import type { ReactNode } from "react";
import { Icon } from "../icon/index.ts";
import type { IconName } from "../icon/index.ts";

export const blockIcons = {
  call: "bolt",
  "wait-for-event": "wave",
  "wait-for-time": "timer",
  set: "setv",
  run: "orch",
  sequence: "down",
  together: "together",
  "first-of": "first",
  if: "branch",
  "for-each": "loop",
} as const satisfies Readonly<Record<string, IconName>>;

export type BlockKind = keyof typeof blockIcons;

/** A plain word, or something the data names. */
export type BlockWord = { readonly verb: string } | { readonly code: string };

/** A quoted text in what a row writes, as the data has it. */
const fixedText = /("(?:[^"\\]|\\.)*")/;

function Code({ children }: { readonly children: string }) {
  return (
    <span className="ui-block-code">
      {children.split(fixedText).map((piece, index) =>
        index % 2 ? (
          <span key={index} className="ui-block-text">
            {piece}
          </span>
        ) : (
          piece
        ),
      )}
    </span>
  );
}

/** The blocks of one list, in order. A label names a branch. */
export function BlockList({
  label,
  children,
}: {
  readonly label?: string;
  readonly children: ReactNode;
}) {
  return (
    <>
      {label !== undefined && (
        <div className="ui-block-branch" aria-hidden="true">
          {label}
        </div>
      )}
      <ol className="ui-block-list" aria-label={label}>
        {children}
      </ol>
    </>
  );
}

/** One block. Its children are the lists inside it. */
export function BlockRow({
  kind,
  words,
  then,
  selected = false,
  onSelect,
  action,
  children,
}: {
  readonly kind: BlockKind;
  readonly words: readonly BlockWord[];
  readonly then?: string;
  readonly selected?: boolean;
  readonly onSelect: () => void;
  /** A button beside the row, such as one that opens what the block names. */
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  const written = words.map((word) => ("verb" in word ? word.verb : word.code));
  const title = [written.join(" "), then].filter(Boolean).join(", ");
  const row = (
    <div className="ui-block-line">
      <button
        type="button"
        className="ui-block"
        aria-current={selected ? "true" : undefined}
        title={title}
        aria-label={title}
        onClick={onSelect}
      >
        <Icon name={blockIcons[kind]} />
        {words.map((word, index) =>
          "verb" in word ? (
            <span key={index} className="ui-block-verb">
              {word.verb}
            </span>
          ) : (
            <Code key={index}>{word.code}</Code>
          ),
        )}
        {then !== undefined && <span className="ui-block-then">{then}</span>}
      </button>
      {action}
    </div>
  );
  return (
    <li>
      {children ? (
        <div className="ui-block-container">
          {row}
          <div className="ui-block-body">{children}</div>
        </div>
      ) : (
        row
      )}
    </li>
  );
}

/** What starts an orchestration. */
export function BlockStart({
  outside = false,
  children,
}: {
  /** It starts outside the round, so the math does not record it. */
  readonly outside?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="ui-block-start" data-outside={outside || undefined}>
      <Icon name="wave" />
      {children}
    </div>
  );
}
