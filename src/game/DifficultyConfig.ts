export type DifficultyId = "EASY" | "HARD";

export type DifficultySettings = {
  id: DifficultyId;
  label: "Easy" | "Hard";
  description: string;
  playerMaximumHealth: number;
  meleeEnemyHealth: number;
  rangedEnemyHealth: number;
  meleeContactDamage: number;
  rangedProjectileDamage: number;
  enemyMovementSpeedMultiplier: number;
  enemyAggressionRadiusMultiplier: number;
  enemyAttackCooldownMultiplier: number;
};

export const DIFFICULTY_SETTINGS: Record<DifficultyId, DifficultySettings> = {
  EASY: {
    id: "EASY",
    label: "Easy",
    description: "Recommended for learning the realm-shifting and Ancient Tree loop.",
    playerMaximumHealth: 100,
    meleeEnemyHealth: 3,
    rangedEnemyHealth: 3,
    // Easy retains a light five-percent reduction while ranged attacks remain
    // exactly half the melee damage.
    meleeContactDamage: 3.8,
    rangedProjectileDamage: 1.9,
    enemyMovementSpeedMultiplier: 1,
    enemyAggressionRadiusMultiplier: 1,
    enemyAttackCooldownMultiplier: 1,
  },
  HARD: {
    id: "HARD",
    label: "Hard",
    description: "Recommended after learning the game. Enemies are tougher, faster and more aggressive. Death resets the run.",
    playerMaximumHealth: 100,
    meleeEnemyHealth: 5,
    rangedEnemyHealth: 4,
    meleeContactDamage: 8,
    rangedProjectileDamage: 4,
    enemyMovementSpeedMultiplier: 1.15,
    enemyAggressionRadiusMultiplier: 1.25,
    enemyAttackCooldownMultiplier: .8,
  },
};

const HARD_RESTART_SESSION_KEY = "consortium:hard-restart";

export function retainHardDifficultyForRestart() {
  sessionStorage.setItem(HARD_RESTART_SESSION_KEY, "HARD");
}

export function takeRestartDifficulty(): DifficultyId | null {
  const stored = sessionStorage.getItem(HARD_RESTART_SESSION_KEY);
  sessionStorage.removeItem(HARD_RESTART_SESSION_KEY);
  return stored === "HARD" ? "HARD" : null;
}
