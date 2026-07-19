import type { DifficultySettings } from "./DifficultyConfig";

export type EnemyType = "MELEE" | "RANGED";

export const AMBIENT_GROUPS_PER_REALM = 4;
export const AMBIENT_GROUP_SIZES = [2, 3, 4, 5] as const;

export const GROUP_COMPOSITION: Record<(typeof AMBIENT_GROUP_SIZES)[number], readonly EnemyType[]> = {
  2: ["MELEE", "MELEE"],
  3: ["MELEE", "MELEE", "MELEE"],
  4: ["MELEE", "MELEE", "MELEE", "RANGED"],
  5: ["MELEE", "MELEE", "MELEE", "RANGED", "RANGED"],
};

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

export const AMBIENT_GROUP_MINIMUM_SEPARATION = 18;
export const AMBIENT_GROUP_PLAYER_CLEARANCE = 16;
export const AMBIENT_GROUP_TREE_CLEARANCE = 10;
export const AMBIENT_GROUP_PLATE_CLEARANCE = 8;
export const AMBIENT_GROUP_MEMBER_SPACING = 2.1;
export const AMBIENT_SPAWN_ATTEMPTS = 320;
export const GUARDIAN_RING_MINIMUM_RADIUS = 4.5;
export const GUARDIAN_RING_MAXIMUM_RADIUS = 7.4;

export function enemyMaximumHealth(type: EnemyType, difficulty: DifficultySettings) {
  return type === "MELEE" ? difficulty.meleeEnemyHealth : difficulty.rangedEnemyHealth;
}

export function enemyOutgoingDamage(type: EnemyType, difficulty: DifficultySettings) {
  return type === "MELEE" ? difficulty.meleeContactDamage : difficulty.rangedProjectileDamage;
}
