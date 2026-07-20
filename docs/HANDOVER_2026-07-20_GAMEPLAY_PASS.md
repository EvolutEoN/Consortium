# Consortium gameplay handover — 20 July 2026

## Purpose and repository state

This document hands the current playable prototype to the next ChatGPT/Codex session. It covers the concentrated combat, enemy AI, realm, ability, camera, objective, UI, and streak work completed during the approximately four-hour implementation window ending on 20 July 2026.

- Repository: `J:\Consortium`
- Integration branch: `main`
- Runtime: Babylon.js + TypeScript + Vite
- Primary validation: `npx tsc --noEmit` and `npm run build`
- Local playtest: `http://127.0.0.1:5173/`
- Same-WiFi preview: `http://192.168.1.2:4173/`
- Runtime assets are in `public/assets/`; source-authoring folders remain excluded.

The implementation is intentionally split into focused controllers. Do not collapse player visuals into collision code, enemy visuals into enemy gameplay bodies, or ability state machines into `Game.ts`.

## Current player loop

1. Choose Easy or Hard.
2. Explore the Main Realm, clear fog, and fight ambient encounter groups.
3. Use an authored Split Plate and `F` to enter the Torn Realm.
4. Defeat all five guardians at an uncleansed Ancient Tree.
5. Use `1` Paracausal Sight in the Torn Realm to reveal the valid crystal pattern.
6. Return to the Main Realm, use `2` Destructive Force, and click the remembered valid crystals.
7. Cleanse all five Ancient Trees. The objective changes to `FIND THE EXIT`, a green completion message appears, and the exit unlocks.
8. Reach the exit to complete the level.

The objective HUD is collapsible from its right arrow. Five red/green boxes show Ancient Tree progress. The realm label is top-right, health is a centered top bar, and abilities occupy the bottom bar.

## Controls and abilities

| Input | Current behavior |
| --- | --- |
| Left mouse | Basic sword attack, or break a valid in-range crystal while Destructive Force is active |
| Right mouse / hold | Move on authored surfaces; deliberately clicking a pit commands the player into it and causes a lethal fall |
| Middle mouse drag | Rotate camera |
| `F` | Shift realm at a valid Split Plate |
| `1` | Paracausal Sight; Torn-only, guardian-gated scan |
| `2` | Destructive Force; Main-only cleanse window |
| `Q` | Wide deep-blue travelling Arc Slash |
| `W` | Direct-to-cursor Blink; hover the W card to show its radius |
| `E` | Repulsor Emission; stationary three-second, six-pulse channel |
| `R` | Automatic random-target Chain Execution in range |
| Backtick | Toggle debug overlay |

All cooldowns started in the Torn Realm are 50% shorter. This includes Blink, Repulsor Emission, Arc Slash, Chain Execution, Paracausal Sight, and the return Realm Shift cooldown. Destructive Force is Main-only and therefore retains its Main Realm cooldown. Damage received by the player in the Torn Realm is doubled after difficulty tuning.

Current base tuning:

- Blink: 25-unit range, 10-second Main cooldown.
- Repulsor Emission: six expanding pulses over a three-second channel, 35-second Main cooldown (17.5 seconds in Torn). Every pulse applies a 70% slow for three seconds; pulses one through five push without damage, while pulse six pushes harder and deals 1 HP. Right-click movement interrupts the remaining channel.
- Arc Slash: 2 damage, 175-degree authored arc, deep-blue travelling wave, 5-second Main cooldown, 2 HP per kill, and 2.25-unit knockback. The 2.25 impulse is the requested 50% increase over the former 1.5-unit target.
- Chain Execution: 20-unit acquisition range, up to 10 enemies, 45-second Main cooldown, 4 HP per confirmed kill. `R` chooses a random valid reachable target automatically. If none exists, it shows `NO ENEMIES IN RANGE.` and does not consume the ability.
- Paracausal Sight: five-second reveal and five-second Torn cooldown (half of its 10-second base).
- Destructive Force: 10-second active window and 20-second Main cooldown.
- Realm duration: Torn Realm lasts 60 seconds unless refreshed by guardian progression; its final ten and five seconds use urgent HUD states.

## Combat, health, and difficulty

`PlayerCombatController` owns player health, damage, death, regeneration, basic attacks, Arc Slash damage/healing, and its travelling slash objects. Enemy attacks feed one damage pipeline.

