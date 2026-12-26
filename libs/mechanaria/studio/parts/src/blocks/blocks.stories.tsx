import { Button } from "@slotbench/ui/button";
import { useState } from "react";
import { BlockList, BlockRow, BlockStart } from "./blocks.tsx";
import type { BlockKind, BlockWord } from "./blocks.tsx";

export default { title: "Editor parts/Blocks" };

interface Sample {
  readonly kind: BlockKind;
  readonly words: readonly BlockWord[];
  readonly then?: string;
  readonly branches?: readonly (readonly [
    label: string,
    rows: readonly Sample[],
  ])[];
}

const call = (code: string, then: string): Sample => ({
  kind: "call",
  words: [{ verb: "call" }, { code }],
  then,
});

const samples: readonly Sample[] = [
  {
    kind: "if",
    words: [{ verb: "if" }, { code: "event.wins.count > 0" }],
    branches: [
      [
        "then",
        [
          {
            kind: "first-of",
            words: [{ verb: "first of" }],
            then: "the first to finish wins, the rest are cancelled",
            branches: [
              [
                "branch 1",
                [
                  {
                    kind: "for-each",
                    words: [
                      { verb: "for each" },
                      { code: "win" },
                      { verb: "in" },
                      { code: "event.wins" },
                    ],
                    branches: [
                      [
                        "do",
                        [
                          {
                            kind: "together",
                            words: [{ verb: "together" }],
                            then: "go on when all have finished",
                            branches: [
                              [
                                "branch 1",
                                [call("lines.show(win)", "wait for shown")],
                              ],
                              [
                                "branch 2",
                                [call('audio.play("Line win")', "continue")],
                              ],
                            ],
                          },
                          {
                            kind: "wait-for-time",
                            words: [{ verb: "wait" }, { code: "250 ms" }],
                          },
                        ],
                      ],
                    ],
                  },
                ],
              ],
              [
                "branch 2",
                [
                  {
                    kind: "wait-for-event",
                    words: [
                      { verb: "wait for" },
                      { code: "input.skipPressed" },
                    ],
                  },
                ],
              ],
            ],
          },
        ],
      ],
      [
        "else",
        [
          {
            kind: "sequence",
            words: [{ verb: "in order" }],
            then: "one after another",
            branches: [
              [
                "do",
                [
                  call("highlight.clear()", "wait for cleared"),
                  call("counter.countTo(0)", "continue"),
                ],
              ],
            ],
          },
          {
            kind: "set",
            words: [
              { verb: "set" },
              { code: "shown.balance" },
              { verb: "to" },
              { code: "event.runningTotal" },
            ],
          },
          {
            kind: "run",
            words: [{ verb: "run" }, { code: "Count the award up" }],
          },
        ],
      ],
    ],
  },
];

function Rows({
  rows,
  selected,
  onSelect,
}: {
  readonly rows: readonly Sample[];
  readonly selected: Sample | undefined;
  readonly onSelect: (row: Sample) => void;
}) {
  return rows.map((row, index) => (
    <BlockRow
      key={index}
      kind={row.kind}
      words={row.words}
      {...(row.then && { then: row.then })}
      selected={row === selected}
      onSelect={() => onSelect(row)}
      {...(row.kind === "run" && {
        action: (
          <Button size="small" variant="secondary">
            Open
          </Button>
        ),
      })}
    >
      {row.branches?.map(([label, inner]) => (
        <BlockList key={label} {...(label !== "do" && { label })}>
          <Rows rows={inner} selected={selected} onSelect={onSelect} />
        </BlockList>
      ))}
    </BlockRow>
  ));
}

export const AllBlocks = () => {
  const [selected, setSelected] = useState<Sample>();
  return (
    <div>
      <BlockStart>on wins evaluated</BlockStart>
      <BlockList>
        <Rows rows={samples} selected={selected} onSelect={setSelected} />
      </BlockList>
      <BlockStart outside>on input.spinPressed</BlockStart>
    </div>
  );
};

const sequence: Sample = {
  kind: "sequence",
  words: [{ verb: "in order" }],
  then: "one after another",
  branches: [
    [
      "do",
      [
        call("reels.spin()", "wait for spun"),
        {
          kind: "wait-for-time",
          words: [{ verb: "wait" }, { code: "250 ms" }],
        },
      ],
    ],
  ],
};

export const Selected = () => (
  <div>
    <BlockList>
      <Rows
        rows={[sequence]}
        selected={sequence.branches?.[0]?.[1][0]}
        onSelect={() => {}}
      />
    </BlockList>
    <BlockList>
      <Rows rows={[sequence]} selected={sequence} onSelect={() => {}} />
    </BlockList>
  </div>
);

const long: Sample = {
  kind: "set",
  words: [
    { verb: "set" },
    { code: "shown.balance" },
    { verb: "to" },
    {
      code: '"A text that is far too long to stand in one row of a narrow dock"',
    },
  ],
};

export const CutRow = () => (
  <div style={{ width: 320 }}>
    <BlockList>
      <Rows rows={[long]} selected={undefined} onSelect={() => {}} />
    </BlockList>
  </div>
);
