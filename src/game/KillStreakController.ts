import type { PlayerController } from "./PlayerController";
import type { UIManager } from "./UIManager";

const KILL_STREAK_TIMEOUT_MS = 15_000;
const KILLS_PER_VISUAL_TIER = 5;
const MAX_VISUAL_TIER = 10;

/** Owns the player's timed kill chain, HUD callouts, and visual power tier. */
export class KillStreakController {
  private readonly countedEnemyIds = new Set<string>();
  private kills = 0;
  private longestKills = 0;
  private lastKillAt = 0;
  private visualTier = 0;
  private callout = "";
  private disposed = false;

  constructor(
    private readonly player: PlayerController,
    private readonly ui: UIManager,
  ) {}

  get longestStreak() { return this.longestKills; }

  onEnemyKilled(enemyId: string, now = performance.now()) {
    if (this.disposed || this.countedEnemyIds.has(enemyId)) return false;
    if (this.kills > 0 && now - this.lastKillAt >= KILL_STREAK_TIMEOUT_MS) this.reset(now);
    this.countedEnemyIds.add(enemyId);
    this.kills += 1;
    this.longestKills = Math.max(this.longestKills, this.kills);
    this.lastKillAt = now;
    this.callout = calloutForKills(this.kills);
    this.visualTier = Math.min(MAX_VISUAL_TIER, Math.floor(this.kills / KILLS_PER_VISUAL_TIER));
    this.player.setKillStreakTier(this.visualTier, now);
    this.ui.setKillStreak(this.kills, KILL_STREAK_TIMEOUT_MS, KILL_STREAK_TIMEOUT_MS, this.visualTier, this.callout, true);
    return true;
  }

  update(now = performance.now()) {
    if (this.disposed || this.kills <= 0) return;
    const remaining = Math.max(0, KILL_STREAK_TIMEOUT_MS - (now - this.lastKillAt));
    if (remaining <= 0) {
      this.reset(now);
      return;
    }
    this.ui.setKillStreak(this.kills, remaining, KILL_STREAK_TIMEOUT_MS, this.visualTier, this.callout, false);
  }

  reset(now = performance.now()) {
    this.kills = 0;
    this.lastKillAt = 0;
    this.visualTier = 0;
    this.callout = "";
    this.countedEnemyIds.clear();
    this.player.setKillStreakTier(0, now);
    this.ui.clearKillStreak();
  }

  debugLine(now = performance.now()) {
    const remaining = this.kills > 0 ? Math.max(0, KILL_STREAK_TIMEOUT_MS - (now - this.lastKillAt)) : 0;
    return `Kill streak: ${this.kills} | tier ${this.visualTier}/${MAX_VISUAL_TIER} | expires ${(remaining / 1000).toFixed(1)}s`;
  }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0 || this.kills <= 0) return;
    this.lastKillAt += pausedMilliseconds;
  }

  dispose() {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
  }
}

function calloutForKills(kills: number) {
  if (kills >= 50) return "THE CROWN CLAIMS ALL";
  if (kills >= 40) return "REALITY BREAKS";
  if (kills >= 30) return "THE FOREST BOWS";
  if (kills >= 20) return "NO REALM CAN HOLD HIM";
  if (kills >= 15) return "THE PRINCE UNBOUND";
  if (kills >= 10) return "BLOOD IN BOTH WORLDS";
  if (kills >= 6) return "THE RIFT REMEMBERS";
  if (kills >= 4) return "THE HUNT TAKES HOLD";
  if (kills === 3) return "THREE CUTS. NO MERCY.";
  if (kills === 2) return "TWO REALMS, TWO FALLEN";
  return "THE BLADE STIRS";
}
