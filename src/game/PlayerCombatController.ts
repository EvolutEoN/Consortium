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
import {
  ARC_SLASH_ARC_DEGREES,
  ARC_SLASH_COOLDOWN_MS,
  ARC_SLASH_DAMAGE,
  ARC_SLASH_RANGE,
  ARC_SLASH_RECOVERY_MS,
  ARC_SLASH_VISUAL_MS,
  BASIC_ATTACK_ARC_DEGREES,
  BASIC_ATTACK_DAMAGE,
  BASIC_ATTACK_RANGE,
  BASIC_ATTACK_RECOVERY_MS,
  BASIC_ATTACK_VISUAL_MS,
} from "./CombatConfig";
import type { DifficultySettings } from "./DifficultyConfig";
import type { EnemyDamageSource } from "./EnemyController";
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

export interface CombatEnemyTargets {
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
}

type SlashEffect = {
  mesh: Mesh;
  material: StandardMaterial;
  startsAt: number;
  endsAt: number;
  startScale: number;
  endScale: number;
};

export class PlayerCombatController {
  private enemyTargets: CombatEnemyTargets | null = null;
  private currentHealth: number;
  private ready = false;
  private dead = false;
  private levelComplete = false;
  private deathEvent: PlayerDeathEvent | null = null;
  private basicRecoveryEndsAt = 0;
  private arcSlashCooldownEndsAt = 0;
  private attackStateEndsAt = 0;
  private attackState: "IDLE" | "BASIC" | "ARC_SLASH" = "IDLE";
  private readonly slashEffects: SlashEffect[] = [];
  private totalBasicAttacks = 0;
  private totalArcSlashes = 0;
  private totalHits = 0;
  private playerDeaths = 0;
  private invulnerable = false;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly player: PlayerController,
    private readonly realms: RealmManager,
    private readonly abilities: AbilityController,
    private readonly ui: UIManager,
    readonly difficulty: DifficultySettings,
  ) {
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

  connectEnemyTargets(targets: CombatEnemyTargets) {
    this.enemyTargets = targets;
  }

  setReady(ready: boolean) {
    this.ready = ready;
    if (!ready) this.cancelActiveAttacks();
    this.updateHud(performance.now());
  }

  update(now: number) {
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
    this.updateHud(now);
  }

  tryBasicAttackAtPointer(clientX: number, clientY: number, now = performance.now()) {
    if (!this.canAttack(now) || now < this.basicRecoveryEndsAt) return false;
    const worldPoint = this.pickWorldPoint(clientX, clientY);
    if (worldPoint) this.player.faceTowards(worldPoint);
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
    if (!this.ready || this.levelComplete || this.dead || this.player.isFalling
      || !this.player.canAcceptInput || this.abilities.isTimeShifting || this.abilities.isBlinkTargeting
      || this.realms.isTransitioning || this.realms.isCollapsing) return false;
    const remaining = Math.max(0, this.arcSlashCooldownEndsAt - now);
    if (remaining > 0) {
      this.ui.flashAbility("Q");
      this.ui.showMessage(`ARC SLASH RECHARGING — ${(remaining / 1000).toFixed(1)}s`, 900, 2);
      return true;
    }
    this.player.stop();
    this.arcSlashCooldownEndsAt = now + ARC_SLASH_COOLDOWN_MS;
    this.basicRecoveryEndsAt = Math.max(this.basicRecoveryEndsAt, now + ARC_SLASH_RECOVERY_MS);
    this.attackStateEndsAt = now + ARC_SLASH_RECOVERY_MS;
    this.attackState = "ARC_SLASH";
    this.totalArcSlashes += 1;
    this.player.playAttackAnimation("arc", now);
    this.spawnSlashEffect(ARC_SLASH_RANGE, ARC_SLASH_ARC_DEGREES, ARC_SLASH_VISUAL_MS, true, now);
    this.damageArc(ARC_SLASH_RANGE, ARC_SLASH_ARC_DEGREES, ARC_SLASH_DAMAGE, now);
    this.updateHud(now);
    return true;
  }

  applyDamage(amount: number, source: EnemyDamageSource, now = performance.now()) {
    if (!this.ready || this.dead || this.levelComplete || this.invulnerable || amount <= 0) return false;
    this.currentHealth = Math.max(0, this.currentHealth - amount);
    this.ui.setHealth(this.currentHealth);
    this.player.playHitVisual(now);
    this.ui.showMessage(`PLAYER HIT — ${Math.ceil(amount)} DAMAGE`, 750, 1);
    if (this.currentHealth <= 0) this.beginDeath(source, now);
    return true;
  }

  applyPitDeath(now = performance.now()) {
    if (!this.ready || this.dead || this.levelComplete) return false;
    this.currentHealth = 0;
    this.ui.setHealth(0);
    this.beginDeath("PIT", now);
    return true;
  }

  healToFull() {
    this.currentHealth = this.maximumHealth;
    this.ui.setHealth(this.currentHealth);
  }

  finishEasyRespawn(now = performance.now()) {
    this.dead = false;
    this.invulnerable = false;
    this.deathEvent = null;
    this.attackState = "IDLE";
    this.attackStateEndsAt = 0;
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
    this.cancelActiveAttacks();
    this.updateHud(now);
  }

  debugLine(now = performance.now()) {
    const basic = Math.max(0, this.basicRecoveryEndsAt - now) / 1000;
    const arc = Math.max(0, this.arcSlashCooldownEndsAt - now) / 1000;
    return `Combat: ${this.combatState} | health ${this.currentHealth}/${this.maximumHealth} | invulnerable ${this.invulnerable} | basic ${basic.toFixed(1)}s (${this.totalBasicAttacks}) | Q ${arc.toFixed(1)}s (${this.totalArcSlashes}) | hits ${this.totalHits} | deaths ${this.playerDeaths}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelActiveAttacks();
    for (const effect of this.slashEffects) {
      effect.mesh.dispose(false, false);
      effect.material.dispose(false, false);
    }
    this.slashEffects.length = 0;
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
    this.playerDeaths += 1;
    this.cancelActiveAttacks();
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
    material.diffuseColor = empowered ? new Color3(.55, .22, 1) : new Color3(.72, .9, 1);
    material.emissiveColor = empowered ? new Color3(.72, .38, 1) : new Color3(.45, .82, 1);
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alphaMode = Constants.ALPHA_ADD;
    material.alpha = .82;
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

  private updateHud(now: number) {
    const remaining = Math.max(0, this.arcSlashCooldownEndsAt - now) / 1000;
    const active = this.attackState === "ARC_SLASH" && now < this.attackStateEndsAt;
    this.ui.setAbilityHud(
      "Q",
      !this.ready || this.levelComplete || this.dead ? "disabled" : active ? "active" : remaining > 0 ? "cooldown" : "ready",
      remaining,
      ARC_SLASH_COOLDOWN_MS / 1000,
      null,
      { statusText: active ? "SLASHING" : undefined },
    );
  }
}
