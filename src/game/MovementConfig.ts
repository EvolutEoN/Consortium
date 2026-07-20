import type { RealmName } from "./ForestMap";

export const LEGACY_MOVE_SPEED = 6;
export const MAIN_REALM_MOVE_SPEED = LEGACY_MOVE_SPEED * 2;
export const TORN_REALM_MOVE_SPEED = MAIN_REALM_MOVE_SPEED * 2;
// The authored realm-plate collision top measures ~0.6148 world units. This
// gives it a small tolerance without turning generic walls into step-ups.
export const PLAYER_MAX_STEP_HEIGHT = .65;
// The authored Spawn Plate helper presents its full ~1.94-unit top as one
// collision step even though the visible asset contains stairs.
export const PLAYER_MAX_SPAWN_PLATE_STEP_HEIGHT = 2.05;
export const PLAYER_ENEMY_BODY_BLOCK_STRENGTH = .8;

export function movementSpeedForRealm(realm: RealmName) {
  return realm === "TORN" ? TORN_REALM_MOVE_SPEED : MAIN_REALM_MOVE_SPEED;
}
