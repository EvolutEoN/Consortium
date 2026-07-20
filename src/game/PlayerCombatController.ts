import {
  Color3,
  Constants,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  Vector3,
} from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { AbilityController } from "./AbilityController";
import { AbilityRouteResolver } from "./AbilityRouteResolver";
import {
  ARC_SLASH_COOLDOWN_MS,
  ARC_SLASH_DAMAGE,
  ARC_SLASH_HEAL_PER_KILL,
  ARC_SLASH_KNOCKBACK_DISTANCE,
  ARC_SLASH_RANGE,
  ARC_SLASH_RECOVERY_MS,
  ARC_SLASH_ARC_DEGREES,
  ARC_SLASH_TRAVEL_DISTANCE,
  ARC_SLASH_TRAVEL_DURATION_MS,
  ARC_SLASH_TRAVEL_SPEED,
  BASIC_ATTACK_ARC_DEGREES,
  BASIC_ATTACK_DAMAGE,
  BASIC_ATTACK_RANGE,
  BASIC_ATTACK_RECOVERY_MS,
  BASIC_ATTACK_VISUAL_MS,
  EASY_ARC_SLASH_ASSIST_CONE_DEGREES,
  EASY_KILL_REGEN_DURATION_MS,
  EASY_KILL_REGEN_PER_SECOND,
  EASY_BASIC_ASSIST_CLOSE_RADIUS,
  EASY_BASIC_ASSIST_CONE_DEGREES,
  EASY_BASIC_ASSIST_FINAL_DISTANCE,
  EASY_BASIC_ASSIST_MAX_STEP,
  EASY_BASIC_ASSIST_RANGE,
  EASY_PASSIVE_REGEN_PER_SECOND,
  HARD_PASSIVE_REGEN_PER_SECOND,
} from "./CombatConfig";
import type { DifficultySettings } from "./DifficultyConfig";
import type { EnemyDamageSource } from "./EnemyController";
import type { RealmName } from "./ForestMap";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

export type PlayerDeathSource = "PIT" | EnemyDamageSource;

export type PlayerDeathEvent = {
  source: PlayerDeathSource;
  occurredAt: number;
};

export type EnemyArcHit = {
  enemyId: string;
  killed: boolean;
  guardianTreeId?: string;
};

export type CombatAssistCandidate = {
  enemyId: string;
  position: Vector3;
};

export interface CombatEnemyTargets {
  getCombatAssistCandidates(origin: Vector3, maximumRange: number): CombatAssistCandidate[];
  isEnemyBodyBlocking(position: Vector3, ignoredEnemyId?: string): boolean;
  damageEnemiesInArc(
    origin: Vector3,
    forward: Vector3,
    range: number,
    arcRadians: number,
    damage: number,
    now: number,
  ): {
    hits: EnemyArcHit[];
    hitCount: number;
    killCount: number;
  };
  damageEnemiesAlongSegment(
    previous: Vector3,
    current: Vector3,
    halfWidth: number,
    damage: number,
    knockbackDistance: number,
    ignoredEnemyIds: ReadonlySet<string>,
    now: number,
  ): {
    hits: EnemyArcHit[];
    hitCount: number;
    killCount: number;
  };
}

type SlashEffect = {
  mesh: Mesh;
  material: StandardMaterial;
  startsAt: number;
  endsAt: number;
  startScale: number;
  endScale: number;
};

type TravellingArcSlash = {
  mesh: Mesh;
  material: StandardMaterial;
  realm: RealmName;
  direction: Vector3;
  travelled: number;
  lastUpdatedAt: number;
  expiresAt: number;
  hitEnemyIds: Set<string>;
};

const ARC_SLASH_TRAVEL_HALF_WIDTH = ARC_SLASH_RANGE * .6;
const ARC_SLASH_START_OFFSET = .9;
const ARC_SLASH_SURFACE_HEIGHT = .28;
const TIME_SHIFT_HEALTH_RECOVERY_MS = 1_200;

