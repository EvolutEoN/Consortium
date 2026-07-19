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
| Left mouse button | Basic sword attack; cleanse a valid, in-range Main Realm crystal instead while Cleanse Charge is active |
| Right mouse button / right hold | Move to a valid world location |
| Middle mouse drag | Rotate the camera |
| `F` | Shift Realm at a valid Split Plate |
| `1` | Scan a nearby Ancient Tree in the Torn Realm after its guardians are defeated |
| `2` | Activate Cleanse Charge |
| `Q` | Arc Slash: launch a travelling slash for about 3.2 seconds; each kill restores 1 health; 5-second cooldown |
| `W` | Press once to Blink directly toward the current cursor; hover the W card to preview range; all visibility, collision, pit, and safe-landing restrictions still apply |
| Hold `E` | Time Shift, rewinding the player's recent position |
| `R` | Chain Execution: select a highlighted reachable enemy, charge to the first target, then blink-chain up to 10 kills; each kill restores 4 health; 45-second cooldown |
| `` ` `` | Toggle debug overlay |

## Current gameplay

- Choose Easy or Hard before starting. Easy respawns the prince at the authored Main Realm Spawn Plate with full health while preserving tree, crystal, exit, fog, minimap, and cleared-guardian progress. Hard makes enemies tougher, faster, and more aggressive; death resets the complete run while retaining the selected difficulty.
- Control a procedural prince with collision-aware movement, a basic multi-target sword attack, the Q Arc Slash, direct-to-cursor safe Blink, Time Shift, and Chain Execution.
- Fight ambient enemy groups placed by authored GLB Spawn Zones in both realms. Each zone uses its named melee/ranged composition and independently restores its full group 3 minutes after every member is defeated.
- Every uncleansed Ancient Tree has a dedicated Torn Realm group of five guardians: three melee and two ranged. Scan remains locked until all five are defeated, clearing the group restores the active Torn Realm timer to 60 seconds, and the full group returns on a later Torn entry until its tree is cleansed.
- Shift between the Main and Torn realms at valid Split Plates. Realm state, enemy encounters, guardian clearance, and crystal progress persist across shifts.
- Scan a cleared tree in the Torn Realm to reveal its active crystal pattern, then return to the Main Realm, activate Cleanse Charge, and break the valid crystals. Cleansing all five Ancient Trees activates the exit.
- Enemy attacks use one player-health and death pipeline. Easy death respawns with progression preserved, Hard death resets the run, and entering an authored pit triggers the same lethal-death outcome rather than returning to the latest safe position.
- Persistent fog-of-war exploration and discovered minimap markers track progress through the forest, while Spawn, Split, and Exit Plates, camera obstruction handling, realm collapse, and level completion remain active parts of the loop.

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
