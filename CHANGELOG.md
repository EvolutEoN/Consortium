# Changelog

All notable changes to Consortium are documented in this file.

## [0.1.3] - 2026-07-20

### Added

- Progressive contextual tutorial flow.
- Skip All Tutorials control with persistent completion state and Escape support.
- Automatic loading-screen gameplay and lore tips.
- Enemy slow-duration indicators.
- Inactive Exit Plate locked notice.
- Post-Dimensional Combat Report at successful run completion.
- Dedicated Easy recovery and Hard mission-failure screens.

### Changed

- Opening tutorial reduced from 13 steps to a two-step introduction.
- Ability guidance now appears during the first authoritative combat encounter.
- Loading screen simplified to remove technical startup descriptions and numeric percentages.
- Blink now permits unexplored safe destinations.

### Removed

- Locked Exit Plate force-field and player knockback.
- Locked Exit Plate traversal and ability-landing restrictions.
- Fog-of-war visibility requirement for Blink.

### Fixed

- Authored pit rims stopping player movement before the existing lethal fall pipeline could begin.

## [0.1.2] - 2026-07-20

### Changed

- Chain Execution target acquisition now tests a bounded set of safe enemy endpoints and stops at the first valid landing instead of allocating and sorting broad sample sets for every enemy.
- Ground Slam is renamed Repulsor Emission; normal and final knockback are doubled, every pulse slows enemies by 70% for 3 seconds, and cooldown is 35 seconds in Main or 17.5 seconds in Torn.
- Chain Execution debug output now reports acquisition duration, candidates inspected, endpoint probes, and current-chain average/max timings.

### Fixed

- Severe frame stalls during Chain Execution target acquisition.
- Production deployment failure caused by monolithic level files exceeding Vercel's 100 MB per-file limit.

### Removed

- Exit Plate holographic lock and force-field visuals; the gameplay barrier, lock message, knockback, Blink denial, and ability restrictions remain active.

## [0.1.1] - 2026-07-20

### Added

- Ground Slam ability
- Central Ground Slam channel bar
- Locked Exit Plate holographic lock and force field
- Nearest-safe Blink correction

### Changed

- Enemy player-body blocking from a full hard block to 80% soft resistance
- Split Plate ready copy from “SHIFT READY” to “PRESS F TO SHIFT REALM”
- Chain Execution traversal from collision-following route movement to safe endpoint jumps

### Fixed

- Player becoming trapped on the initial Spawn Plate
- Chain Execution failing when world collision lay between player and enemy
- Blink rejecting visually valid path targets because of collision-helper picking
- Locked Exit Plate lacking physical and visual feedback

### Removed

- Time Shift and its rewind/health-recovery implementation