- Easy enemy damage: melee 3.8, ranged 1.9. Ranged is exactly half of melee.
- Hard enemy damage: melee 8, ranged 4. Ranged is exactly half of melee.
- Torn Realm doubles the final incoming amount, so the currently displayed hit message reflects the actual applied damage.
- Easy maximum health is 100. Easy passively regenerates 1 HP per 2 seconds.
- Hard passively regenerates 1 HP per 4 seconds.
- On Easy, a confirmed enemy kill refreshes a five-second 1 HP-per-second regeneration window.
- Arc Slash restores 2 HP per confirmed kill.
- Chain Execution restores 4 HP per confirmed kill.
- Low health shifts the health bar from green toward red and increases a red screen-edge vignette.
- Every hit briefly intensifies the vignette and applies a very small screen shake.
- Pit death uses the same death pipeline. Easy preserves world/objective progress on respawn; Hard resets the run.

## Player and enemy visuals

`PlayerVisualController` and `ChibiCharacterVisual` build the visible characters procedurally from Babylon primitives. The original player capsule and enemy gameplay meshes remain invisible collision/detection bodies.

- Player: cyan faceless chibi, large spherical head, compact torso and limbs, sword, procedural idle/walk/attack/hit/Blink/Repulsor Emission feedback.
- Melee enemies: the same base faceless chibi proportions in red with a simple melee weapon.
- Ranged enemies: the same base proportions in purple/orange with a simple ranged weapon/staff.
- Visual children are non-pickable and collision-disabled.
- Shared materials/effect objects are reused; per-frame or per-kill material creation is avoided.

## Enemy encounters and AI

`EnemyEncounterManager` owns ambient and guardian groups; `EnemyController` owns individual movement, attack, health, death visuals, and knockback response.

- One member detecting the player alerts the full encounter.
- The group remains engaged while any living member has line of sight.
- Lost sight uses a 1.5-second grace period before the group disengages and returns to origin.
- Encounter line-of-sight checks are throttled to one check every 150 ms (about 6.7 checks per second per encounter) and reuse cached group data.
- Movement uses cached authored collision and surface registries, bounded steering probes, and no scene-wide mesh scans per enemy per frame.
- Melee enemies chase into attack range. Ranged enemies approach/retreat to their preferred range and fire collision-aware projectiles.
- Ambient groups respawn as a complete group 180 seconds after the whole group dies, never on individual deaths.
- Each Ancient Tree has five Torn guardians: three melee and two ranged. Guardian clearance gates scanning.
- Arc Slash applies damage first, then knockback to survivors. Movement is stepped in small increments to avoid tunnelling. Crossing an authored pit produces an authoritative enemy kill, so healing, streaks, guardian progress, and ambient-group completion remain correct.

## Fog, camera, world, and ancient trees

- Persistent fog exploration is tracked per realm and drawn on the minimap.
- Enemy visibility is governed by fog state, not distance from the player. Enemies should not slowly disappear merely because a chase stretches out.
- Camera occlusion fades eligible scenery between the camera and player but explicitly preserves Ancient Tree red crystals and scan-critical visuals.
- Imported GLB material/texture bindings were repaired after an earlier runtime regression. Avoid recreating imported materials broadly during level setup.
- Ancient Trees use their authored distinct meshes and corruption/crystal treatment rather than ordinary-tree presentation.
- Realm surface and collision registries are cached during level loading. Player movement, enemy movement, Blink, ability landing, and projectiles query those registries.
- Pit picking explicitly prefers an authored pit hit over overlapping ground. Player movement commits a fall only near an intentionally selected pit destination; normal pathing still obeys blockers and surfaces.

## Kill streak system

`KillStreakController` consumes authoritative enemy-killed events and deduplicates by enemy ID.

- The streak resets after 15 seconds without a kill, on player death, run reset, or level completion. Realm shifts do not reset it.
- The persistent tracker is on the left with visible spacing below the objective. It shows the count and draining 15-second inactivity bar.
- Tracker color progresses from muted steel/bronze through increasingly warm gold, reaching bright gold at tier 10 / 50 kills.
- The current narrator callout appears centered below the health bar. Rapid kills update the one existing callout; cards never stack.
- Custom lines progress from `THE BLADE STIRS` through `THE CROWN CLAIMS ALL`.
- Every five kills increases a reused visual tier on the player/sword, up to 50. Reset fades those visuals over approximately one second and leaves no active particles/update work.

## Important code ownership

