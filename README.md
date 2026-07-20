# Consortium

Consortium v0.1.3 is a browser-based 3D isometric action-adventure prototype. Explore a forest across two linked realms, clear the fog of war, cleanse the Ancient Trees, and unlock the exit.

[Patch Notes — v0.1.3](docs/patch-notes/v0.1.3.md)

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
| `Q` | Arc Slash: launch a wide travelling slash; each kill restores 2 health and struck enemies are knocked back; 5-second Main Realm cooldown |
| `W` | Blink toward the cursor, correcting to the nearest safe landing within 25 units; unexplored terrain is allowed, while pits, enemies, and blockers remain invalid |
| `E` | Repulsor Emission: channel six pulses over 3 seconds; moving interrupts, every pulse applies a 70% slow for 3 seconds, knockback is stronger, and the sixth deals 1 HP; 35-second Main cooldown (17.5 seconds in Torn) |
| `R` | Chain Execution: jump through intermediate world collision to safe enemy endpoints, chaining up to 10 kills; each kill restores 4 health; no target does not consume the ability |
| `` ` `` | Toggle debug overlay |

## Current gameplay

- Choose Easy or Hard before starting. Easy respawns the prince at the authored Main Realm Spawn Plate with full health while preserving tree, crystal, exit, fog, minimap, and cleared-guardian progress. Hard makes enemies tougher, faster, and more aggressive; death resets the complete run while retaining the selected difficulty.
- Begin with a two-step introduction, then receive one-time contextual tutorials only when combat, damage, realm shifting, Ancient Trees, cleansing, streaks, or the Exit first become relevant. Skip All Tutorials persists across future runs; `?tutorial=1` replays the flow for a test session.
- Control a procedural prince with collision-aware movement, a basic multi-target sword attack, Arc Slash, nearest-safe Blink, Repulsor Emission, and endpoint-safe Chain Execution.
- Fight ambient enemy groups placed by authored GLB Spawn Zones in both realms. Each zone uses its named melee/ranged composition and independently restores its full group 3 minutes after every member is defeated.
- Every uncleansed Ancient Tree has a dedicated Torn Realm group of five guardians: three melee and two ranged. Scan remains locked until all five are defeated, clearing the group restores the active Torn Realm timer to 60 seconds, and the full group returns on a later Torn entry until its tree is cleansed.
- Shift between the Main and Torn realms at valid Split Plates. Realm state, enemy encounters, guardian clearance, and crystal progress persist across shifts.
- Torn Realm is a high-risk power state: cooldowns started there are 50% shorter, including the return shift, while all damage received by the player is doubled.
- Scan a cleared tree in the Torn Realm to reveal its active crystal pattern, then return to the Main Realm, activate Cleanse Charge, and break the valid crystals. Cleansing all five Ancient Trees activates the exit.
- Enemy attacks use one player-health and death pipeline. Enemies provide 80% soft movement resistance instead of acting as absolute player walls, while Blink, Chain Execution, spawning, and enemy spacing retain full body exclusion.
- The inactive Exit Plate can be entered normally and accepts otherwise-safe Blink or ability landings, but it completes nothing until all five Ancient Trees are cleansed and the plate activates.
- Easy death respawns with progression preserved, Hard death resets the run, and entering an authored pit triggers the same lethal-death outcome. Arc Slash and Repulsor Emission can knock enemies into pits for authoritative kills.
- Persistent fog-of-war exploration and discovered minimap markers track progress through the forest without restricting Blink destinations, while Spawn, Split, and Exit Plates, camera obstruction handling, realm collapse, and level completion remain active parts of the loop.

## Project layout

- `src/` — Babylon.js game, UI, player, world, abilities, fog, and minimap code.
- `public/assets/` — runtime GLBs and texture assets used by the build.
- `docs/` — practical development notes.
- `Game Assets/` and `Consortium 3Ds Max/` — retained local source-authoring material; they are not required by the browser runtime and are intentionally excluded from the repository.

## Git workflow

Use `main` for stable milestones. Create focused feature or fix branches for substantive work, make clear conventional commits, validate with `npx tsc --noEmit` and `npm run build`, and never commit dependencies, generated output, secrets, or local captures. Runtime `.glb` files are tracked through Git LFS.

## Production deployment

After every completed Consortium change, deploy the linked `consortium-game` Vercel project with `npx vercel --prod --yes`, then verify [https://www.evoluteon.com/consortium/](https://www.evoluteon.com/consortium/) returns the new production build. The authored level GLBs remain the local source assets; production loads losslessly partitioned glTF packages from `public/assets/levels/level1/web/` so every deployed file stays below Vercel's 100 MB limit.

## Development status and limitations

Version 0.1.3 is the Progressive Tutorial & Loading UX patch for this in-development prototype. Gameplay and content remain in active iteration; all required browser runtime assets are under `public/assets/`.

License: All rights reserved unless otherwise specified.
