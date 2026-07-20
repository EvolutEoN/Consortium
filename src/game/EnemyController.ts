import {
  Color3,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  TransformNode,
  Vector3,
} from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import { ChibiCharacterVisual } from "./ChibiCharacterVisual";
import type { DifficultySettings } from "./DifficultyConfig";
import {
  ENEMY_BASE_CONFIG,
  ENEMY_COLLISION_RADIUS,
  ENEMY_DEATH_VISUAL_MS,
  ENEMY_RETURN_TOLERANCE,
  enemyMaximumHealth,
  enemyOutgoingDamage,
} from "./EnemyConfig";
import type { EnemyType } from "./EnemyConfig";
import type { RealmName } from "./ForestMap";
import { PLAYER_MAX_STEP_HEIGHT } from "./MovementConfig";
import type { RealmManager } from "./RealmManager";

export type EnemyEncounterKind = "AMBIENT" | "GUARDIAN";

export type EnemyDamageSource = {
  kind: "ENEMY_MELEE" | "ENEMY_PROJECTILE";
  enemyId: string;
  enemyType: EnemyType;
  encounterId: string;
  realm: RealmName;
  guardianTreeId?: string;
};

export type PlayerDamageTarget = {
  readonly isDead: boolean;
  applyDamage(amount: number, source: EnemyDamageSource, now: number): void;
};

export type EnemyHitResult = {
  enemyId: string;
  enemyType: EnemyType;
  encounterId: string;
  encounterKind: EnemyEncounterKind;
  realm: RealmName;
  guardianTreeId?: string;
  damage: number;
  remainingHealth: number;
  killed: boolean;
};

export type EnemyProjectileLaunch = {
  origin: Vector3;
  target: Vector3;
  damage: number;
  source: EnemyDamageSource;
};

export type EnemyUpdateResult = {
  projectile: EnemyProjectileLaunch | null;
};

export type EnemyControllerOptions = {
  id: string;
  type: EnemyType;
  realm: RealmName;
  encounterId: string;
  encounterKind: EnemyEncounterKind;
  guardianTreeId?: string;
  origin: Vector3;
  difficulty: DifficultySettings;
  isMovementPositionBlocked?: (position: Vector3, enemyId: string) => boolean;
};

type OwnedMaterial = {
  material: StandardMaterial;
  diffuse: Color3;
  emissive: Color3;
  alpha: number;
};

const HEALTHY_COLOUR = Color3.FromHexString("#68E89A");
const EMPTY_PIP_COLOUR = Color3.FromHexString("#4A2730");
const HEALTH_BACK_COLOUR = Color3.FromHexString("#17151D");
const MELEE_BODY_COLOUR = Color3.FromHexString("#B84555");
const MELEE_ACCENT_COLOUR = Color3.FromHexString("#6A1F2C");
const MELEE_WEAPON_COLOUR = Color3.FromHexString("#35181F");
const RANGED_BODY_COLOUR = Color3.FromHexString("#6550B8");
const RANGED_ACCENT_COLOUR = Color3.FromHexString("#D9853F");
const RANGED_WEAPON_COLOUR = Color3.FromHexString("#4A2A64");
const DEATH_TINT = Color3.FromHexString("#1A1420");
const SLOW_COLOUR = Color3.FromHexString("#48D9FF");
const SLOW_BACK_COLOUR = Color3.FromHexString("#102C3A");
const ATTACK_SIGHT_RETRY_MS = 200;

export class EnemyController {
  readonly id: string;
  readonly type: EnemyType;
  readonly realm: RealmName;
  readonly encounterId: string;
  readonly encounterKind: EnemyEncounterKind;
  readonly guardianTreeId?: string;
  readonly origin: Vector3;