export class PlayerCombatController {
  private enemyTargets: CombatEnemyTargets | null = null;
  private readonly assistRoutes: AbilityRouteResolver;
  private currentHealth: number;
  private ready = false;
  private dead = false;
  private levelComplete = false;
  private deathEvent: PlayerDeathEvent | null = null;
  private basicRecoveryEndsAt = 0;
  private arcSlashCooldownEndsAt = 0;
  private arcSlashCooldownDurationMs = ARC_SLASH_COOLDOWN_MS;
  private attackStateEndsAt = 0;
  private attackState: "IDLE" | "BASIC" | "ARC_SLASH" = "IDLE";
  private readonly slashEffects: SlashEffect[] = [];
  private readonly travellingArcSlashes: TravellingArcSlash[] = [];
  private totalBasicAttacks = 0;
  private totalArcSlashes = 0;
  private totalHits = 0;
  private playerDeaths = 0;
  private invulnerable = false;
  private killRegenEndsAt = 0;
  private lastRegenUpdatedAt = 0;
  private timeShiftRecoveryRemaining = 0;
  private timeShiftRecoveryRatePerMs = 0;
  private timeShiftRecoveryEndsAt = 0;
  private lastTimeShiftRecoveryAt = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly player: PlayerController,
    private readonly realms: RealmManager,
    private readonly abilities: AbilityController,
    private readonly ui: UIManager,
    readonly difficulty: DifficultySettings,
  ) {
    this.assistRoutes = new AbilityRouteResolver(
      realms,
      (position, ignoredEnemyId) => this.enemyTargets?.isEnemyBodyBlocking(position, ignoredEnemyId) ?? false,
    );
    this.currentHealth = difficulty.playerMaximumHealth;
    this.ui.setHealth(this.currentHealth);
    this.updateHud(performance.now());
  }

  get health() { return this.currentHealth; }
  get maximumHealth() { return this.difficulty.playerMaximumHealth; }
  get isDead() { return this.dead; }
  get combatState() { return this.dead ? "DEAD" : this.attackState; }
  get deathCount() { return this.playerDeaths; }
  get basicRecoveryRemainingMs() { return Math.max(0, this.basicRecoveryEndsAt - performance.now()); }
  get arcSlashCooldownRemainingMs() { return Math.max(0, this.arcSlashCooldownEndsAt - performance.now()); }
  get isInvulnerable() { return this.invulnerable; }

  setAbilityInvulnerable(active: boolean) {
    this.invulnerable = active;
  }

  recoverHealthTo(historicalHealth: number, now = performance.now()) {
    this.updateTimeShiftHealthRecovery(now);
    const recovery = Math.max(0, Math.min(this.maximumHealth, historicalHealth) - this.currentHealth);
    if (!this.ready || this.dead || this.levelComplete || recovery <= 0) return 0;
    this.timeShiftRecoveryRemaining = recovery;
    this.timeShiftRecoveryRatePerMs = recovery / TIME_SHIFT_HEALTH_RECOVERY_MS;
    this.timeShiftRecoveryEndsAt = now + TIME_SHIFT_HEALTH_RECOVERY_MS;
    this.lastTimeShiftRecoveryAt = now;
    return recovery;
  }

  connectEnemyTargets(targets: CombatEnemyTargets) {
    this.enemyTargets = targets;
  }

  setReady(ready: boolean) {
    this.ready = ready;
    if (!ready) this.cancelActiveAttacks();
    this.updateHud(performance.now());
  }

  update(now: number) {
    this.updateHealthRegeneration(now);
    this.updateTimeShiftHealthRecovery(now);
    if (this.attackState !== "IDLE" && now >= this.attackStateEndsAt) this.attackState = "IDLE";
    for (let index = this.slashEffects.length - 1; index >= 0; index -= 1) {
      const effect = this.slashEffects[index];
      if (now >= effect.endsAt) {
        effect.mesh.dispose(false, false);
        effect.material.dispose(false, false);
        this.slashEffects.splice(index, 1);
        continue;
      }
      const progress = Math.max(0, Math.min(1, (now - effect.startsAt) / (effect.endsAt - effect.startsAt)));
      const scale = effect.startScale + (effect.endScale - effect.startScale) * (1 - (1 - progress) ** 2);
      effect.mesh.scaling.setAll(scale);
      effect.material.alpha = (1 - progress) * .82;
    }
    this.updateTravellingArcSlashes(now);
    this.updateHud(now);
  }

  tryBasicAttackAtPointer(clientX: number, clientY: number, now = performance.now()) {
    if (!this.canAttack(now) || now < this.basicRecoveryEndsAt) return false;
    const worldPoint = this.pickWorldPoint(clientX, clientY);
    const assistedTarget = this.difficulty.id === "EASY" && worldPoint
      ? this.findAssistedTarget(
        worldPoint.subtract(this.player.position),
        EASY_BASIC_ASSIST_RANGE,
        EASY_BASIC_ASSIST_CONE_DEGREES,
      )
      : null;
    if (assistedTarget) {
      this.applyEasyBasicAssistStep(assistedTarget);
      this.player.faceTowards(assistedTarget.position);
    } else if (worldPoint) {
      this.player.faceTowards(worldPoint);
    }
    this.basicRecoveryEndsAt = now + BASIC_ATTACK_RECOVERY_MS;
    this.attackStateEndsAt = this.basicRecoveryEndsAt;
    this.attackState = "BASIC";
    this.totalBasicAttacks += 1;
    this.player.playAttackAnimation("basic", now);
    this.spawnSlashEffect(BASIC_ATTACK_RANGE, BASIC_ATTACK_ARC_DEGREES, BASIC_ATTACK_VISUAL_MS, false, now);
    this.damageArc(BASIC_ATTACK_RANGE, BASIC_ATTACK_ARC_DEGREES, BASIC_ATTACK_DAMAGE, now);
    return true;
  }

  tryArcSlash(now = performance.now()) {
    return this.tryArcSlashAtPointer(null, null, now);
  }

  tryArcSlashAtPointer(clientX: number | null, clientY: number | null, now = performance.now()) {
    if (!this.ready || this.levelComplete || this.dead || this.player.isFalling
      || !this.player.canAcceptInput || this.abilities.isTimeShifting || this.abilities.isBlinkTargeting
      || this.realms.isTransitioning || this.realms.isCollapsing) return false;
    const remaining = Math.max(0, this.arcSlashCooldownEndsAt - now);
    if (remaining > 0) {
      this.ui.flashAbility("Q");
      this.ui.showMessage(`ARC SLASH RECHARGING — ${(remaining / 1000).toFixed(1)}s`, 900, 2);
      return true;
    }
    const aimPoint = clientX === null || clientY === null ? null : this.pickWorldPoint(clientX, clientY);
    const currentForward = new Vector3(Math.sin(this.player.yaw), 0, Math.cos(this.player.yaw));
    const intendedDirection = aimPoint ? aimPoint.subtract(this.player.position) : currentForward;
    if (aimPoint) this.player.faceTowards(aimPoint);
    if (this.difficulty.id === "EASY") {
      const assistedTarget = this.findAssistedTarget(
        intendedDirection,
        ARC_SLASH_RANGE,
        EASY_ARC_SLASH_ASSIST_CONE_DEGREES,
      );
      if (assistedTarget) this.player.faceTowards(assistedTarget.position);
    }
    this.player.stop();
    this.arcSlashCooldownDurationMs = ARC_SLASH_COOLDOWN_MS * (this.realms.realm === "TORN" ? .5 : 1);
    this.arcSlashCooldownEndsAt = now + this.arcSlashCooldownDurationMs;
    this.basicRecoveryEndsAt = Math.max(this.basicRecoveryEndsAt, now + ARC_SLASH_RECOVERY_MS);
    this.attackStateEndsAt = now + ARC_SLASH_RECOVERY_MS;
    this.attackState = "ARC_SLASH";
    this.totalArcSlashes += 1;
    this.player.playAttackAnimation("arc", now);
    this.ui.flashAbility("Q");
    const travelDirection = new Vector3(Math.sin(this.player.yaw), 0, Math.cos(this.player.yaw)).normalize();
    this.spawnTravellingArcSlash(travelDirection, now);
    this.updateHud(now);
    return true;
  }

  applyDamage(amount: number, source: EnemyDamageSource, now = performance.now()) {
    if (!this.ready || this.dead || this.levelComplete || this.invulnerable || this.abilities.isTimeShifting || amount <= 0) return false;
    const appliedAmount = amount * (this.realms.realm === "TORN" ? 2 : 1);
    this.currentHealth = Math.max(0, this.currentHealth - appliedAmount);
    this.ui.setHealth(this.currentHealth);
    this.ui.playDamageEffect();
    this.player.playHitVisual(now);
    this.ui.showMessage(`PLAYER HIT — ${Math.ceil(appliedAmount)} DAMAGE`, 750, 1);
    if (this.currentHealth <= 0) this.beginDeath(source, now);
    return true;
  }

  applyPitDeath(now = performance.now()) {
    if (!this.ready || this.dead || this.levelComplete) return false;
    this.currentHealth = 0;
    this.ui.setHealth(0);
    this.ui.playDamageEffect();
    this.beginDeath("PIT", now);
    return true;
  }

  healToFull() {
    this.clearTimeShiftHealthRecovery();
    this.currentHealth = this.maximumHealth;
    this.ui.setHealth(this.currentHealth);
  }

  restoreHealth(amount: number) {
    if (!this.ready || this.dead || this.levelComplete || amount <= 0) return 0;
    const before = this.currentHealth;
    this.currentHealth = Math.min(this.maximumHealth, this.currentHealth + amount);
    if (this.currentHealth !== before) this.ui.setHealth(this.currentHealth);
    return this.currentHealth - before;
  }

  onEnemyKilled(now = performance.now()) {
    if (this.difficulty.id !== "EASY" || !this.ready || this.dead || this.levelComplete) return;
    this.updateHealthRegeneration(now);
    this.killRegenEndsAt = now + EASY_KILL_REGEN_DURATION_MS;
  }

  finishEasyRespawn(now = performance.now()) {
    this.dead = false;
    this.invulnerable = false;
    this.deathEvent = null;
    this.attackState = "IDLE";
    this.attackStateEndsAt = 0;
    this.killRegenEndsAt = 0;
    this.lastRegenUpdatedAt = now;
    this.healToFull();
    this.updateHud(now);
  }

  takeDeathEvent() {
    const event = this.deathEvent;
    this.deathEvent = null;
    return event;
  }

  onLevelComplete(now = performance.now()) {
    this.levelComplete = true;
    this.invulnerable = false;
    this.ready = false;
    this.clearTimeShiftHealthRecovery();
    this.cancelActiveAttacks();
    this.clearTravellingArcSlashes();
    this.updateHud(now);
  }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0) return;
    if (this.basicRecoveryEndsAt > 0) this.basicRecoveryEndsAt += pausedMilliseconds;
    if (this.arcSlashCooldownEndsAt > 0) this.arcSlashCooldownEndsAt += pausedMilliseconds;
    if (this.attackStateEndsAt > 0) this.attackStateEndsAt += pausedMilliseconds;
    if (this.killRegenEndsAt > 0) this.killRegenEndsAt += pausedMilliseconds;
    if (this.lastRegenUpdatedAt > 0) this.lastRegenUpdatedAt += pausedMilliseconds;
    if (this.timeShiftRecoveryEndsAt > 0) this.timeShiftRecoveryEndsAt += pausedMilliseconds;
    if (this.lastTimeShiftRecoveryAt > 0) this.lastTimeShiftRecoveryAt += pausedMilliseconds;
    for (const effect of this.slashEffects) {
      effect.startsAt += pausedMilliseconds;
      effect.endsAt += pausedMilliseconds;
    }
    for (const slash of this.travellingArcSlashes) {
      slash.lastUpdatedAt += pausedMilliseconds;
      slash.expiresAt += pausedMilliseconds;
    }
  }

  debugLine(now = performance.now()) {
    const basic = Math.max(0, this.basicRecoveryEndsAt - now) / 1000;
    const arc = Math.max(0, this.arcSlashCooldownEndsAt - now) / 1000;
    const regen = this.difficulty.id === "EASY"
      ? now < this.killRegenEndsAt ? `${EASY_KILL_REGEN_PER_SECOND.toFixed(2)}/s ${((this.killRegenEndsAt - now) / 1000).toFixed(1)}s` : `${EASY_PASSIVE_REGEN_PER_SECOND.toFixed(2)}/s`
      : `${HARD_PASSIVE_REGEN_PER_SECOND.toFixed(2)}/s`;
    return `Combat: ${this.combatState} | health ${this.currentHealth}/${this.maximumHealth} | regen ${regen} | invulnerable ${this.invulnerable} | basic ${basic.toFixed(1)}s (${this.totalBasicAttacks}) | Q ${arc.toFixed(1)}s (${this.totalArcSlashes}) | hits ${this.totalHits} | deaths ${this.playerDeaths}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelActiveAttacks();
    this.clearTimeShiftHealthRecovery();
    this.clearTravellingArcSlashes();
    for (const effect of this.slashEffects) {
      effect.mesh.dispose(false, false);
      effect.material.dispose(false, false);
    }
    this.slashEffects.length = 0;
  }

  private updateHealthRegeneration(now: number) {
    if (this.lastRegenUpdatedAt <= 0) {
      this.lastRegenUpdatedAt = now;
      return;
    }
    const previous = this.lastRegenUpdatedAt;
    this.lastRegenUpdatedAt = now;
    if (!this.ready || this.dead || this.levelComplete || now <= previous) return;

    if (this.difficulty.id === "HARD") {
      this.restoreHealth((now - previous) / 1000 * HARD_PASSIVE_REGEN_PER_SECOND);
      return;
    }

    const boostedMilliseconds = Math.max(0, Math.min(now, this.killRegenEndsAt) - previous);
    const passiveMilliseconds = Math.max(0, now - previous - boostedMilliseconds);
    const restored = boostedMilliseconds / 1000 * EASY_KILL_REGEN_PER_SECOND
      + passiveMilliseconds / 1000 * EASY_PASSIVE_REGEN_PER_SECOND;
    this.restoreHealth(restored);
  }

  private updateTimeShiftHealthRecovery(now: number) {
    if (this.timeShiftRecoveryRemaining <= 0) return;
    if (!this.ready || this.dead || this.levelComplete) {
      this.clearTimeShiftHealthRecovery();
      return;
    }
    const recoveryAt = Math.min(now, this.timeShiftRecoveryEndsAt);
    const elapsed = Math.max(0, recoveryAt - this.lastTimeShiftRecoveryAt);
    this.lastTimeShiftRecoveryAt = recoveryAt;
    const recovery = Math.min(
      this.timeShiftRecoveryRemaining,
      elapsed * this.timeShiftRecoveryRatePerMs,
    );
    if (recovery > 0) {
      this.restoreHealth(recovery);
      this.timeShiftRecoveryRemaining = Math.max(0, this.timeShiftRecoveryRemaining - recovery);
    }
    if (now >= this.timeShiftRecoveryEndsAt || this.timeShiftRecoveryRemaining <= .001) {
      if (this.timeShiftRecoveryRemaining > 0) this.restoreHealth(this.timeShiftRecoveryRemaining);
      this.clearTimeShiftHealthRecovery();
    }
  }

  private clearTimeShiftHealthRecovery() {
    this.timeShiftRecoveryRemaining = 0;
    this.timeShiftRecoveryRatePerMs = 0;
    this.timeShiftRecoveryEndsAt = 0;
    this.lastTimeShiftRecoveryAt = 0;
  }

  private canAttack(now: number) {
    return this.ready
      && !this.levelComplete
      && !this.dead
      && !this.player.isFalling
      && this.player.canAcceptInput
      && !this.abilities.isBlinkTargeting
      && !this.abilities.isTimeShifting
      && !this.realms.isTransitioning
      && !this.realms.isCollapsing
      && now >= this.attackStateEndsAt;
  }

  private beginDeath(source: PlayerDeathSource, now: number) {
    if (this.dead) return;
    this.dead = true;
    this.clearTimeShiftHealthRecovery();
    this.playerDeaths += 1;
    this.cancelActiveAttacks();
    this.clearTravellingArcSlashes();
    this.player.beginCombatDeath(source === "PIT");
    this.deathEvent = { source, occurredAt: now };
  }

  private cancelActiveAttacks() {
    this.attackState = "IDLE";
    this.attackStateEndsAt = 0;
  }

  private damageArc(range: number, arcDegrees: number, damage: number, now: number) {
    if (!this.enemyTargets) return;
    const forward = new Vector3(Math.sin(this.player.yaw), 0, Math.cos(this.player.yaw)).normalize();
    const result = this.enemyTargets.damageEnemiesInArc(
      this.player.position,
      forward,
      range,
      arcDegrees * Math.PI / 180,
      damage,
      now,
    );
    this.totalHits += result.hitCount;
  }

  private findAssistedTarget(
    intendedDirection: Vector3,
    maximumRange: number,
    coneDegrees: number,
  ): CombatAssistCandidate | null {
    if (!this.enemyTargets) return null;
    const planarIntent = new Vector3(intendedDirection.x, 0, intendedDirection.z);
    if (planarIntent.lengthSquared() < .000001) return null;
    planarIntent.normalize();
    const cosineThreshold = Math.cos(coneDegrees * Math.PI / 360);
    let selected: { candidate: CombatAssistCandidate; alignment: number; distance: number } | null = null;

    for (const candidate of this.enemyTargets.getCombatAssistCandidates(this.player.position, maximumRange)) {
      const toward = new Vector3(
        candidate.position.x - this.player.position.x,
        0,
        candidate.position.z - this.player.position.z,
      );
      const distance = toward.length();
      if (distance < .0001) continue;
      const alignment = Vector3.Dot(planarIntent, toward.scale(1 / distance));
      if (distance > EASY_BASIC_ASSIST_CLOSE_RADIUS && alignment < cosineThreshold) continue;
      const route = this.assistRoutes.resolve(
        this.player.position,
        candidate.position,
        maximumRange,
        candidate.enemyId,
        0,
      );
      if (!route.reachedDestination) continue;
      if (!selected
        || alignment > selected.alignment + .0001
        || Math.abs(alignment - selected.alignment) <= .0001 && distance < selected.distance - .0001
        || Math.abs(alignment - selected.alignment) <= .0001
          && Math.abs(distance - selected.distance) <= .0001
          && candidate.enemyId.localeCompare(selected.candidate.enemyId) < 0) {
        selected = { candidate, alignment, distance };
      }
    }
    return selected?.candidate ?? null;
  }

  private applyEasyBasicAssistStep(target: CombatAssistCandidate) {
    const origin = this.player.position.clone();
    const toward = new Vector3(target.position.x - origin.x, 0, target.position.z - origin.z);
    const distance = toward.length();
    if (distance <= BASIC_ATTACK_RANGE || distance < .0001) return;
    const stepDistance = Math.min(
      EASY_BASIC_ASSIST_MAX_STEP,
      Math.max(0, distance - EASY_BASIC_ASSIST_FINAL_DISTANCE),
    );
    if (stepDistance <= .0001) return;
    const requested = origin.add(toward.scale(stepDistance / distance));
    const route = this.assistRoutes.resolve(origin, requested, stepDistance, target.enemyId, 0);
    if (!route.point || !route.reachedDestination) return;
    this.player.moveForAbility(route.point);
  }

  private pickWorldPoint(clientX: number, clientY: number) {
    const rect = this.scene.getEngine().getRenderingCanvasClientRect();
    if (!rect || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    const engine = this.scene.getEngine();
    const x = (clientX - rect.left) * engine.getRenderWidth() / Math.max(1, rect.width);
    const y = (clientY - rect.top) * engine.getRenderHeight() / Math.max(1, rect.height);
    const hit = this.scene.pick(x, y, (mesh) => {
      const metadata = mesh.metadata as { realm?: string; movementSurface?: string } | undefined;
      return mesh.isEnabled()
        && mesh.isVisible
        && metadata?.realm === this.realms.realm
        && (metadata.movementSurface === "ground"
          || metadata.movementSurface === "path"
          || metadata.movementSurface === "pit"
          || metadata.movementSurface === "plate");
    }, false, this.scene.activeCamera ?? undefined);
    return hit?.hit && hit.pickedPoint ? hit.pickedPoint.clone() : null;
  }

  private spawnSlashEffect(range: number, arcDegrees: number, durationMs: number, empowered: boolean, now: number) {
    const arcRadians = arcDegrees * Math.PI / 180;
    const radius = range * (empowered ? .86 : .8);
    const segments = empowered ? 36 : 24;
    const path = Array.from({ length: segments + 1 }, (_, index) => {
      const angle = -arcRadians / 2 + arcRadians * index / segments;
      return new Vector3(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
    });
    const mesh = MeshBuilder.CreateTube(empowered ? "arc-slash-effect" : "basic-slash-effect", {
      path,
      radius: empowered ? .11 : .06,
      tessellation: empowered ? 10 : 8,
      cap: Mesh.CAP_ALL,
    }, this.scene);
    mesh.position.set(this.player.position.x, this.player.position.y - .78, this.player.position.z);
    mesh.rotation.y = this.player.yaw;
    mesh.renderingGroupId = 2;
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.metadata = { combatVfx: true, cameraOccluder: false };

    const material = new StandardMaterial(`${mesh.name}-material`, this.scene);
    material.diffuseColor = empowered ? new Color3(.08, .48, 1) : new Color3(.72, .9, 1);
    material.emissiveColor = empowered ? new Color3(.1, .88, 1) : new Color3(.45, .82, 1);
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alphaMode = Constants.ALPHA_ADD;
    material.alpha = empowered ? .94 : .82;
    mesh.material = material;
    const startScale = empowered ? .28 : .82;
    mesh.scaling.setAll(startScale);
    this.slashEffects.push({
      mesh,
      material,
      startsAt: now,
      endsAt: now + durationMs,
      startScale,
      endScale: empowered ? 1.15 : 1,
    });
  }

  private spawnTravellingArcSlash(direction: Vector3, now: number) {
    const segments = 28;
    const path = Array.from({ length: segments + 1 }, (_, index) => {
      const amount = index / segments;
      const x = (amount * 2 - 1) * ARC_SLASH_TRAVEL_HALF_WIDTH;
      const normalized = x / ARC_SLASH_TRAVEL_HALF_WIDTH;
      return new Vector3(x, 0, .42 * (1 - normalized * normalized));
    });
    const mesh = MeshBuilder.CreateTube("travelling-arc-slash", {
      path,
      radius: .11,
      tessellation: 10,
      cap: Mesh.CAP_ALL,
    }, this.scene);
    const bounds = this.realms.getGroundBounds(this.realms.realm);
    const boundaryDistance = planarDistanceToBounds(this.player.position, direction, bounds);
    const startDistance = Math.max(0, Math.min(ARC_SLASH_START_OFFSET, boundaryDistance - .01));
    const start = this.player.position.add(direction.scale(startDistance));
    const surface = this.realms.getSurfaceBelow(start);
    mesh.position.set(
      start.x,
      (surface?.point.y ?? this.player.position.y - .97) + ARC_SLASH_SURFACE_HEIGHT,
      start.z,
    );
    mesh.rotation.y = Math.atan2(direction.x, direction.z);
    mesh.renderingGroupId = 2;
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.metadata = { combatVfx: true, travellingArcSlash: true, cameraOccluder: false };

    const material = new StandardMaterial("travelling-arc-slash-material", this.scene);
    material.diffuseColor = new Color3(.015, .08, .42);
    material.emissiveColor = new Color3(.025, .18, .9);
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alphaMode = Constants.ALPHA_ADD;
    material.alpha = .94;
    mesh.material = material;
    this.travellingArcSlashes.push({
      mesh,
      material,
      realm: this.realms.realm,
      direction: direction.clone(),
      travelled: 0,
      lastUpdatedAt: now,
      expiresAt: now + ARC_SLASH_TRAVEL_DURATION_MS,
      hitEnemyIds: new Set(),
    });
  }

  private updateTravellingArcSlashes(now: number) {
    for (let index = this.travellingArcSlashes.length - 1; index >= 0; index -= 1) {
      const slash = this.travellingArcSlashes[index];
      if (this.dead || this.levelComplete || slash.realm !== this.realms.realm) {
        this.disposeTravellingArcSlash(index);
        continue;
      }
      const effectiveNow = Math.min(now, slash.expiresAt);
      const deltaSeconds = Math.max(0, effectiveNow - slash.lastUpdatedAt) / 1000;
      slash.lastUpdatedAt = effectiveNow;
      const remaining = Math.max(0, ARC_SLASH_TRAVEL_DISTANCE - slash.travelled);
      const step = Math.min(remaining, ARC_SLASH_TRAVEL_SPEED * deltaSeconds);
      if (step <= .0001) {
        if (remaining <= .0001 || now >= slash.expiresAt) this.disposeTravellingArcSlash(index);
        continue;
      }
      const previous = slash.mesh.position.clone();
      const bounds = this.realms.getGroundBounds(slash.realm);
      const proposed = previous.add(slash.direction.scale(step));
      const clipped = clipPlanarSegmentToBounds(previous, proposed, bounds);
      const current = clipped.point;
      const surface = this.realms.getSurfaceBelowInRealm(current, slash.realm);
      if (surface) current.y = surface.point.y + ARC_SLASH_SURFACE_HEIGHT;
      slash.mesh.position.copyFrom(current);
      const result = this.enemyTargets?.damageEnemiesAlongSegment(
        previous,
        current,
        ARC_SLASH_TRAVEL_HALF_WIDTH,
        ARC_SLASH_DAMAGE,
        ARC_SLASH_KNOCKBACK_DISTANCE,
        slash.hitEnemyIds,
        now,
      );
      if (result) {
        for (const hit of result.hits) slash.hitEnemyIds.add(hit.enemyId);
        this.totalHits += result.hitCount;
        if (result.killCount > 0) this.restoreHealth(result.killCount * ARC_SLASH_HEAL_PER_KILL);
      }
      slash.travelled += step * clipped.fraction;
      slash.material.alpha = .72 + Math.sin(now * .02) * .12;
      if (clipped.reachedBoundary || now >= slash.expiresAt || slash.travelled >= ARC_SLASH_TRAVEL_DISTANCE - .0001) {
        this.disposeTravellingArcSlash(index);
      }
    }
  }

  private clearTravellingArcSlashes() {
    for (let index = this.travellingArcSlashes.length - 1; index >= 0; index -= 1) {
      this.disposeTravellingArcSlash(index);
    }
  }

  private disposeTravellingArcSlash(index: number) {
    const slash = this.travellingArcSlashes[index];
    if (!slash) return;
    slash.mesh.dispose(false, false);
    slash.material.dispose(false, false);
    this.travellingArcSlashes.splice(index, 1);
  }

  private updateHud(now: number) {
    const remaining = Math.max(0, this.arcSlashCooldownEndsAt - now) / 1000;
    const active = this.attackState === "ARC_SLASH" && now < this.attackStateEndsAt;
    this.ui.setAbilityHud(
      "Q",
      !this.ready || this.levelComplete || this.dead ? "disabled" : active ? "active" : remaining > 0 ? "cooldown" : "ready",
      remaining,
      this.arcSlashCooldownDurationMs / 1000,
      null,
      { statusText: active ? "SLASHING" : undefined },
    );
  }
}

function planarDistanceToBounds(
  origin: Vector3,
  direction: Vector3,
  bounds: { min: Vector3; max: Vector3 },
) {
  let distance = Number.POSITIVE_INFINITY;
  if (direction.x > .000001) distance = Math.min(distance, (bounds.max.x - origin.x) / direction.x);
  else if (direction.x < -.000001) distance = Math.min(distance, (bounds.min.x - origin.x) / direction.x);
  if (direction.z > .000001) distance = Math.min(distance, (bounds.max.z - origin.z) / direction.z);
  else if (direction.z < -.000001) distance = Math.min(distance, (bounds.min.z - origin.z) / direction.z);
  return Math.max(0, distance);
}

function clipPlanarSegmentToBounds(
  start: Vector3,
  end: Vector3,
  bounds: { min: Vector3; max: Vector3 },
) {
  const delta = end.subtract(start);
  let fraction = 1;
  if (delta.x > .000001 && end.x > bounds.max.x) {
    fraction = Math.min(fraction, (bounds.max.x - start.x) / delta.x);
  } else if (delta.x < -.000001 && end.x < bounds.min.x) {
    fraction = Math.min(fraction, (bounds.min.x - start.x) / delta.x);
  }
  if (delta.z > .000001 && end.z > bounds.max.z) {
    fraction = Math.min(fraction, (bounds.max.z - start.z) / delta.z);
  } else if (delta.z < -.000001 && end.z < bounds.min.z) {
    fraction = Math.min(fraction, (bounds.min.z - start.z) / delta.z);
  }
  fraction = Math.max(0, Math.min(1, fraction));
  return {
    point: start.add(delta.scale(fraction)),
    fraction,
    reachedBoundary: fraction < 1,
  };
}
