# Slice 11: Parts and Joints Trial Results

Record of findings for `animatica-foundation/11` ("Prove parts and joints") across the fixed 12-character set (`apps/animatica/trials/parts`).

## What the cutting pictures showed

Across the 24 Stage B cutting pictures (2 per character, **one try for each picture**, with fixed seeds before marking and without picking a better try):

- **Held things omitted:** The held thing is missing in **4 of 4** cutting pictures of characters with a prop (`04-rabbit-cook` `cut-1` and `cut-2`, wooden spoon omitted; `07-gardener-woman` `cut-1` and `cut-2`, hanging lantern omitted).
- **Tails omitted:** The tail is missing in **2 of 12** cutting pictures of tailed characters (`06-tabby-cat` `cut-2` and `08-mouse-waistcoat` `cut-1`).
- **Four-legged animals:** `06-tabby-cat` `cut-2` and both `12-triceratops` `cut-1` and `cut-2` stand upright on two legs; `06-tabby-cat` `cut-1` has five legs (a raised waving paw sticking out of the chest plus all four standing legs). **0 of 4** cutting pictures is the four-legged animal as it was.
- **Tails split behind a limb or boot:** In **5** cutting pictures (5 of 12 tailed cutting pictures; 5 of the 10 where the tail appeared), a piece of the tail is cut off behind a boot, a leg, or a wrist (`01-fox-wizard` `cut-1` and `cut-2` behind the left boot; `03-pirate-parrot` `cut-1` and `cut-2` behind the right black leg; `08-mouse-waistcoat` `cut-2` behind the right wrist).

Counts come directly from the hand-marking notes in `absent.json` and the 12-character table in `apps/animatica/trials/parts/src/fixed-set.ts`.

## Hint for cutting a four-legged character

Plain guidance for whoever builds the cutting screen later (also stored beside `four-legs` in `apps/animatica/trials/parts/src/kinds.ts` as `CHARACTER_KINDS["four-legs"].cuttingHint`; it is a hint, not an error, and stops nothing):

> Cutting works best for characters that stand on two legs. A four-legged animal may come out standing upright or with a leg too many, so look at the picture before you go on.