  private readonly root: TransformNode;
  private readonly visual: ChibiCharacterVisual;
  private readonly collisionBody: Mesh;
  private readonly collisionMaterial: StandardMaterial;
  private readonly healthBack: Mesh;
  private readonly healthPips: Mesh[] = [];
  private readonly filledPipMaterial: StandardMaterial;
  private readonly emptyPipMaterial: StandardMaterial;
  private readonly healthBarRoot: TransformNode;
  private readonly slowIndicatorRoot: TransformNode;
  private readonly slowIcon: Mesh;
  private readonly slowMeterFill: Mesh;
  private readonly executionRing: Mesh;
  private readonly executionRingMaterial: StandardMaterial;
  private readonly materials: OwnedMaterial[] = [];
  private readonly maximumHealth: number;
  private readonly moveSpeed: number;
  private readonly aggressionRadius: number;
  private readonly disengagementRadius: number;
  private readonly attackCooldownMs: number;
  private readonly attackRange: number;
  private readonly outgoingDamage: number;
  private readonly isMovementPositionBlocked: (position: Vector3, enemyId: string) => boolean;
  private readonly gameplayPosition: Vector3;
  private health: number;
  private alive = true;
  private dying = false;
  private deathStartedAt = 0;
  private deathEndsAt = 0;
  private nextAttackAt = 0;
  private disposed = false;
  private movingThisFrame = false;
  private slowMultiplier = 1;
  private slowStartedAt = 0;
  private slowDurationMs = 0;
  private slowEndsAt = 0;
  private reservationToken: string | null = null;
  // Visuals are created enabled, so this cache must start enabled as well.
  // The first fog update can then reliably transition unexplored enemies off.
  private fogVisible = true;
  private executionTargetable = false;

