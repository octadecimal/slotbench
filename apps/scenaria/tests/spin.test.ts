import assert from 'node:assert/strict';
import test from 'node:test';
import { restAfter, turnReels, type Turn } from '../studio/scene/spin.ts';

test('reels turn until they are stopped, then slow down and rest on the saved scene', () => {
  const length = 9;
  for (const frames of [1, 7, 48, 49, 50, 200]) {
    let turn: Turn = { offset: 0 };
    for (let i = 0; i < frames; i++) {
      turn = turnReels(turn, 1 / 60, true, length);
      assert.ok(turn.offset > 0 && turn.offset < length);
    }
    let last = Infinity;
    let steps = 0;
    while (turn.offset) {
      const next = turnReels(turn, 1 / 60, false, length);
      if (next.offset) {
        const moved = next.offset - turn.offset;
        assert.ok(moved > 0 && moved <= last + 1e-9, 'never speeds up or turns back');
        last = moved;
      }
      turn = next;
      assert.ok(++steps < 150, 'stops within two and a half seconds');
    }
    assert.deepEqual(turn, { offset: 0 });
  }
});

test('a stop that spans a hidden tab ends at rest', () => {
  assert.deepEqual(turnReels({ offset: 3.5 }, 600, false, 9), { offset: 0 });
  const stopping = turnReels({ offset: 8 }, 1 / 60, false, 9);
  assert.ok(stopping.offset);
  assert.deepEqual(turnReels(stopping, 600, false, 9), { offset: 0 });
});

test('a stopping reel can spin again, and a reel at rest stays there', () => {
  assert.deepEqual(turnReels({ offset: 0 }, 1 / 60, false, 9), { offset: 0 });
  const stopping = turnReels({ offset: 8 }, 1 / 60, false, 9);
  assert.equal(stopping.stop?.at, 18);
  const again = turnReels(stopping, 1 / 60, true, 9);
  assert.equal(again.stop, undefined);
  assert.ok(again.offset > 8 && again.offset < 9);
});

test('slow frames get as much rest as they took, and stop the reels in the same time', () => {
  assert.equal(restAfter(16.7), 0);
  assert.equal(restAfter(50), 0);
  assert.equal(restAfter(300), 300);
  // No callback comes while a tab is hidden or a computer sleeps, so the time away counts as one frame.
  assert.equal(restAfter(600_000), 1000);
  for (const seconds of [1 / 60, 0.15, 0.6]) {
    let turn: Turn = { offset: 0.5 };
    let passed = 0;
    while (turn.offset) {
      turn = turnReels(turn, seconds, false, 9);
      passed += seconds;
    }
    assert.ok(passed < 2.5 + seconds, `${passed} s in frames of ${seconds} s`);
  }
});
