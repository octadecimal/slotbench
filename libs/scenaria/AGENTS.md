# Scenaria's libraries

Follow the [instructions of the app](../../apps/scenaria/AGENTS.md), whose commands also check these libraries.

- All libraries are one package and one Nx project. They import each other by relative path.
- A library never imports the app. A test that needs the worker or the API goes in `apps/scenaria/tests`.
- List a package that a library imports in [`package.json`](package.json) here and in the [app's](../../apps/scenaria/package.json), with the same version. The release is built from the app's list.