  constructor(
    private readonly scene: Scene,
    private readonly realms: RealmManager,
    options: EnemyControllerOptions,
  ) {
    this.id = options.id;
    this.type = options.type;
    this.realm = options.realm;
    this.encounterId = options.encounterId;
    this.encounterKind = options.encounterKind;
    this.guardianTreeId = options.guardianTreeId;
    this.origin = options.origin.clone();
    this.gameplayPosition = options.origin.clone();

    const base = ENEMY_BASE_CONFIG[this.type];
    this.maximumHealth = enemyMaximumHealth(this.type, options.difficulty);
    this.health = this.maximumHealth;
    this.moveSpeed = base.moveSpeed * options.difficulty.enemyMovementSpeedMultiplier;
    this.aggressionRadius = base.aggressionRadius * options.difficulty.enemyAggressionRadiusMultiplier;
    this.disengagementRadius = base.disengagementRadius * options.difficulty.enemyAggressionRadiusMultiplier;
    this.attackCooldownMs = base.attackCooldownMs * options.difficulty.enemyAttackCooldownMultiplier;
    this.attackRange = this.type === "MELEE" ? ENEMY_BASE_CONFIG.MELEE.attackRange : 0;
    this.outgoingDamage = enemyOutgoingDamage(this.type, options.difficulty);
    this.isMovementPositionBlocked = options.isMovementPositionBlocked ?? (() => false);

    this.root = new TransformNode(`enemy-${this.id}`, scene);
    this.root.parent = realms.getRealmRoot(this.realm);
    this.root.metadata = {
      enemy: true,
      enemyId: this.id,
      enemyType: this.type,
      encounterId: this.encounterId,
      encounterKind: this.encounterKind,
      guardianTreeId: this.guardianTreeId,
      realm: this.realm,
      cameraOccluder: false,
    };

    this.collisionBody = MeshBuilder.CreateCapsule(`enemy-${this.id}-collision`, {
      height: 1.8,
      radius: ENEMY_COLLISION_RADIUS,
      tessellation: 7,
      subdivisions: 1,
    }, scene);
    this.collisionBody.parent = this.root;
    this.collisionBody.position.copyFrom(this.gameplayPosition);
    this.collisionBody.isPickable = false;
    // Player obstruction is resolved as tuned soft resistance. The capsule
    // remains the stable visual/picking root but is not a Babylon hard wall.
    this.collisionBody.checkCollisions = false;
    this.collisionBody.ellipsoid.set(ENEMY_COLLISION_RADIUS - .01, .9, ENEMY_COLLISION_RADIUS - .01);
    this.collisionBody.ellipsoidOffset.set(0, 0, 0);
    this.collisionMaterial = new StandardMaterial(`enemy-${this.id}-collision-material`, scene);
    this.collisionMaterial.alpha = 0;
    this.collisionMaterial.disableLighting = true;
    this.collisionMaterial.disableDepthWrite = true;
    this.collisionBody.material = this.collisionMaterial;
    this.applyMeshMetadata(this.collisionBody, "collision");

    this.visual = new ChibiCharacterVisual(scene, {
      parent: this.collisionBody,
      namePrefix: `enemy-${this.id}`,
      bodyColor: this.type === "MELEE" ? MELEE_BODY_COLOUR : RANGED_BODY_COLOUR,
      accentColor: this.type === "MELEE" ? MELEE_ACCENT_COLOUR : RANGED_ACCENT_COLOUR,
      weaponColor: this.type === "MELEE" ? MELEE_WEAPON_COLOUR : RANGED_WEAPON_COLOUR,
      weaponType: this.type === "MELEE" ? "sword" : "staff",
      scale: this.type === "MELEE" ? 1.04 : .98,
      renderingGroupId: 0,
    });

    this.healthBarRoot = new TransformNode(`enemy-${this.id}-health-bar`, scene);
    this.healthBarRoot.parent = this.collisionBody;
    this.healthBarRoot.position.y = 1.34;
    this.healthBarRoot.billboardMode = Mesh.BILLBOARDMODE_ALL;
    this.healthBack = MeshBuilder.CreatePlane(`enemy-${this.id}-health-back`, {
      width: this.maximumHealth * .23 + .16,
      height: .28,
      sideOrientation: Mesh.DOUBLESIDE,
    }, scene);
    this.healthBack.parent = this.healthBarRoot;
    this.healthBack.material = this.createMaterial(
      `enemy-${this.id}-health-back-material`,
      HEALTH_BACK_COLOUR,
      HEALTH_BACK_COLOUR.scale(.12),
    ).material;
    this.configureVisualMesh(this.healthBack, "health-back");
    this.filledPipMaterial = this.createMaterial(
      `enemy-${this.id}-health-pip-filled-material`,
      HEALTHY_COLOUR,
      HEALTHY_COLOUR.scale(.65),
    ).material;
    this.emptyPipMaterial = this.createMaterial(
      `enemy-${this.id}-health-pip-empty-material`,
      EMPTY_PIP_COLOUR,
      EMPTY_PIP_COLOUR.scale(.16),
    ).material;
    const pipOffset = (this.maximumHealth - 1) * .11;
    for (let index = 0; index < this.maximumHealth; index += 1) {
      const pip = MeshBuilder.CreateSphere(`enemy-${this.id}-health-pip-${index + 1}`, {
        diameter: .18,
        segments: 8,
      }, scene);
      pip.parent = this.healthBarRoot;
      pip.position.set(index * .22 - pipOffset, 0, -.018);
      pip.material = this.filledPipMaterial;
      this.configureVisualMesh(pip, "health-pip");
      this.healthPips.push(pip);
    }
    this.slowIndicatorRoot = new TransformNode(`enemy-${this.id}-slow-indicator`, scene);
    this.slowIndicatorRoot.parent = this.healthBarRoot;
    this.slowIndicatorRoot.position.y = -.29;
    this.slowIndicatorRoot.setEnabled(false);
    this.slowIcon = MeshBuilder.CreateTorus(`enemy-${this.id}-slow-icon`, {
      diameter: .19,
      thickness: .035,
      tessellation: 18,
    }, scene);
    this.slowIcon.parent = this.slowIndicatorRoot;
    this.slowIcon.position.x = -.49;
    this.slowIcon.rotation.x = Math.PI / 2;
    this.slowIcon.material = this.createMaterial(
      `enemy-${this.id}-slow-icon-material`,
      SLOW_COLOUR.scale(.45),
      SLOW_COLOUR.scale(.9),
    ).material;
    this.configureVisualMesh(this.slowIcon, "slow-icon");
    const slowMeterBack = MeshBuilder.CreatePlane(`enemy-${this.id}-slow-meter-back`, {
      width: .78,
      height: .105,
      sideOrientation: Mesh.DOUBLESIDE,
    }, scene);
    slowMeterBack.parent = this.slowIndicatorRoot;
    slowMeterBack.position.set(.02, 0, .006);
    slowMeterBack.material = this.createMaterial(
      `enemy-${this.id}-slow-meter-back-material`,
      SLOW_BACK_COLOUR,
      SLOW_BACK_COLOUR.scale(.18),
    ).material;
    this.configureVisualMesh(slowMeterBack, "slow-meter-back");
    this.slowMeterFill = MeshBuilder.CreatePlane(`enemy-${this.id}-slow-meter-fill`, {
      width: .72,
      height: .055,
      sideOrientation: Mesh.DOUBLESIDE,
    }, scene);
    this.slowMeterFill.parent = this.slowIndicatorRoot;
    this.slowMeterFill.position.set(0, 0, -.006);
    this.slowMeterFill.material = this.createMaterial(
      `enemy-${this.id}-slow-meter-fill-material`,
      SLOW_COLOUR,
      SLOW_COLOUR.scale(.8),
    ).material;
    this.configureVisualMesh(this.slowMeterFill, "slow-meter-fill");
    this.executionRing = MeshBuilder.CreateTorus(`enemy-${this.id}-execution-ring`, {
      diameter: 1.42,
      thickness: .055,
      tessellation: 28,
    }, scene);
    this.executionRing.parent = this.collisionBody;
    this.executionRing.position.y = -.87;
    this.executionRing.isPickable = false;
    this.executionRing.checkCollisions = false;
    this.executionRing.setEnabled(false);
    this.executionRing.metadata = { enemy: true, enemyId: this.id, enemyPart: "execution-ring", realm: this.realm, cameraOccluder: false };
    this.executionRingMaterial = new StandardMaterial(`enemy-${this.id}-execution-ring-material`, scene);
    this.executionRingMaterial.disableLighting = true;
    this.executionRingMaterial.emissiveColor = Color3.FromHexString("#F2C15E");
    this.executionRingMaterial.alpha = .92;
    this.executionRing.material = this.executionRingMaterial;
    this.updateHealthPips();
  }

