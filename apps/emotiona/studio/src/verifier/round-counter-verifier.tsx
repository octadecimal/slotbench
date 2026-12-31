import { Button } from "@slotbench/ui/button";
import { panelClassName } from "@slotbench/ui/panel";
import { useMemo, useState } from "react";
import {
  StatefulPoolSampler,
  type StatefulSampledRound,
  type VerifiedRoundCounterArchive,
} from "@emotiona/consumer";
import { formatSharePercentExact } from "./format";

export function RoundCounterPoolPanel({
  archive,
  onInspectRound,
}: {
  readonly archive: VerifiedRoundCounterArchive;
  readonly onInspectRound: (poolIndex: number) => void;
}) {
  const { stateTable } = archive;
  return (
    <section
      className={panelClassName()}
      aria-label="v10 state-conditioned Markov table"
    >
      <h2>State-conditioned Markov table (v10)</h2>
      <p className="ui-label">
        Stationary RTP: {formatSharePercentExact(stateTable.stationaryRtp)} ·
        Stationary hit rate:{" "}
        {formatSharePercentExact(stateTable.stationaryHitRate)} · Period{" "}
        {stateTable.period} · {stateTable.totalCombinations.toString()} stops ·
        Independent-spin variance disabled.
      </p>
      <div style={{ overflowX: "auto", marginTop: "0.75rem" }}>
        <table className="ui-table">
          <thead>
            <tr>
              <th>Entry</th>
              <th>Stationary weight π</th>
              <th>Mean return</th>
              <th>Hit rate</th>
              <th>Positive groups</th>
            </tr>
          </thead>
          <tbody>
            {stateTable.states.map((st) => (
              <tr key={st.entry}>
                <td>{st.entry}</td>
                <td>{formatSharePercentExact(st.stationaryWeight)}</td>
                <td>
                  {(
                    Number(st.meanReturn.numerator) /
                    Number(st.meanReturn.denominator)
                  ).toFixed(4)}
                  ×
                </td>
                <td>{formatSharePercentExact(st.hitRate)}</td>
                <td>{st.groups.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ marginTop: "0.75rem" }}>
        <Button
          type="button"
          variant="secondary"
          onClick={() => onInspectRound(0)}
        >
          Inspect retained round #0
        </Button>
      </div>
    </section>
  );
}

export function RoundCounterOfflinePlaytest({
  archive,
  onInspectRound,
}: {
  readonly archive: VerifiedRoundCounterArchive;
  readonly onInspectRound: (poolIndex: number) => void;
}) {
  const sampler = useMemo(() => new StatefulPoolSampler(archive), [archive]);
  const [counter, setCounter] = useState(0);
  const [spins, setSpins] = useState<readonly StatefulSampledRound[]>([]);

  function spin() {
    const sampled = sampler.sampleRandom(counter);
    setCounter(sampled.exit);
    setSpins((prev) => [sampled, ...prev].slice(0, 20));
  }

  return (
    <section
      className={panelClassName()}
      aria-label="v10 stateful offline playtest"
    >
      <h2>Stateful offline playtest (two-stage sampling)</h2>
      <p className="ui-label">
        Samples positive (exit, payout) groups by exact group mass for the
        current entry state, then uniformly among distinct retained seeds.
      </p>
      <div
        style={{
          display: "flex",
          gap: "0.75rem",
          alignItems: "center",
          marginTop: "0.75rem",
        }}
      >
        <strong>
          Current counter: {counter} / {archive.stateTable.threshold}
        </strong>
        <Button type="button" onClick={spin}>
          Spin from state {counter}
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setCounter(0);
            setSpins([]);
          }}
        >
          Reset to 0
        </Button>
      </div>
      {spins.length > 0 && (
        <ul style={{ marginTop: "0.75rem" }}>
          {spins.map((s, idx) => (
            <li key={`${s.ordinal}-${idx}`}>
              Entry {s.entry} → Exit {s.exit}
              {s.converted ? " (Mystery conversion!)" : ""} · Payout{" "}
              {(Number(s.payout) / 1_000_000).toFixed(2)}×{" "}
              <Button
                type="button"
                variant="secondary"
                onClick={() => onInspectRound(s.poolIndex)}
              >
                Replay #{s.ordinal}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
