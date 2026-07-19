export const BASIC_ATTACK_DAMAGE = 1;
export const BASIC_ATTACK_RANGE = 2.4;
export const BASIC_ATTACK_ARC_DEGREES = 90;
export const BASIC_ATTACK_RECOVERY_MS = 550;
export const BASIC_ATTACK_VISUAL_MS = 240;

export const EASY_BASIC_ASSIST_RANGE = BASIC_ATTACK_RANGE + .65;
export const EASY_BASIC_ASSIST_CONE_DEGREES = 160;
export const EASY_BASIC_ASSIST_CLOSE_RADIUS = 1.35;
export const EASY_BASIC_ASSIST_MAX_STEP = .65;
export const EASY_BASIC_ASSIST_FINAL_DISTANCE = BASIC_ATTACK_RANGE - .1;

export const ARC_SLASH_DAMAGE = 2;
export const ARC_SLASH_RANGE = 3.5;
export const ARC_SLASH_ARC_DEGREES = 175;
export const ARC_SLASH_COOLDOWN_MS = 5_000;
export const ARC_SLASH_RECOVERY_MS = 700;
export const ARC_SLASH_VISUAL_MS = 420;
export const ARC_SLASH_HEAL_PER_KILL = 2;
// The travelling slash carries a deliberately strong impulse: 50% above the
// original 1.5-unit tuning target.
export const ARC_SLASH_KNOCKBACK_DISTANCE = 2.25;
export const EASY_ARC_SLASH_ASSIST_CONE_DEGREES = 180;
export const ARC_SLASH_TRAVEL_SPEED = 18;
export const ARC_SLASH_TRAVEL_DURATION_MS = (21 / ARC_SLASH_TRAVEL_SPEED) * 1000 + 2_000;
export const ARC_SLASH_TRAVEL_DISTANCE = ARC_SLASH_TRAVEL_SPEED * ARC_SLASH_TRAVEL_DURATION_MS / 1000;

export const PLAYER_GROUND_OFFSET = .97;
export const PLAYER_ENEMY_HIT_RADIUS = .72;
export const PLAYER_HIT_FLASH_MS = 260;
export const PLAYER_DEATH_RESPAWN_MS = 850;
export const PLAYER_PIT_RESPAWN_MS = 2_000;
export const EASY_PASSIVE_REGEN_PER_SECOND = .5;
export const EASY_KILL_REGEN_PER_SECOND = 1;
export const HARD_PASSIVE_REGEN_PER_SECOND = .25;
export const EASY_KILL_REGEN_DURATION_MS = 5_000;