  get isAlive() { return this.alive; }
  get isDying() { return this.dying; }
  get currentHealth() { return this.health; }
  get maxHealth() { return this.maximumHealth; }
  get position() { return this.gameplayPosition.clone(); }
  get isAtOrigin() { return planarDistanceSquared(this.position, this.origin) <= ENEMY_RETURN_TOLERANCE ** 2; }
  get isReserved() { return this.reservationToken !== null; }
  isReservedBy(token: string) { return this.reservationToken === token; }

  reserve(token: string) {
    if (!this.alive || this.reservationToken && this.reservationToken !== token) return false;
    this.reservationToken = token;
    this.nextAttackAt = Number.POSITIVE_INFINITY;
    return true;
  }

  releaseReservation(token: string) {
    if (this.reservationToken !== token) return;
    this.reservationToken = null;
    this.nextAttackAt = 0;
  }

  setExecutionTargetable(active: boolean) {
    this.executionTargetable = active;
    const enabled = active && this.fogVisible && this.alive && !this.dying;
    this.executionRing.setEnabled(enabled);
    this.collisionBody.isPickable = enabled;
  }

  setFogVisible(visible: boolean) {
    if (this.fogVisible === visible) return;
    this.fogVisible = visible;
    this.visual.setEnabled(visible && (this.alive || this.dying));
    this.healthBarRoot.setEnabled(visible && this.alive && !this.dying);
    this.updateSlowIndicatorVisibility();
    this.executionRing.setEnabled(visible && this.executionTargetable && this.alive && !this.dying);
  }

  detectsPlayer(playerPosition: Vector3) {
    return this.isPlayerWithinAggressionRange(playerPosition)
      && this.realms.hasClearCollisionLine(this.position, playerPosition, this.realm);
  }

  isPlayerWithinAggressionRange(playerPosition: Vector3) {
    return this.alive
      && planarDistanceSquared(this.position, playerPosition) <= this.aggressionRadius ** 2;
  }

  isWithinDisengagement(playerPosition: Vector3) {
    return this.alive
      && planarDistanceSquared(this.position, playerPosition) <= this.disengagementRadius ** 2;
  }

