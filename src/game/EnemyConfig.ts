import type { DifficultySettings } from "./DifficultyConfig";

export type EnemyType = "MELEE" | "RANGED";

export const GUARDIAN_COMPOSITION: readonly EnemyType[] = [
  "MELEE",
  "MELEE",
  "MELEE",
  "RANGED",
  "RANGED",
];

export const ENEMY_BASE_CONFIG = {
  MELEE: {
    moveSpeed: 3.15,
    aggressionRadius: 11,
    disengagementRadius: 18,
    attackRange: 1.35,
    attackCooldownMs: 1_150,
  },
  RANGED: {
    moveSpeed: 2.65,
    aggressionRadius: 15,
    disengagementRadius: 22,
    preferredMinimumRange: 7,
    preferredMaximumRange: 11,
    attackCooldownMs: 1_900,
  },
} as const;

export const ENEMY_PROJECTILE_SPEED = 10.5;
export const ENEMY_PROJECTILE_TIMEOUT_MS = 4_500;
export const ENEMY_PROJECTILE_HIT_RADIUS = .78;
export const ENEMY_DEATH_VISUAL_MS = 480;
export const ENEMY_HIT_FLASH_MS = 170;
export const ENEMY_RETURN_TOLERANCE = .3;
export const ENEMY_COLLISION_RADIUS = .43;

export const AMBIENT_GROUP_MEMBER_SPACING = 2.1;
export const AMBIENT_SPAWN_ATTEMPTS = 320;
export const AMBIENT_ZONE_RESPAWN_MS = 180_000;
export const AMBIENT_ZONE_RESPAWN_RETRY_MS = 1_000;
export const ENCOUNTER_SIGHT_CHECK_INTERVAL_MS = 150;
export const ENCOUNTER_LOST_SIGHT_GRACE_MS = 1_500;
export const GUARDIAN_RING_MINIMUM_RADIUS = 4.5;
export const GUARDIAN_RING_MAXIMUM_RADIUS = 7.4;
export const GUARDIAN_GROUP_ALERT_RADIUS = 13;

export function enemyMaximumHealth(type: EnemyType, difficulty: DifficultySettings) {
  return type === "MELEE" ? difficulty.meleeEnemyHealth : difficulty.rangedEnemyHealth;
}

export function enemyOutgoingDamage(type: EnemyType, difficulty: DifficultySettings) {
  return type === "MELEE" ? difficulty.meleeContactDamage : difficulty.rangedProjectileDamage;
}
