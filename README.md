# Consortium

Consortium is a browser-based 3D isometric action-adventure prototype. Explore a forest across two linked realms, clear the fog of war, cleanse the Ancient Trees, and unlock the exit.

## Technology

- TypeScript
- Babylon.js
- Vite

## Getting started

```bash
npm install
npm run dev
```

Open the local URL reported by Vite. To create a production build:

```bash
npm run build
```

## Controls

| Input | Action |
| --- | --- |
| Left mouse button | Click-to-move |
| Right mouse drag | Rotate camera |
| `F` | Shift realm at a valid plate |
| `1` | Scan |
| `2` | Cleanse Charge |
| `W` | Blink to a visible path location |
| `E` | Time Shift |
| `` ` `` | Toggle debug overlay |

## Current gameplay

- Realm shifting between the Main and Torn realms.
- Persistent fog-of-war exploration and a player minimap.
- Five Ancient Tree cleansing objective with crystal interactions.
- Spawn and exit plates, collision-aware movement, camera obstruction handling, Blink, and Time Shift.

## Project layout

- `src/` — Babylon.js game, UI, player, world, abilities, fog, and minimap code.
- `public/assets/` — runtime GLBs and texture assets used by the build.
- `docs/` — practical development notes.
- `Game Assets/` and `Consortium 3Ds Max/` — retained local source-authoring material; they are not required by the browser runtime and are intentionally excluded from the repository.

## Git workflow

Use `main` for stable milestones. Create focused feature or fix branches for substantive work, make clear conventional commits, validate with `npx tsc --noEmit` and `npm run build`, and never commit dependencies, generated output, secrets, or local captures. Runtime `.glb` files are tracked through Git LFS.

## Development status and limitations

This is an in-development prototype, not a released or production-ready game. Gameplay and content are still being iterated. The source authoring files remain local; all required browser runtime assets are under `public/assets/`.

License: All rights reserved unless otherwise specified.
