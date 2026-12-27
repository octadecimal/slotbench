# Scenaria's libraries

Follow the [instructions of the app](../../apps/scenaria/AGENTS.md), whose commands also check these libraries.

- All libraries are one package and one Nx project. They import each other by relative path.
- A library never imports the app. A test that needs the worker or the API goes in `apps/scenaria/tests`.
- List a package that a library imports in [`package.json`](package.json) here and in the [app's](../../apps/scenaria/package.json), with the same version. The release is built from the app's list.

## Shared interface and theme

- **Theme and colors:** Scenaria's `[data-theme="scenaria"]` palette lives in [`libs/scenaria/ui/scenaria.css`](ui/scenaria.css) and its eight product-only colors in [`libs/scenaria/ui/product-colors.css`](ui/product-colors.css). Import [`libs/scenaria/ui/index.tsx`](ui/index.tsx) first in every page entry so Inter, the shared reset, `@slotbench/ui` styles, and the theme load in fixed order before screen CSS.
- **Shared parts:** Import `Button`, `FieldError`, `Field`, `SelectField`, `TextAreaField`, `Chip`, `Dot`, `EmptyState`, `ErrorState`, `Skeleton`, `MenuKey`, `panelClassName`, `dialogClassName`, `dialogActionsClassName`, `fieldClassName`, `segmentedClassName`, and `menuKeyClassName` from [`libs/scenaria/ui/index.tsx`](ui/index.tsx) (or `controls.tsx` in Node unit tests) rather than writing screen-local button, field, error, or panel styles.
- **Scenaria's own rules:** [`libs/scenaria/ui/ember.css`](ui/ember.css) keeps only what the shared library has no part for: pressed button bottom line, wrapped button line height/padding, `aria-disabled` pointer/hover overrides, `PanelToggle` hint, `Divider`, and `ember-comparison`. Use `--color-*` and shared tokens (`--text-*`, `--radius-*`, `--space-*`) in all Scenaria CSS.