  update(
    deltaSeconds: number,
    now: number,
    groupEngaged: boolean,
    playerPosition: Vector3,
    player: PlayerDamageTarget,
  ): EnemyUpdateResult {
    if (this.slowEndsAt > 0 && now >= this.slowEndsAt) this.clearMovementSlow();
    else this.updateSlowIndicator(now);
    this.movingThisFrame = false;
    let projectile: EnemyProjectileLaunch | null = null;
    if (this.alive && !this.disposed && !player.isDead && !this.reservationToken) {
      if (!groupEngaged) {
        this.returnToOrigin(deltaSeconds);
      } else if (this.type === "MELEE") {
        this.updateMelee(deltaSeconds, now, playerPosition, player);
      } else {
        projectile = this.updateRanged(deltaSeconds, now, playerPosition);
      }
    }
    this.updateVisualState(now, deltaSeconds);
    return { projectile };
  }

  takeDamage(amount: number, now: number): EnemyHitResult | null {
    if (!this.alive || amount <= 0 || this.disposed) return null;
    this.health = Math.max(0, this.health - amount);
    this.visual.playHit(now);
    const killed = this.health <= 0;
    if (killed) this.beginDeath(now);
    this.updateHealthPips();
    return {
      enemyId: this.id,
      enemyType: this.type,
      encounterId: this.encounterId,
      encounterKind: this.encounterKind,
      realm: this.realm,
      guardianTreeId: this.guardianTreeId,
      damage: amount,
      remainingHealth: this.health,
      killed,
    };
  }

  resetToOrigin() {
    if (!this.alive || this.disposed) return;
    this.gameplayPosition.copyFrom(this.origin);
    this.collisionBody.position.copyFrom(this.origin);
    this.collisionBody.rotation.y = 0;
    this.health = this.maximumHealth;
    this.nextAttackAt = 0;
    this.reservationToken = null;
    this.clearMovementSlow();
    this.setExecutionTargetable(false);
    this.visual.resetPose();
    this.visual.setEnabled(this.fogVisible);
    this.restoreMaterialState();
    this.updateHealthPips();
  }

  applyMovementSlow(multiplier: number, durationMs: number, now: number) {
    if (!this.alive || this.disposed || durationMs <= 0) return;
    this.slowMultiplier = Math.min(this.slowMultiplier, Math.max(.05, Math.min(1, multiplier)));
    this.slowEndsAt = Math.max(this.slowEndsAt, now + durationMs);
    this.slowStartedAt = now;
    this.slowDurationMs = Math.max(1, this.slowEndsAt - now);
    this.updateSlowIndicator(now);
  }

  applyKnockback(direction: Vector3, distance: number, now: number): EnemyHitResult | null {
    if (!this.alive || this.disposed || distance <= 0 || direction.lengthSquared() < .000001) return null;
    const normalized = new Vector3(direction.x, 0, direction.z).normalize();
    const maximumStepDistance = .22;
    let remaining = distance;
    while (remaining > .0001) {
      const step = Math.min(maximumStepDistance, remaining);
      const current = this.position;
      const candidate = current.add(normalized.scale(step));
      if (!this.realms.hasClearCollisionLine(current, candidate, this.realm)) break;
      const pit = this.realms.getPitSurfaceBelowInRealm(candidate, this.realm);
      if (pit) {
        this.gameplayPosition.set(pit.x, pit.y + .97, pit.z);
        this.collisionBody.position.copyFrom(this.gameplayPosition);
        this.face(normalized);
        return this.takeDamage(this.health, now);
      }
      const landing = this.realms.resolveEnemyLanding(candidate, this.realm, ENEMY_COLLISION_RADIUS);
      if (!landing
        || Math.abs(landing.playerPosition.y - current.y) > PLAYER_MAX_STEP_HEIGHT
        || this.isMovementPositionBlocked(landing.playerPosition, this.id)) break;
      this.gameplayPosition.copyFrom(landing.playerPosition);
      this.collisionBody.position.copyFrom(landing.playerPosition);
      this.face(normalized);
      this.movingThisFrame = true;
      remaining -= step;
    }
    return null;
  }

