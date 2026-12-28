# Real runs of the picture jobs

[Slice 9](../../animatica-foundation.md#slice-9-pictures-for-animation) of the foundation plan asks for one real run of each job. These ran on Desktop on Dec 27, 2026, on ComfyUI's normal queue.

- **Coin and paint:** revision `925e8c50`.
- **Redraw, burst, parts by words and parts by points:** revision `dbc6eec8`.

The first redraw, burst and parts runs, at `925e8c50`, were bad because of our own prompts and a missing side check. The redraw prompt asked for no pose, so the arms stayed crossed. The burst prompt described no motion and reused the seed of a take that the trial had rejected, so it gave a still flame. Parts reported both arms as found on the wrong sides. The runs below replace those three.

## Times, memory and sizes

| Job             | Seconds | Peak memory, MiB of 12,282 | Delivered files, bytes                                                |
| --------------- | ------: | -------------------------: | --------------------------------------------------------------------- |
| Redraw          |      46 |                     11,433 | PNG 595,098 and 605,666                                               |
| Parts by words  |       9 |                      9,920 | 9 PNG masks, 2,147 to 11,073 each                                     |
| Parts by points |       6 |                      3,328 | 9 PNG masks, 2,142 to 11,262 each                                     |
| Paint in        |      31 |                     11,745 | PNG 879,127                                                           |
| Burst           |      18 |                     11,127 | PNG 2,118,019. WebP 583,748, half 218,078. AVIF 513,652, half 150,959 |
| Coin            |      45 |                     11,567 | PNG 67,415. WebP 13,716, half 6,036. AVIF 10,170, half 5,015          |

Seconds are for the whole command, with any model loading. Memory is the highest sample of the whole graphics card, not of one job alone.

## What the pictures show

The sheets are smaller WebP copies of the results.

- [pictures-redraw-fox.webp](pictures-redraw-fox.webp): **Good:** the same face and colours, arms down, hands empty. **Not:** the orb stays and floats, the purple inner sleeves are gone, and each redraw has an arm close to the coat or a hand over the tail.
- [pictures-parts-fox.webp](pictures-parts-fox.webp): **Good:** points give both arms and both legs on the right sides, and words mark what they cannot confirm as unclear. **Not:** in both runs, "torso" is only the under-robe and belt pieces, yet it is reported as found.
- [pictures-paint-fox.webp](pictures-paint-fox.webp): **Good:** no pixel outside the mask changed. **Not:** small nicks in the gold trim and a slightly ragged hem when enlarged.
- [pictures-burst.webp](pictures-burst.webp): **Good:** frames 1 to 3 flash and frames 4 to 10 are a starburst with sparks, on a transparent background. **Not:** the starburst barely moves, then jumps to a flat cloud that never fades.
- [pictures-coin.webp](pictures-coin.webp): **Good:** one coin through a whole turn, with its rim and clean edges. **Not:** it has more than the eight rays asked for, and half size shows coloured speckles.

## Points for each part

The run with points got these, in pixels of the trial's `parts/fox.png`. Left and right are the viewer's.

```json
{
  "left-arm": {
    "positive": [
      { "x": 258, "y": 370 },
      { "x": 228, "y": 480 }
    ],
    "negative": [{ "x": 310, "y": 470 }]
  },
  "right-arm": {
    "positive": [
      { "x": 528, "y": 370 },
      { "x": 555, "y": 480 }
    ],
    "negative": [{ "x": 480, "y": 470 }]
  },
  "left-leg": {
    "positive": [
      { "x": 318, "y": 680 },
      { "x": 305, "y": 722 }
    ],
    "negative": [{ "x": 300, "y": 600 }]
  },
  "right-leg": {
    "positive": [
      { "x": 442, "y": 680 },
      { "x": 470, "y": 716 }
    ],
    "negative": [{ "x": 480, "y": 600 }]
  }
}
```

## Known limits

- The orb stays in the redraws and floats.
- The burst jumps to a flat cloud. Its flash and some sparks touch the frame's edge, where they are cut off.
- Words find only the under-robe as the torso. They leave 47% of the fox unclaimed, and points leave 41%.
- With points, the `left-leg` mask has a stray 2-pixel speck at (219, 435) and (220, 435), on the glove of the left arm.

## Full results

On Desktop and on the laptop (Strix) at the same path, not in the repository. Each checksum is from the command under [Check the files](../../mockups/animatica-studio/NOTES.md#check-the-files), with the filter `*`.

| Folder                                                | What                                              | Files | Checksum, Dec 27, 2026                                             |
| ----------------------------------------------------- | ------------------------------------------------- | ----: | ------------------------------------------------------------------ |
| `%USERPROFILE%\animatica-evidence\foundation-9`       | The first runs, with the coin and paint used here |    27 | `a9ed0cbf4dff74b4e6917872be5a257b68c35b055f59a11c9c5e239dd9f46edf` |
| `%USERPROFILE%\animatica-evidence\foundation-9-run-2` | Redraw, burst and both parts runs                 |    29 | `2c56c7c168ff2ea276de801a71c26273c75b542d4180043d911fcc6c8ec2067e` |
