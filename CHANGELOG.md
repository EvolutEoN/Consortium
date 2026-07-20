# Changelog

All notable changes to Consortium are documented in this file.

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