  respawnAt(origin: Vector3) {
    if (this.disposed) return false;
    this.origin.copyFrom(origin);
    this.gameplayPosition.copyFrom(this.origin);
    this.root.setEnabled(true);
    this.collisionBody.position.copyFrom(this.gameplayPosition);
    this.collisionBody.rotation.setAll(0);
    this.collisionBody.checkCollisions = false;
    this.health = this.maximumHealth;
    this.alive = true;
    this.dying = false;
    this.deathStartedAt = 0;
    this.deathEndsAt = 0;
    this.nextAttackAt = 0;
    this.reservationToken = null;
    this.clearMovementSlow();
    this.movingThisFrame = false;
    this.setExecutionTargetable(false);
    this.visual.resetPose();
    this.visual.setEnabled(this.fogVisible);
    this.restoreMaterialState();
    this.updateHealthPips();
    return true;
  }

  /**
   * Repairs an authored placement without changing combat lifecycle state.
   * Dead enemies keep their new origin for the encounter's normal respawn;
   * living enemies are relocated only when the manager has found an invalid
   * environmental position and elected to repair the group together.
   */
  repairPlacement(origin: Vector3, relocateLivingEnemy: boolean) {
    if (this.disposed) return false;
    this.origin.copyFrom(origin);
    if (!relocateLivingEnemy || !this.alive) return true;
    this.root.setEnabled(true);
    this.gameplayPosition.copyFrom(origin);
    this.collisionBody.position.copyFrom(origin);
    this.collisionBody.checkCollisions = false;
    this.movingThisFrame = false;
    this.clearMovementSlow();
    return true;
  }

  stopCombat() {
    this.nextAttackAt = 0;
    this.reservationToken = null;
    this.setExecutionTargetable(false);
  }