| File | Responsibility |
| --- | --- |
| `src/game/Game.ts` | Lifecycle and controller orchestration only |
| `src/game/Level1Loader.ts` | Imported level registry, authored metadata, collision/surface caches |
| `src/game/RealmManager.ts` | Active realm, realm shift/collapse, surface queries, collision-line and pit queries |
| `src/game/PlayerController.ts` | Invisible capsule movement/fall state and visual-controller delegation |
| `src/game/PlayerVisualController.ts` | Player chibi and lightweight procedural feedback |
| `src/game/ChibiCharacterVisual.ts` | Shared configurable chibi construction/animation |
| `src/game/PlayerCombatController.ts` | Player health, damage/death/regen, basic attack, Arc Slash |
| `src/game/AbilityController.ts` | Blink targeting, range, cooldown, and safe endpoint resolution |
| `src/game/GroundSlamController.ts` | Repulsor Emission channel, pulses, cooldown, VFX, and HUD state |
| `src/game/ExitGateController.ts` | Locked Exit Plate barrier message and safe knockback; no lock or force-field visuals |
| `src/game/ChainExecutionController.ts` | Automatic execution chain state machine |
| `src/game/EnemyEncounterManager.ts` | Group alert/LOS/respawn/guardian lifecycle and authoritative enemy events |
| `src/game/EnemyController.ts` | Individual enemy health, locomotion, attacks, visuals, knockback |
| `src/game/KillStreakController.ts` | Streak timing, deduplication, callout and visual tier |
| `src/game/TreeAbilityController.ts` | Paracausal Sight and Destructive Force states |
| `src/game/FogOfWarController.ts` | Realm exploration and visibility |
| `src/game/CameraOcclusionController.ts` | Camera obstruction fading and exclusions |
| `src/game/UIManager.ts` / `src/style.css` | HUD markup/state and presentation |
| `src/game/*Config.ts` | Central gameplay tuning values |

## Recent implementation chronology

The concentrated pass is represented by these commits, oldest first:

1. `7c60e25` — completed the broad combat/gameplay polish foundation: procedural combat, enemy behavior, abilities, movement/collision, realm and UI integration.
2. `055f5ab` — restored enemy pursuit and repaired level material/texture presentation.
3. `278159d` — tuned abilities and corrected Ancient Tree camera-occlusion behavior.
4. `2ae1970` — streamlined combat and objective HUD, including the revised cleanse-only objective/exit transition.
5. `a54dece` — refined health feedback and increased Blink range.
6. `04304a8` — expanded Time Shift behavior and fog concealment.
7. `5ee484e` — corrected enemy fog visibility and enlarged combat HUD/description presentation.
8. `811bcef` — refined Arc Slash and replaced descending cooldown presentation with red overlays/timers and recharging feedback.
9. `04d2654` — made Time Shift instant and removed Arc Slash's duplicate close-body effect.
10. `f3aa7ae` — renamed realm abilities to Paracausal Sight and Destructive Force and centered realm-lock overlays.
11. `a06a0c1` — added the authoritative Consortium-themed escalating kill streak, reused player/sword effects, timer, and narrator callout.
12. Final handover pass — moved the streak tracker below the objective, shortened it to 15 seconds, added gold tier progression, repaired intentional player pit entry, added 50%-stronger Arc knockback and enemy pit kills, halved Torn cooldowns, doubled Torn incoming damage, refreshed documentation, and rebuilt the preview.

Use `git log --since="5 hours ago" --date=iso --oneline` and `git show <commit>` if exact patch-level history is needed.

## Validation and next playtest checklist

The TypeScript compiler and Vite production build pass. The next manual playtest should deliberately verify the spatial/game-feel cases that build tooling cannot prove:

1. Right-click the center and edge of multiple pits in both realms; the player should walk to the selected hole, fall, and use the correct Easy/Hard death outcome.
2. Hit enemies from several Arc Slash angles. Survivors should move approximately 2.25 units unless blocked, and enemies crossing a pit should die exactly once and grant exactly one kill/heal/streak increment.
3. Cast W, Q, Repulsor Emission, R, and Paracausal Sight in Torn and confirm each cooldown overlay uses half its Main duration. Confirm the return `F` cooldown is five seconds after entering Torn.
4. Take identical melee and ranged hits in Main and Torn; Torn should remove exactly twice the health after difficulty tuning.
5. Confirm the streak tracker has a visible gap below expanded objective content, drains over 15 seconds, progresses toward gold, and resets/fades cleanly.
6. Confirm the centered narrator callout does not overlap the health bar and rapid Chain Execution kills update one callout rather than stacking.
7. Confirm enemies continue chasing while visible, respect the 1.5-second lost-sight grace, do not see/walk through authored collision, and remain hidden in unexplored fog.

Do not commit `dist/`, `node_modules/`, screenshots, source-authoring folders, credentials, or local server logs.
