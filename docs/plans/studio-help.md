# Emotiona help page

**Status:** complete
**Area:** Emotiona

The in-app guide has merged.

[Planning index](../plans.md) · [Studio workflow](solar-ridge.md) · [Release history](release-history.md)

**Goal** A first-time member can explain how Emotiona turns payout targets into a pool and how the genetic algorithm searches for better odds.

## Why

Emotiona shows targets, draws, kept results and optimization scores across different views. A short guide gives members a place to connect those ideas and look up unfamiliar labels while they work.

## Decisions

1. Keep the guide in the app. Write short, friendly sections a 15-year-old can read, with particular attention to genetic algorithms and their role in Studio. Requested on 2026-12-15.
2. Use restrained monochrome icons to break up the section headings. Keep the circled 1, 2 and 3 markers in the genetic algorithm example as the visual reference. The mockup's visual direction was approved on 2026-12-15.
3. Explain how Emotiona works. Center the copy on what the app does and why, leaving click-by-click instructions to the guided sample. Confirmed on 2026-12-15.
4. Use the name **Emotiona** in Help. Add a little more detail where it makes the explanation easier to follow. Confirmed on 2026-12-15.

## Slices

### Slice 1: In-app help for slot math

- **Status:** merged in #89
- **Merge:** on green

Members can open Help beside the Studio version to learn how fixed-payout runs turn targets into quotas and how the genetic algorithm searches for better odds. Closing the guide returns them to their work.

Rules:

- Keep Help immediately after the version and before account actions on Welcome, in the workspace and on both account pages. Keep its 44 × 44 pixel target beside the version at 320px and leave the guided sample header unchanged.
- Keep the title and Close button visible as the guide scrolls. Close and Escape return focus to Help. Preserve the current view, draft and selected run, including work behind account pages.
- Defer required release updates while Help is open. Keep Changelog independent.
- Identify the guide as fixed-payout help. Distinguish odds from quotas, candidate from retained RTP, and the supply efficiency estimate from the measured test run.