  debugLine() {
    const state = this.alive ? "alive" : this.dying ? "dying" : "dead";
    return `${this.id} ${this.type} ${this.realm} ${state} hp ${this.health}/${this.maximumHealth} origin ${this.isAtOrigin}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clearMovementSlow();
    this.visual.dispose();
    for (const pip of this.healthPips) pip.dispose(false, false);
    this.healthPips.length = 0;
    this.healthBack.dispose(false, false);
    this.healthBarRoot.dispose(false);
    this.executionRing.dispose(false, false);
    this.executionRingMaterial.dispose(false, false);
    this.root.dispose(false);
    this.collisionMaterial.dispose(false, false);
    for (const { material } of this.materials) material.dispose(false, false);
    this.materials.length = 0;
  }

  private updateMelee(
    deltaSeconds: number,
    now: number,
    playerPosition: Vector3,
    player: PlayerDamageTarget,
  ) {
    const direction = planarDirection(this.position, playerPosition);
    const distance = planarDistance(this.position, playerPosition);
    this.face(direction);
    if (distance > this.attackRange) {
      this.tryMove(direction, this.effectiveMoveSpeed(), deltaSeconds);
      return;
    }
    if (now < this.nextAttackAt || player.isDead) return;
    if (!this.realms.hasClearCollisionLine(this.position, playerPosition, this.realm)) {
      this.nextAttackAt = now + ATTACK_SIGHT_RETRY_MS;
      return;
    }
    this.nextAttackAt = now + this.attackCooldownMs;
    player.applyDamage(this.outgoingDamage, this.damageSource("ENEMY_MELEE"), now);
    this.visual.playAttack("basic", now);
  }

  private updateRanged(deltaSeconds: number, now: number, playerPosition: Vector3) {
    const config = ENEMY_BASE_CONFIG.RANGED;
    const direction = planarDirection(this.position, playerPosition);
    const distance = planarDistance(this.position, playerPosition);
    this.face(direction);

    if (distance > config.preferredMaximumRange) {
      this.tryMove(direction, this.effectiveMoveSpeed(), deltaSeconds);
    } else if (distance < config.preferredMinimumRange) {
      // Try a direct retreat first; tryMove fans out to either side when the
      // authored surface, map edge, tree clearance, or blocker rejects it.
      this.tryMove(direction.scale(-1), this.effectiveMoveSpeed(), deltaSeconds);
    }

    if (distance > config.preferredMaximumRange + 1.5 || now < this.nextAttackAt) return null;
    if (!this.realms.hasClearCollisionLine(this.position, playerPosition, this.realm)) {
      this.nextAttackAt = now + ATTACK_SIGHT_RETRY_MS;
      return null;
    }
    this.nextAttackAt = now + this.attackCooldownMs;
    this.visual.playAttack("basic", now);
    return {
      origin: this.position.add(new Vector3(0, .32, 0)),
      target: playerPosition.add(new Vector3(0, .12, 0)),
      damage: this.outgoingDamage,
      source: this.damageSource("ENEMY_PROJECTILE"),
    };
  }

  private returnToOrigin(deltaSeconds: number) {
    const direction = planarDirection(this.position, this.origin);
    if (planarDistanceSquared(this.position, this.origin) <= ENEMY_RETURN_TOLERANCE ** 2) {
      this.gameplayPosition.copyFrom(this.origin);
      this.collisionBody.position.copyFrom(this.origin);
      return;
    }
    this.face(direction);
    this.tryMove(direction, this.effectiveMoveSpeed() * .82, deltaSeconds);
  }

  private tryMove(direction: Vector3, speed: number, deltaSeconds: number) {
    if (direction.lengthSquared() < .000001) return false;
    const normalized = direction.normalize();
    // Keep a single step smaller than the enemy capsule. This prevents a long
    // frame from tunnelling across thin authored blocker footprints without
    // invoking Babylon's scene-wide collision coordinator for every enemy.
    const distance = Math.max(0, speed * Math.min(Math.max(0, deltaSeconds), .05));
    if (distance <= .000001) return false;
    const current = this.position;
    const steeringAngles = [0, .48, -.48, .95, -.95, Math.PI];
    for (const angle of steeringAngles) {
      const steered = rotatePlanar(normalized, angle);
      const candidate = current.add(steered.scale(distance));
      const landing = this.realms.resolveEnemyLanding(candidate, this.realm, ENEMY_COLLISION_RADIUS);
      if (!landing
        || Math.abs(landing.playerPosition.y - current.y) > PLAYER_MAX_STEP_HEIGHT
        || this.isMovementPositionBlocked(landing.playerPosition, this.id)) continue;
      const moved = planarDistance(current, landing.playerPosition);
      if (moved < Math.min(.008, distance * .2)) continue;
      this.gameplayPosition.copyFrom(landing.playerPosition);
      this.collisionBody.position.copyFrom(landing.playerPosition);
      this.movingThisFrame = moved > .001;
      return true;
    }
    return false;
  }

  private face(direction: Vector3) {
    if (direction.lengthSquared() < .000001) return;
    this.collisionBody.rotation.y = Math.atan2(direction.x, direction.z);
  }

  private beginDeath(now: number) {
    this.alive = false;
    this.dying = true;
    this.deathStartedAt = now;
    this.deathEndsAt = now + ENEMY_DEATH_VISUAL_MS;
    this.nextAttackAt = Number.POSITIVE_INFINITY;
    this.reservationToken = null;
    this.clearMovementSlow();
    this.setExecutionTargetable(false);
    this.collisionBody.checkCollisions = false;
    this.healthBarRoot.setEnabled(false);
  }

  private updateVisualState(now: number, deltaSeconds: number) {
    if (this.dying) {
      const progress = Math.max(0, Math.min(1, (now - this.deathStartedAt) / ENEMY_DEATH_VISUAL_MS));
      this.visual.root.scaling.set(1 + progress * .12, Math.max(.08, 1 - progress), 1 + progress * .12);
      this.visual.setTint(DEATH_TINT, .7, 1 - progress);
      this.visual.update(now, deltaSeconds, false);
      this.visual.root.position.y -= progress * .22;
      if (now >= this.deathEndsAt) {
        this.dying = false;
        this.root.setEnabled(false);
      }
      return;
    }

    this.visual.update(now, deltaSeconds, this.movingThisFrame);
  }

  private updateHealthPips() {
    const filled = Math.max(0, Math.min(this.maximumHealth, Math.ceil(this.health)));
    for (let index = 0; index < this.healthPips.length; index += 1) {
      this.healthPips[index].material = index < filled ? this.filledPipMaterial : this.emptyPipMaterial;
    }
    this.healthBarRoot.setEnabled(this.fogVisible && this.alive && !this.dying);
  }

  private createMaterial(
    name: string,
    diffuse: Color3,
    emissive: Color3,
  ) {
    const material = new StandardMaterial(name, this.scene);
    material.diffuseColor.copyFrom(diffuse);
    material.emissiveColor.copyFrom(emissive);
    material.specularColor.set(.08, .08, .08);
    const owned = {
      material,
      diffuse: diffuse.clone(),
      emissive: emissive.clone(),
      alpha: material.alpha,
    };
    this.materials.push(owned);
    return owned;
  }

  private configureVisualMesh(mesh: Mesh, part: string) {
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.receiveShadows = false;
    this.applyMeshMetadata(mesh, part);
  }

  private applyMeshMetadata(mesh: Mesh, part: string) {
    mesh.metadata = {
      enemy: true,
      enemyId: this.id,
      enemyType: this.type,
      encounterId: this.encounterId,
      encounterKind: this.encounterKind,
      guardianTreeId: this.guardianTreeId,
      enemyPart: part,
      realm: this.realm,
      cameraOccluder: false,
    };
  }

  private damageSource(kind: EnemyDamageSource["kind"]): EnemyDamageSource {
    return {
      kind,
      enemyId: this.id,
      enemyType: this.type,
      encounterId: this.encounterId,
      realm: this.realm,
      guardianTreeId: this.guardianTreeId,
    };
  }

  private effectiveMoveSpeed() { return this.moveSpeed * this.slowMultiplier; }

  private clearMovementSlow() {
    this.slowMultiplier = 1;
    this.slowStartedAt = 0;
    this.slowDurationMs = 0;
    this.slowEndsAt = 0;
    this.slowMeterFill.scaling.x = 1;
    this.slowMeterFill.position.x = 0;
    this.slowIcon.scaling.setAll(1);
    this.slowIndicatorRoot.setEnabled(false);
  }

  private updateSlowIndicator(now: number) {
    if (this.slowEndsAt <= 0 || this.slowDurationMs <= 0) {
      this.slowIndicatorRoot.setEnabled(false);
      return;
    }
    const remaining = Math.max(0, this.slowEndsAt - now);
    const ratio = Math.max(0, Math.min(1, remaining / this.slowDurationMs));
    this.slowMeterFill.scaling.x = Math.max(.001, ratio);
    this.slowMeterFill.position.x = -.36 + .36 * ratio;
    const pulse = ratio <= .2 ? 1 + Math.sin((now - this.slowStartedAt) * .018) * .08 : 1;
    this.slowIcon.scaling.setAll(pulse);
    this.updateSlowIndicatorVisibility();
  }

  private updateSlowIndicatorVisibility() {
    this.slowIndicatorRoot.setEnabled(
      this.slowEndsAt > 0 && this.fogVisible && this.alive && !this.dying && !this.disposed,
    );
  }

  private restoreMaterialState() {
    for (const owned of this.materials) {
      owned.material.diffuseColor.copyFrom(owned.diffuse);
      owned.material.emissiveColor.copyFrom(owned.emissive);
      owned.material.alpha = owned.alpha;
    }
  }
}

function planarDirection(from: Vector3, to: Vector3) {
  const result = new Vector3(to.x - from.x, 0, to.z - from.z);
  if (result.lengthSquared() > .000001) result.normalize();
  return result;
}

function planarDistance(a: Vector3, b: Vector3) {
  return Math.sqrt(planarDistanceSquared(a, b));
}

function planarDistanceSquared(a: Vector3, b: Vector3) {
  return (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
}

function rotatePlanar(direction: Vector3, angle: number) {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return new Vector3(
    direction.x * cosine - direction.z * sine,
    0,
    direction.x * sine + direction.z * cosine,
  );
}
