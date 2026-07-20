import { Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { DifficultySettings } from "./DifficultyConfig";
import {
  AMBIENT_GROUP_MEMBER_SPACING,
  AMBIENT_SPAWN_ATTEMPTS,
  AMBIENT_ZONE_RESPAWN_MS,
  AMBIENT_ZONE_RESPAWN_RETRY_MS,
  ENCOUNTER_LOST_SIGHT_GRACE_MS,
  ENCOUNTER_SIGHT_CHECK_INTERVAL_MS,
  ENEMY_COLLISION_RADIUS,
  GUARDIAN_COMPOSITION,
  GUARDIAN_GROUP_ALERT_RADIUS,
  GUARDIAN_RING_MAXIMUM_RADIUS,
  GUARDIAN_RING_MINIMUM_RADIUS,
} from "./EnemyConfig";
import type { EnemyType } from "./EnemyConfig";
import type { RealmName, TreeSite } from "./ForestMap";
import type { EnemySpawnZone } from "./Level1Loader";
import type { FogOfWarController } from "./FogOfWarController";
import type { RealmManager } from "./RealmManager";
import { PLAYER_ENEMY_BODY_BLOCK_STRENGTH } from "./MovementConfig";
import {
  EnemyController,
} from "./EnemyController";
import type {
  EnemyEncounterKind,
  EnemyHitResult,
  EnemyProjectileLaunch,
  PlayerDamageTarget,
} from "./EnemyController";
import { EnemyProjectile } from "./EnemyProjectile";

export type { EnemyDamageSource, PlayerDamageTarget } from "./EnemyController";

export type EnemyEncounterEvent =
  | {
    type: "encounter-engaged";
    encounterId: string;
  }
  | {
    type: "enemy-hit";
    hit: EnemyHitResult;
  }
  | {
    type: "enemy-killed";
    hit: EnemyHitResult;
    totalKills: number;
  }
  | {
    type: "guardian-progress";
    treeId: string;
    defeated: number;
    remaining: number;
    total: number;
  }
  | {
    type: "guardian-cleared";
    treeId: string;
  };

export type EnemyArcDamageResult = {
  hits: EnemyHitResult[];
  hitCount: number;
  killCount: number;
};

export type CombatAssistCandidate = {
  enemyId: string;
  position: Vector3;
};

export type NearbyGuardianInfo = {
  treeId: string;
  encounterId: string;
  distance: number;
  remaining: number;
  cleared: boolean;
};

export type EnemyEncounterDebugSnapshot = {
  id: string;
  kind: EnemyEncounterKind;
  realm: RealmName;
  guardianTreeId?: string;
  alerted: boolean;
  cleared: boolean;
  centre: [number, number, number];
  enemyTypes: EnemyType[];
  alive: number;
  origins: [number, number, number][];
  zoneId?: string;
  respawnDeadline?: number;
};

type EnemyEncounter = {
  id: string;
  kind: EnemyEncounterKind;
  realm: RealmName;
  guardianTreeId?: string;
  centre: Vector3;
  enemies: EnemyController[];
  alerted: boolean;
  cachedHasLineOfSight: boolean;
  lastLineOfSightAt: number;
  nextLineOfSightCheckAt: number;
  sightKeeperId: string | null;
  cleared: boolean;
  zone?: EnemySpawnZone;
  respawnDeadline: number | null;
};

const REALMS: readonly RealmName[] = ["MAIN", "TORN"];
const GUARDIAN_PLACEMENT_ATTEMPTS = 180;
const GUARDIAN_MEMBER_ATTEMPTS = 10;
const PLACEMENT_REPAIR_INTERVAL_MS = 1_500;
const ENEMY_OCCUPANCY_CELL_SIZE = 1.25;
const ENEMY_BODY_SPACING = ENEMY_COLLISION_RADIUS * 2;

export class EnemyEncounterManager {
  private readonly encounters = new Map<string, EnemyEncounter>();
  private readonly guardianEncounters = new Map<string, EnemyEncounter>();
  private readonly enemyById = new Map<string, EnemyController>();
  private readonly events: EnemyEncounterEvent[] = [];
  private readonly projectiles: EnemyProjectile[] = [];
  private enemySequence = 0;
  private projectileSequence = 0;
  private kills = 0;
  private levelComplete = false;
  private disposed = false;
  private nextPlacementRepairAt = 0;
  private placementRepairCursor = 0;
  private readonly placementRepairWarnings = new Set<string>();
  private readonly enemyOccupancy = new Map<string, EnemyController[]>();
  private enemyOccupancyRealm: RealmName | null = null;
  private pausedTimelineMilliseconds = 0;

  constructor(
    private readonly scene: Scene,
    private readonly realms: RealmManager,
    private readonly difficulty: DifficultySettings,
    private readonly player: PlayerDamageTarget,
    private readonly getPlayerPosition: () => Vector3,
    private readonly fogOfWar: FogOfWarController,
  ) {
    try {
      // Guardian positions are tree-constrained, so reserve them before filling
      // authored Torn zones. Ambient encounters never fall back outside a zone.
      this.realms.withRealmSurfaceQueries("TORN", () => this.createGuardianEncounters());
      for (const realm of REALMS) {
        this.realms.withRealmSurfaceQueries(realm, () => this.createAmbientEncounters(realm));
      }
      this.validateGeneratedEncounters();
      this.nextPlacementRepairAt = performance.now() + PLACEMENT_REPAIR_INTERVAL_MS;
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  get activeEnemyCount() {
    return this.getRealmEnemies(this.realms.realm).filter((enemy) => enemy.isAlive).length;
  }

  get ambientAliveEncounterCount() {
    return [...this.encounters.values()].filter((encounter) => (
      encounter.kind === "AMBIENT" && encounter.enemies.some((enemy) => enemy.isAlive)
    )).length;
  }

  get activeProjectileCount() { return this.projectiles.length; }
  get totalKills() { return this.kills; }

  getCombatAssistCandidates(origin: Vector3, maximumRange: number): CombatAssistCandidate[] {
    return this.getRealmEnemies(this.realms.realm)
      .filter((enemy) => enemy.isAlive && !enemy.isDying && !enemy.isReserved)
      .filter((enemy) => planarDistance(origin, enemy.position) <= maximumRange)
      .map((enemy) => ({ enemyId: enemy.id, position: enemy.position }));
  }

  getChainCandidates(origin: Vector3, maximumRange: number) {
    return this.getRealmEnemies(this.realms.realm)
      .filter((enemy) => enemy.isAlive && !enemy.isReserved)
      .filter((enemy) => planarDistance(origin, enemy.position) <= maximumRange)
      .sort((left, right) => chainTargetOrder(origin, left, right));
  }

  isEnemyBodyBlocking(position: Vector3, ignoredEnemyId?: string) {
    const realm = this.realms.realm;
    if (this.enemyOccupancyRealm !== realm) this.rebuildEnemyOccupancy(realm);
    const cellX = Math.floor(position.x / ENEMY_OCCUPANCY_CELL_SIZE);
    const cellZ = Math.floor(position.z / ENEMY_OCCUPANCY_CELL_SIZE);
    const cellRadius = Math.ceil(ENEMY_BODY_SPACING / ENEMY_OCCUPANCY_CELL_SIZE);
    for (let offsetX = -cellRadius; offsetX <= cellRadius; offsetX += 1) {
      for (let offsetZ = -cellRadius; offsetZ <= cellRadius; offsetZ += 1) {
        const bucket = this.enemyOccupancy.get(occupancyCellKey(cellX + offsetX, cellZ + offsetZ));
        if (!bucket) continue;
        if (bucket.some((enemy) => (
          enemy.isAlive
          && enemy.id !== ignoredEnemyId
          && planarDistance(position, enemy.position) < ENEMY_BODY_SPACING
        ))) return true;
      }
    }
    return false;
  }

  resolvePlayerSoftBodyBlock(before: Vector3, proposed: Vector3) {
    const result = proposed.clone();
    const minimumDistance = ENEMY_COLLISION_RADIUS + .46;
    for (const enemy of this.getRealmEnemies(this.realms.realm)) {
      if (!enemy.isAlive || enemy.isDying) continue;
      const enemyPosition = enemy.position;
      let dx = result.x - enemyPosition.x;
      let dz = result.z - enemyPosition.z;
      let distance = Math.hypot(dx, dz);
      if (distance >= minimumDistance) continue;
      if (distance < .0001) {
        dx = before.x - enemyPosition.x;
        dz = before.z - enemyPosition.z;
        distance = Math.hypot(dx, dz);
        if (distance < .0001) { dx = 1; dz = 0; distance = 1; }
      }
      const correction = (minimumDistance - distance) * PLAYER_ENEMY_BODY_BLOCK_STRENGTH;
      result.x += dx / distance * correction;
      result.z += dz / distance * correction;
    }
    return result;
  }

  reserveChainEnemy(id: string, token: string) {
    const enemy = this.enemyById.get(id);
    if (!enemy || enemy.realm !== this.realms.realm || !enemy.reserve(token)) return null;
    return enemy;
  }

  releaseChainReservations(token: string) {
    for (const enemy of this.enemyById.values()) enemy.releaseReservation(token);
  }

  executeReservedEnemy(id: string, token: string, now: number) {
    now = this.timelineNow(now);
    const enemy = this.enemyById.get(id);
    if (!enemy || !enemy.isAlive || !enemy.isReservedBy(token) || enemy.realm !== this.realms.realm) return null;
    const result = enemy.takeDamage(enemy.maxHealth, now);
    if (!result) return null;
    const encounter = this.requireEncounter(result.encounterId);
    this.alertEncounter(encounter, now);
    this.events.push({ type: "enemy-hit", hit: result });
    if (result.killed) this.registerKill(encounter, result, now);
    return result;
  }

  setChainHighlights(enemyIds: ReadonlySet<string>) {
    for (const enemy of this.enemyById.values()) enemy.setExecutionTargetable(enemyIds.has(enemy.id));
  }

  pickChainTarget(clientX: number, clientY: number, canvas: HTMLCanvasElement, allowedIds: ReadonlySet<string>) {
    const rect = canvas.getBoundingClientRect();
    const engine = this.scene.getEngine();
    const x = (clientX - rect.left) * engine.getRenderWidth() / Math.max(1, rect.width);
    const y = (clientY - rect.top) * engine.getRenderHeight() / Math.max(1, rect.height);
    const hit = this.scene.pick(x, y, (mesh) => {
      const id = (mesh.metadata as { enemyId?: string } | undefined)?.enemyId;
      return Boolean(id && allowedIds.has(id));
    });
    const id = (hit?.pickedMesh?.metadata as { enemyId?: string } | undefined)?.enemyId;
    return id ? this.enemyById.get(id) ?? null : null;
  }

  update(deltaSeconds: number, now: number) {
    if (this.disposed || this.levelComplete) return;
    now = this.timelineNow(now);
    const activeRealm = this.realms.realm;
    const playerPosition = this.getPlayerPosition().clone();
    this.rebuildEnemyOccupancy(activeRealm);
    if (now >= this.nextPlacementRepairAt) {
      this.nextPlacementRepairAt = now + PLACEMENT_REPAIR_INTERVAL_MS;
      this.repairNextInvalidPlacement();
    }

    for (const encounter of this.encounters.values()) {
      if (encounter.kind === "AMBIENT"
        && encounter.respawnDeadline !== null
        && now >= encounter.respawnDeadline) {
        this.respawnAmbientEncounter(encounter, now);
      }
      if (encounter.realm !== activeRealm) continue;
      const alive = encounter.enemies.filter((enemy) => enemy.isAlive);
      if (!this.player.isDead && !encounter.cleared && alive.length > 0) {
        this.refreshEncounterSight(encounter, alive, playerPosition, now);
      }
      let groupEngaged = encounter.alerted
        && !this.player.isDead
        && !encounter.cleared
        && (encounter.cachedHasLineOfSight
          || now - encounter.lastLineOfSightAt <= ENCOUNTER_LOST_SIGHT_GRACE_MS);
      if (encounter.alerted && !groupEngaged) {
        this.resetEncounterAwareness(encounter, now);
        groupEngaged = false;
      }
      // Dead enemies remain in their stable encounter registry. Updating them
      // until their short dissolve finishes avoids a per-frame scene scan and
      // keeps guardian completion independent from visual cleanup timing.
      for (const enemy of encounter.enemies) {
        enemy.setFogVisible(this.fogOfWar.isWorldPositionExplored(enemy.position, activeRealm));
        const result = enemy.update(deltaSeconds, now, groupEngaged, playerPosition, this.player);
        if (result.projectile) this.spawnProjectile(result.projectile, now);
      }
    }

    for (let index = this.projectiles.length - 1; index >= 0; index -= 1) {
      const projectile = this.projectiles[index];
      if (projectile.update(deltaSeconds, now, activeRealm, playerPosition, this.player)) continue;
      this.projectiles.splice(index, 1);
    }
  }

  damageEnemiesInArc(
    origin: Vector3,
    forward: Vector3,
    range: number,
    arcRadians: number,
    damage: number,
    now: number,
  ): EnemyArcDamageResult {
    now = this.timelineNow(now);
    if (this.disposed || this.levelComplete || damage <= 0 || range <= 0) {
      return { hits: [], hitCount: 0, killCount: 0 };
    }
    const planarForward = new Vector3(forward.x, 0, forward.z);
    if (planarForward.lengthSquared() < .000001) planarForward.set(0, 0, 1);
    planarForward.normalize();
    const cosineThreshold = Math.cos(Math.max(0, Math.min(Math.PI * 2, arcRadians)) * .5);
    const hits: EnemyHitResult[] = [];

    for (const enemy of this.getRealmEnemies(this.realms.realm)) {
      if (!enemy.isAlive) continue;
      const position = enemy.position;
      const toward = new Vector3(position.x - origin.x, 0, position.z - origin.z);
      const distanceSquared = toward.lengthSquared();
      if (distanceSquared > range ** 2) continue;
      if (distanceSquared > .000001) {
        toward.normalize();
        if (Vector3.Dot(planarForward, toward) < cosineThreshold) continue;
      }
      const result = enemy.takeDamage(damage, now);
      if (!result) continue;
      hits.push(result);
      const encounter = this.requireEncounter(result.encounterId);
      this.alertEncounter(encounter, now);
      this.events.push({ type: "enemy-hit", hit: result });
      if (result.killed) this.registerKill(encounter, result, now);
    }
    return {
      hits,
      hitCount: hits.length,
      killCount: hits.filter((hit) => hit.killed).length,
    };
  }

  applyGroundSlamPulse(
    origin: Vector3,
    radius: number,
    knockbackDistance: number,
    slowMultiplier: number,
    slowDurationMs: number,
    damage: number,
    now: number,
  ) {
    now = this.timelineNow(now);
    let affected = 0;
    let kills = 0;
    for (const enemy of this.getRealmEnemies(this.realms.realm)) {
      if (!enemy.isAlive || planarDistance(origin, enemy.position) > radius) continue;
      affected += 1;
      enemy.applyMovementSlow(slowMultiplier, slowDurationMs, now);
      const direction = enemy.position.subtract(origin);
      if (direction.lengthSquared() < .0001) direction.set(1, 0, 0);
      const knockbackResult = enemy.applyKnockback(direction, knockbackDistance, now);
      const encounter = this.requireEncounter(enemy.encounterId);
      if (knockbackResult) {
        this.events.push({ type: "enemy-hit", hit: knockbackResult });
        this.registerKill(encounter, knockbackResult, now);
        kills += 1;
        continue;
      }
      if (damage <= 0 || !enemy.isAlive) continue;
      const damageResult = enemy.takeDamage(damage, now);
      if (!damageResult) continue;
      this.alertEncounter(encounter, now);
      this.events.push({ type: "enemy-hit", hit: damageResult });
      if (damageResult.killed) {
        this.registerKill(encounter, damageResult, now);
        kills += 1;
      }
    }
    return { affected, kills };
  }

  damageEnemiesAlongSegment(
    previous: Vector3,
    current: Vector3,
    halfWidth: number,
    damage: number,
    knockbackDistance: number,
    ignoredEnemyIds: ReadonlySet<string>,
    now: number,
  ): EnemyArcDamageResult {
    now = this.timelineNow(now);
    if (this.disposed || this.levelComplete || damage <= 0 || halfWidth <= 0) {
      return { hits: [], hitCount: 0, killCount: 0 };
    }
    const hits: EnemyHitResult[] = [];
    for (const enemy of this.getRealmEnemies(this.realms.realm)) {
      if (!enemy.isAlive || ignoredEnemyIds.has(enemy.id)) continue;
      if (planarDistanceToSegment(enemy.position, previous, current) > halfWidth) continue;
      const damageResult = enemy.takeDamage(damage, now);
      if (!damageResult) continue;
      const encounter = this.requireEncounter(damageResult.encounterId);
      this.alertEncounter(encounter, now);
      this.events.push({ type: "enemy-hit", hit: damageResult });
      if (damageResult.killed) {
        hits.push(damageResult);
        this.registerKill(encounter, damageResult, now);
        continue;
      }
      const knockbackResult = enemy.applyKnockback(current.subtract(previous), knockbackDistance, now);
      if (knockbackResult) {
        this.events.push({ type: "enemy-hit", hit: knockbackResult });
        this.registerKill(encounter, knockbackResult, now);
        hits.push(knockbackResult);
      } else {
        hits.push(damageResult);
      }
    }
    return {
      hits,
      hitCount: hits.length,
      killCount: hits.filter((hit) => hit.killed).length,
    };
  }

  isGuardianCleared(treeId: string) {
    return this.requireGuardianEncounter(treeId).cleared;
  }

  guardianRemaining(treeId: string) {
    return this.requireGuardianEncounter(treeId).enemies.filter((enemy) => enemy.isAlive).length;
  }

  onTornRealmEntered(isTreeCleansed: (treeId: string) => boolean) {
    if (this.disposed || this.levelComplete) return;
    for (const [treeId, encounter] of this.guardianEncounters) {
      if (isTreeCleansed(treeId)) continue;
      const treeIndex = this.realms.treeSites.findIndex((tree) => tree.name === treeId);
      if (treeIndex < 0) throw new Error(`Missing authored Ancient Tree site for guardian encounter ${treeId}.`);
      const tree = this.realms.treeSites[treeIndex];
      const origins = this.realms.withRealmSurfaceQueries("TORN", () => (
        this.generateGuardianOrigins(tree, treeIndex, encounter.id)
      ));
      this.clearProjectilesForEncounter(encounter.id);
      this.resetEncounterAwareness(encounter, this.timelineNow(performance.now()));
      encounter.cleared = false;
      encounter.respawnDeadline = null;
      encounter.enemies.forEach((enemy, index) => enemy.respawnAt(origins[index]));
    }
  }

  takeEvents() {
    const pending = [...this.events];
    this.events.length = 0;
    return pending;
  }

  resetAmbientEnemiesAfterEasyDeath() {
    this.clearProjectiles();
    for (const encounter of this.encounters.values()) {
      if (encounter.kind !== "AMBIENT") continue;
      this.resetEncounterAwareness(encounter, this.timelineNow(performance.now()));
      for (const enemy of encounter.enemies) enemy.resetToOrigin();
    }
  }

  onPlayerDeath() {
    this.clearProjectiles();
    const now = this.timelineNow(performance.now());
    for (const encounter of this.encounters.values()) this.resetEncounterAwareness(encounter, now);
    for (const enemy of this.enemyById.values()) enemy.stopCombat();
  }

  onRealmChanged() {
    this.clearProjectiles();
    this.setChainHighlights(new Set());
    this.enemyOccupancy.clear();
    this.enemyOccupancyRealm = null;
  }

  onLevelComplete() {
    this.levelComplete = true;
    this.clearProjectiles();
    for (const enemy of this.enemyById.values()) enemy.stopCombat();
  }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0) return;
    this.pausedTimelineMilliseconds += pausedMilliseconds;
  }

  nearbyGuardian(position: Vector3, maximumDistance = 13): NearbyGuardianInfo | null {
    if (this.realms.realm !== "TORN") return null;
    let nearest: NearbyGuardianInfo | null = null;
    for (const [treeId, encounter] of this.guardianEncounters) {
      const distance = planarDistance(position, encounter.centre);
      if (distance > maximumDistance || nearest && distance >= nearest.distance) continue;
      nearest = {
        treeId,
        encounterId: encounter.id,
        distance,
        remaining: encounter.enemies.filter((enemy) => enemy.isAlive).length,
        cleared: encounter.cleared,
      };
    }
    return nearest;
  }

  debugLine(playerPosition = this.getPlayerPosition()) {
    const nearby = this.nearbyGuardian(playerPosition);
    return `Enemies: active ${this.activeEnemyCount} | ambient encounters alive ${this.ambientAliveEncounterCount} | guardian ${nearby ? `${nearby.treeId} ${nearby.remaining}/5` : "none"} | projectiles ${this.activeProjectileCount} | kills ${this.kills}`;
  }

  debugSnapshot(): EnemyEncounterDebugSnapshot[] {
    return [...this.encounters.values()].map((encounter) => ({
      id: encounter.id,
      kind: encounter.kind,
      realm: encounter.realm,
      guardianTreeId: encounter.guardianTreeId,
      alerted: encounter.alerted,
      cleared: encounter.cleared,
      centre: vectorTuple(encounter.centre),
      enemyTypes: encounter.enemies.map((enemy) => enemy.type),
      alive: encounter.enemies.filter((enemy) => enemy.isAlive).length,
      origins: encounter.enemies.map((enemy) => vectorTuple(enemy.origin)),
      zoneId: encounter.zone?.id,
      respawnDeadline: encounter.respawnDeadline ?? undefined,
    }));
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clearProjectiles();
    for (const enemy of this.enemyById.values()) enemy.dispose();
    this.enemyById.clear();
    this.encounters.clear();
    this.guardianEncounters.clear();
    this.enemyOccupancy.clear();
    this.enemyOccupancyRealm = null;
    this.events.length = 0;
  }

  private timelineNow(now: number) {
    return now - this.pausedTimelineMilliseconds;
  }

  private wallNow(timelineNow: number) {
    return timelineNow + this.pausedTimelineMilliseconds;
  }

  private refreshEncounterSight(
    encounter: EnemyEncounter,
    alive: readonly EnemyController[],
    playerPosition: Vector3,
    now: number,
  ) {
    if (now < encounter.nextLineOfSightCheckAt) return;
    encounter.nextLineOfSightCheckAt = now + ENCOUNTER_SIGHT_CHECK_INTERVAL_MS;

    const firstDetection = !encounter.alerted;
    if (firstDetection
      && encounter.kind === "GUARDIAN"
      && planarDistance(playerPosition, encounter.centre) > GUARDIAN_GROUP_ALERT_RADIUS) {
      encounter.cachedHasLineOfSight = false;
      return;
    }
    const keeper = this.findSightKeeper(
      encounter,
      alive,
      playerPosition,
      firstDetection && encounter.kind === "AMBIENT",
    );
    encounter.cachedHasLineOfSight = keeper !== null;
    if (!keeper) return;
    encounter.sightKeeperId = keeper.id;
    encounter.lastLineOfSightAt = now;
    this.markEncounterAlerted(encounter, now);
  }

  private findSightKeeper(
    encounter: EnemyEncounter,
    alive: readonly EnemyController[],
    playerPosition: Vector3,
    requireAggressionRange: boolean,
  ) {
    const isEligible = (enemy: EnemyController) => (
      enemy.isAlive && (!requireAggressionRange || enemy.isPlayerWithinAggressionRange(playerPosition))
    );
    const cached = encounter.sightKeeperId
      ? alive.find((enemy) => enemy.id === encounter.sightKeeperId && isEligible(enemy)) ?? null
      : null;
    if (cached && this.realms.hasClearCollisionLine(cached.position, playerPosition, encounter.realm)) {
      return cached;
    }

    let nearest: EnemyController | null = null;
    let nearestDistanceSquared = Number.POSITIVE_INFINITY;
    for (const enemy of alive) {
      if (enemy === cached || !isEligible(enemy)) continue;
      const distanceSquared = planarDistanceSquared(enemy.position, playerPosition);
      if (distanceSquared >= nearestDistanceSquared) continue;
      nearest = enemy;
      nearestDistanceSquared = distanceSquared;
    }
    if (nearest && this.realms.hasClearCollisionLine(nearest.position, playerPosition, encounter.realm)) {
      return nearest;
    }
    for (const enemy of alive) {
      if (enemy === cached || enemy === nearest || !isEligible(enemy)) continue;
      if (this.realms.hasClearCollisionLine(enemy.position, playerPosition, encounter.realm)) return enemy;
    }
    return null;
  }

  private alertEncounter(encounter: EnemyEncounter, now: number) {
    this.markEncounterAlerted(encounter, now);
    encounter.lastLineOfSightAt = now;
    encounter.nextLineOfSightCheckAt = Math.min(encounter.nextLineOfSightCheckAt, now);
  }

  private markEncounterAlerted(encounter: EnemyEncounter, now: number) {
    if (encounter.alerted) return;
    encounter.alerted = true;
    encounter.lastLineOfSightAt = now;
    this.events.push({ type: "encounter-engaged", encounterId: encounter.id });
  }

  private resetEncounterAwareness(encounter: EnemyEncounter, now: number) {
    encounter.alerted = false;
    encounter.cachedHasLineOfSight = false;
    encounter.lastLineOfSightAt = Number.NEGATIVE_INFINITY;
    encounter.sightKeeperId = null;
    encounter.nextLineOfSightCheckAt = now
      + stableTextSeed(encounter.id) % ENCOUNTER_SIGHT_CHECK_INTERVAL_MS;
  }

  private rebuildEnemyOccupancy(realm: RealmName) {
    this.enemyOccupancy.clear();
    this.enemyOccupancyRealm = realm;
    for (const encounter of this.encounters.values()) {
      if (encounter.realm !== realm) continue;
      for (const enemy of encounter.enemies) {
        if (!enemy.isAlive) continue;
        const position = enemy.position;
        const key = occupancyCellKey(
          Math.floor(position.x / ENEMY_OCCUPANCY_CELL_SIZE),
          Math.floor(position.z / ENEMY_OCCUPANCY_CELL_SIZE),
        );
        const bucket = this.enemyOccupancy.get(key) ?? [];
        bucket.push(enemy);
        this.enemyOccupancy.set(key, bucket);
      }
    }
  }

  private createAmbientEncounters(realm: RealmName) {
    const zones = this.realms.getEnemySpawnZones(realm);
    if (!zones.length) {
      throw new Error(
        `${realm} Realm has no authored enemy Spawn Zones. Expected Spawn_<RangedCount>_Ranged_<MeleeCount>_Melee_<ZoneIndex>.`,
      );
    }
    for (const zone of zones) {
      const composition = zoneComposition(zone);
      const origins = this.generateAmbientOrigins(zone, composition.length);
      if (!origins) {
        throw new Error(
          `Authored enemy Spawn Zone ${zone.realm}:${zone.id} (${zone.sourceName}) cannot safely fit ${composition.length} requested enemies.`,
        );
      }
      const encounter = this.createEncounter(
        `ambient-${realm.toLowerCase()}-zone-${zone.id}`,
        "AMBIENT",
        realm,
        composition,
        origins,
        zone.centre,
        undefined,
        zone,
      );
      if (this.encounters.has(encounter.id)) {
        for (const enemy of encounter.enemies) {
          this.enemyById.delete(enemy.id);
          enemy.dispose();
        }
        throw new Error(`Duplicate authored ${realm} enemy Spawn Zone ID ${zone.id}.`);
      }
      this.encounters.set(encounter.id, encounter);
    }
  }

  private generateAmbientOrigins(
    zone: EnemySpawnZone,
    count: number,
    ignoredEncounterId?: string,
  ): Vector3[] | null {
    const width = zone.bounds.max.x - zone.bounds.min.x;
    const depth = zone.bounds.max.z - zone.bounds.min.z;
    if (width <= ENEMY_COLLISION_RADIUS * 2 || depth <= ENEMY_COLLISION_RADIUS * 2) {
      return null;
    }
    const origins: Vector3[] = [];
    const seed = stableTextSeed(`${zone.realm}:${zone.id}:${zone.sourceName}`);
    for (let memberIndex = 0; memberIndex < count; memberIndex += 1) {
      let origin: Vector3 | null = null;
      for (let attempt = 0; attempt < AMBIENT_SPAWN_ATTEMPTS; attempt += 1) {
        const sampleIndex = 1 + seed + memberIndex * AMBIENT_SPAWN_ATTEMPTS + attempt;
        const candidate = new Vector3(
          zone.bounds.min.x + halton(sampleIndex, 2) * width,
          zone.centre.y + 4,
          zone.bounds.min.z + halton(sampleIndex, 3) * depth,
        );
        const landing = this.realms.resolveEnemyLanding(candidate, zone.realm, ENEMY_COLLISION_RADIUS);
        if (!landing || landing.kind !== "ground" && landing.kind !== "path") continue;
        const position = landing.playerPosition;
        if (!this.realms.isPositionInsideEnemyZone(position, zone, ENEMY_COLLISION_RADIUS)
          || this.realms.isBlockerOccupied(position, zone.realm, ENEMY_COLLISION_RADIUS)
          || !this.isEnemyPlacementClear(position, zone.realm, origins, ignoredEncounterId)) continue;
        origin = position.clone();
        break;
      }
      if (!origin) {
        return null;
      }
      origins.push(origin);
    }
    return origins;
  }

  private createGuardianEncounters() {
    for (const [treeIndex, tree] of this.realms.treeSites.entries()) {
      const origins = this.generateGuardianOrigins(tree, treeIndex);
      const encounter = this.createEncounter(
        `guardian-tree-${treeIndex + 1}`,
        "GUARDIAN",
        "TORN",
        GUARDIAN_COMPOSITION,
        origins,
        new Vector3(tree.x, tree.y, tree.z),
        tree.name,
      );
      this.encounters.set(encounter.id, encounter);
      this.guardianEncounters.set(tree.name, encounter);
    }
  }

  private generateGuardianOrigins(tree: TreeSite, treeIndex: number, ignoredEncounterId?: string) {
    const bounds = this.realms.getGroundBounds("TORN");
    const treeCentre = new Vector3(tree.x, tree.y + 4, tree.z);
    for (let attempt = 0; attempt < GUARDIAN_PLACEMENT_ATTEMPTS; attempt += 1) {
      const baseAngle = tree.yaw + treeIndex * .71 + attempt * .381966;
      const origins: Vector3[] = [];
      let failed = false;
      for (let index = 0; index < GUARDIAN_COMPOSITION.length; index += 1) {
        let member: Vector3 | null = null;
        const sectorAngle = baseAngle + index / GUARDIAN_COMPOSITION.length * Math.PI * 2;
        for (let memberAttempt = 0; memberAttempt < GUARDIAN_MEMBER_ATTEMPTS; memberAttempt += 1) {
          const jitter = (memberAttempt - (GUARDIAN_MEMBER_ATTEMPTS - 1) * .5) * .055;
          const radiusRange = GUARDIAN_RING_MAXIMUM_RADIUS - GUARDIAN_RING_MINIMUM_RADIUS;
          const radius = GUARDIAN_RING_MINIMUM_RADIUS
            + positiveModulo(attempt * .73 + index * 1.19 + memberAttempt * .47, 1) * radiusRange;
          const candidate = treeCentre.add(new Vector3(
            Math.cos(sectorAngle + jitter) * radius,
            0,
            Math.sin(sectorAngle + jitter) * radius,
          ));
          const landing = this.realms.resolveEnemyLanding(candidate, "TORN", ENEMY_COLLISION_RADIUS);
          if (!landing || landing.kind !== "ground" && landing.kind !== "path") continue;
          const position = landing.playerPosition;
          const treeClearance = Math.max(GUARDIAN_RING_MINIMUM_RADIUS - .6, tree.trunkWidth * .5 + 1.35);
          if (!this.isInsideBounds(position, bounds, .5)
            || planarDistance(position, tree) < treeClearance
            || this.realms.isBlockerOccupied(position, "TORN", ENEMY_COLLISION_RADIUS)
            || !this.isEnemyPlacementClear(position, "TORN", origins, ignoredEncounterId)) {
            continue;
          }
          member = position.clone();
          break;
        }
        if (!member) {
          failed = true;
          break;
        }
        origins.push(member);
      }
      if (!failed && origins.length === GUARDIAN_COMPOSITION.length) return origins;
    }
    throw new Error(
      `Enemy encounter generation failed: could not place five valid Torn guardians around authored ${tree.name}.`,
    );
  }

  private createEncounter(
    id: string,
    kind: EnemyEncounterKind,
    realm: RealmName,
    composition: readonly EnemyType[],
    origins: Vector3[],
    centre: Vector3,
    guardianTreeId?: string,
    zone?: EnemySpawnZone,
  ): EnemyEncounter {
    if (composition.length !== origins.length) {
      throw new Error(`${id} has ${composition.length} enemy roles but ${origins.length} valid origins.`);
    }
    const encounter: EnemyEncounter = {
      id,
      kind,
      realm,
      guardianTreeId,
      centre: centre.clone(),
      enemies: [],
      alerted: false,
      cachedHasLineOfSight: false,
      lastLineOfSightAt: Number.NEGATIVE_INFINITY,
      nextLineOfSightCheckAt: performance.now()
        + stableTextSeed(id) % ENCOUNTER_SIGHT_CHECK_INTERVAL_MS,
      sightKeeperId: null,
      cleared: false,
      zone,
      respawnDeadline: null,
    };
    encounter.enemies = composition.map((type, index) => {
      const enemy = new EnemyController(this.scene, this.realms, {
        id: `${id}-${++this.enemySequence}`,
        type,
        realm,
        encounterId: id,
        encounterKind: kind,
        guardianTreeId,
        origin: origins[index],
        difficulty: this.difficulty,
        isMovementPositionBlocked: (position, enemyId) => this.isEnemyBodyBlocking(position, enemyId),
      });
      this.enemyById.set(enemy.id, enemy);
      return enemy;
    });
    return encounter;
  }

  private registerKill(encounter: EnemyEncounter, hit: EnemyHitResult, now: number) {
    this.kills += 1;
    this.events.push({ type: "enemy-killed", hit, totalKills: this.kills });
    if (encounter.kind === "AMBIENT") {
      if (encounter.enemies.some((enemy) => enemy.isAlive) || encounter.respawnDeadline !== null) return;
      this.resetEncounterAwareness(encounter, now);
      encounter.cleared = true;
      encounter.respawnDeadline = now + AMBIENT_ZONE_RESPAWN_MS;
      this.clearProjectilesForEncounter(encounter.id);
      return;
    }

    const treeId = encounter.guardianTreeId;
    if (!treeId) throw new Error(`Guardian encounter ${encounter.id} is missing its authored Tree ID.`);
    const remaining = encounter.enemies.filter((enemy) => enemy.isAlive).length;
    this.events.push({
      type: "guardian-progress",
      treeId,
      defeated: GUARDIAN_COMPOSITION.length - remaining,
      remaining,
      total: GUARDIAN_COMPOSITION.length,
    });
    if (remaining > 0 || encounter.cleared) return;

    // `cleared` is set before publishing/calling out, making the timer restore
    // idempotent even if downstream UI code drains events more than once.
    encounter.cleared = true;
    this.clearProjectilesForEncounter(encounter.id);
    this.realms.restoreTornRealmDuration(this.wallNow(now));
    this.events.push({ type: "guardian-cleared", treeId });
  }

  private respawnAmbientEncounter(encounter: EnemyEncounter, now: number) {
    const zone = encounter.zone;
    if (encounter.kind !== "AMBIENT" || !zone) {
      throw new Error(`Ambient encounter ${encounter.id} is missing its authored Spawn Zone.`);
    }
    const origins = this.realms.withRealmSurfaceQueries(encounter.realm, () => (
      this.generateAmbientOrigins(zone, encounter.enemies.length)
    ));
    if (!origins) {
      // The authored zone was validated at startup. A later failure is
      // transient occupancy (player or another encounter), so keep the group
      // dead and retry without duplicating enemies or crashing the frame loop.
      encounter.respawnDeadline = now + AMBIENT_ZONE_RESPAWN_RETRY_MS;
      return;
    }
    this.clearProjectilesForEncounter(encounter.id);
    encounter.enemies.forEach((enemy, index) => enemy.respawnAt(origins[index]));
    encounter.centre.copyFrom(zone.centre);
    this.resetEncounterAwareness(encounter, now);
    encounter.cleared = false;
    encounter.respawnDeadline = null;
  }

  private repairNextInvalidPlacement() {
    const encounters = [...this.encounters.values()];
    if (!encounters.length) return;
    const encounter = encounters[this.placementRepairCursor % encounters.length];
    this.placementRepairCursor = (this.placementRepairCursor + 1) % encounters.length;
    // Imported geometry is static and every origin is validated at startup.
    // Auditing one stable encounter per interval preserves recovery from a
    // corrupted placement without producing a burst of hundreds of raycasts.
    if (encounter.enemies.some((enemy) => enemy.isReserved)) return;
    const storedOriginsValid = this.areStoredOriginsValid(encounter);
    const hasInvalidLivingPosition = encounter.enemies.some((enemy) => (
      enemy.isAlive && !this.isLivingEnemyPositionValid(enemy)
    ));
    if (storedOriginsValid && !hasInvalidLivingPosition) return;

    const origins = this.tryRegenerateEncounterOrigins(encounter);
    if (!origins) return;
    encounter.enemies.forEach((enemy, index) => {
      enemy.repairPlacement(origins[index], hasInvalidLivingPosition && enemy.isAlive);
    });
    this.placementRepairWarnings.delete(encounter.id);
  }

  private areStoredOriginsValid(encounter: EnemyEncounter) {
    const minimumSpacing = AMBIENT_GROUP_MEMBER_SPACING * .72;
    for (let index = 0; index < encounter.enemies.length; index += 1) {
      const origin = encounter.enemies[index].origin;
      for (let otherIndex = index + 1; otherIndex < encounter.enemies.length; otherIndex += 1) {
        if (planarDistance(origin, encounter.enemies[otherIndex].origin) < minimumSpacing) return false;
      }
      if (!this.realms.isEnemySpawnPositionClear(origin, encounter.realm, ENEMY_COLLISION_RADIUS)) return false;
      if (encounter.kind === "AMBIENT") {
        if (!encounter.zone
          || !this.realms.isPositionInsideEnemyZone(origin, encounter.zone, ENEMY_COLLISION_RADIUS)) return false;
        continue;
      }
      const tree = this.guardianTreeForEncounter(encounter);
      const distance = planarDistance(origin, tree);
      if (distance < GUARDIAN_RING_MINIMUM_RADIUS - .05
        || distance > GUARDIAN_RING_MAXIMUM_RADIUS + .05) return false;
    }
    return true;
  }

  private isLivingEnemyPositionValid(enemy: EnemyController) {
    const position = enemy.position;
    const landing = this.realms.resolveEnemyLanding(position, enemy.realm, ENEMY_COLLISION_RADIUS);
    return landing !== null
      && !this.realms.isBlockerOccupied(position, enemy.realm, ENEMY_COLLISION_RADIUS)
      && Math.abs(position.y - landing.playerPosition.y) <= .18;
  }

  private tryRegenerateEncounterOrigins(encounter: EnemyEncounter) {
    let origins: Vector3[] | null = null;
    try {
      if (encounter.kind === "AMBIENT") {
        const zone = encounter.zone;
        if (!zone) return null;
        origins = this.realms.withRealmSurfaceQueries(encounter.realm, () => (
          this.generateAmbientOrigins(zone, encounter.enemies.length, encounter.id)
        ));
      } else {
        const tree = this.guardianTreeForEncounter(encounter);
        const treeIndex = this.realms.treeSites.findIndex((candidate) => candidate.name === tree.name);
        origins = this.realms.withRealmSurfaceQueries("TORN", () => (
          this.generateGuardianOrigins(tree, treeIndex, encounter.id)
        ));
      }
    } catch (error) {
      this.warnPlacementRepair(encounter, error);
      return null;
    }
    if (!origins || origins.length !== encounter.enemies.length) {
      this.warnPlacementRepair(encounter, "no safe same-encounter placement is currently available");
      return null;
    }
    return origins;
  }

  private guardianTreeForEncounter(encounter: EnemyEncounter) {
    const treeId = encounter.guardianTreeId;
    const tree = treeId ? this.realms.treeSites.find((candidate) => candidate.name === treeId) : undefined;
    if (!tree) throw new Error(`Guardian encounter ${encounter.id} has no matching authored Ancient Tree.`);
    return tree;
  }

  private warnPlacementRepair(encounter: EnemyEncounter, reason: unknown) {
    if (this.placementRepairWarnings.has(encounter.id)) return;
    this.placementRepairWarnings.add(encounter.id);
    console.warn(
      `Enemy placement repair deferred for ${encounter.id}:`,
      reason instanceof Error ? reason.message : reason,
    );
  }

  private isEnemyPlacementClear(
    position: Vector3,
    realm: RealmName,
    localOrigins: readonly Vector3[],
    ignoredEncounterId?: string,
  ) {
    const minimumSpacing = AMBIENT_GROUP_MEMBER_SPACING * .72;
    if (localOrigins.some((other) => planarDistance(other, position) < minimumSpacing)) return false;
    if (this.realms.realm === realm
      && planarDistance(this.getPlayerPosition(), position) < ENEMY_COLLISION_RADIUS * 2) return false;
    for (const encounter of this.encounters.values()) {
      if (encounter.realm !== realm || encounter.id === ignoredEncounterId) continue;
      if (encounter.enemies.some((enemy) => (
        enemy.isAlive && planarDistance(enemy.position, position) < minimumSpacing
      ))) return false;
    }
    return this.realms.isEnemySpawnPositionClear(position, realm, ENEMY_COLLISION_RADIUS);
  }

  private spawnProjectile(launch: EnemyProjectileLaunch, now: number) {
    this.projectiles.push(new EnemyProjectile(
      this.scene,
      this.realms,
      ++this.projectileSequence,
      launch,
      now,
    ));
  }

  private getRealmEnemies(realm: RealmName) {
    const result: EnemyController[] = [];
    for (const encounter of this.encounters.values()) {
      if (encounter.realm === realm) result.push(...encounter.enemies);
    }
    return result;
  }

  private clearProjectiles() {
    for (const projectile of this.projectiles) projectile.dispose();
    this.projectiles.length = 0;
  }

  private clearProjectilesForEncounter(encounterId: string) {
    for (let index = this.projectiles.length - 1; index >= 0; index -= 1) {
      const projectile = this.projectiles[index];
      if (projectile.source.encounterId !== encounterId) continue;
      projectile.dispose();
      this.projectiles.splice(index, 1);
    }
  }

  private requireEncounter(encounterId: string) {
    const encounter = this.encounters.get(encounterId);
    if (!encounter) throw new Error(`Missing enemy encounter ${encounterId}.`);
    return encounter;
  }

  private requireGuardianEncounter(treeId: string) {
    const encounter = this.guardianEncounters.get(treeId);
    if (!encounter) throw new Error(`Missing guardian encounter for authored ${treeId}.`);
    return encounter;
  }

  private isInsideBounds(
    position: Vector3,
    bounds: { min: Vector3; max: Vector3 },
    margin: number,
  ) {
    return position.x >= bounds.min.x + margin
      && position.x <= bounds.max.x - margin
      && position.z >= bounds.min.z + margin
      && position.z <= bounds.max.z - margin;
  }

  private validateGeneratedEncounters() {
    for (const realm of REALMS) {
      const ambient = [...this.encounters.values()].filter((encounter) => (
        encounter.kind === "AMBIENT" && encounter.realm === realm
      ));
      const zones = this.realms.getEnemySpawnZones(realm);
      if (ambient.length !== zones.length) {
        throw new Error(`Expected ${zones.length} authored ${realm} ambient zones, generated ${ambient.length} encounters.`);
      }
      for (const encounter of ambient) {
        const zone = encounter.zone;
        if (!zone) throw new Error(`Ambient encounter ${encounter.id} is missing its authored Spawn Zone.`);
        const expected = zoneComposition(zone);
        if (expected.length !== encounter.enemies.length
          || expected.some((type, index) => encounter.enemies[index]?.type !== type)) {
          throw new Error(`Ambient encounter ${encounter.id} has an invalid enemy composition.`);
        }
        for (const enemy of encounter.enemies) {
          if (!this.realms.isPositionInsideEnemyZone(enemy.origin, zone, ENEMY_COLLISION_RADIUS)
            || !this.realms.isEnemySpawnPositionClear(enemy.origin, realm, ENEMY_COLLISION_RADIUS)) {
            throw new Error(`Ambient encounter ${encounter.id} has an origin outside its safe authored zone footprint.`);
          }
        }
      }
    }
    if (this.guardianEncounters.size !== this.realms.treeSites.length || this.guardianEncounters.size !== 5) {
      throw new Error(`Expected five authored guardian encounters, generated ${this.guardianEncounters.size}.`);
    }
    for (const encounter of this.guardianEncounters.values()) {
      if (encounter.realm !== "TORN"
        || encounter.enemies.length !== GUARDIAN_COMPOSITION.length
        || GUARDIAN_COMPOSITION.some((type, index) => encounter.enemies[index]?.type !== type)) {
        throw new Error(`Guardian encounter ${encounter.id} has an invalid realm or composition.`);
      }
    }
  }
}

function zoneComposition(zone: EnemySpawnZone): EnemyType[] {
  return [
    ...Array.from({ length: zone.meleeCount }, () => "MELEE" as const),
    ...Array.from({ length: zone.rangedCount }, () => "RANGED" as const),
  ];
}

function stableTextSeed(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash % 997;
}

function halton(index: number, base: number) {
  let value = 0;
  let fraction = 1 / base;
  let remaining = Math.max(1, index);
  while (remaining > 0) {
    value += fraction * (remaining % base);
    remaining = Math.floor(remaining / base);
    fraction /= base;
  }
  return value;
}

function planarDistance(a: { x: number; z: number }, b: { x: number; z: number }) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function planarDistanceSquared(a: { x: number; z: number }, b: { x: number; z: number }) {
  return (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
}

function occupancyCellKey(cellX: number, cellZ: number) {
  return `${cellX}:${cellZ}`;
}

function planarDistanceToSegment(
  point: { x: number; z: number },
  start: { x: number; z: number },
  end: { x: number; z: number },
) {
  const segmentX = end.x - start.x;
  const segmentZ = end.z - start.z;
  const segmentLengthSquared = segmentX * segmentX + segmentZ * segmentZ;
  if (segmentLengthSquared <= .000001) return planarDistance(point, start);
  const projection = Math.max(0, Math.min(1,
    ((point.x - start.x) * segmentX + (point.z - start.z) * segmentZ) / segmentLengthSquared,
  ));
  return Math.hypot(
    point.x - (start.x + segmentX * projection),
    point.z - (start.z + segmentZ * projection),
  );
}

function chainTargetOrder(origin: Vector3, left: EnemyController, right: EnemyController) {
  const distance = planarDistance(origin, left.position) - planarDistance(origin, right.position);
  if (Math.abs(distance) > .001) return distance;
  const leftPriority = left.encounterKind === "GUARDIAN" ? 0 : left.type === "MELEE" ? 1 : 2;
  const rightPriority = right.encounterKind === "GUARDIAN" ? 0 : right.type === "MELEE" ? 1 : 2;
  return leftPriority - rightPriority || left.id.localeCompare(right.id);
}

function positiveModulo(value: number, divisor: number) {
  return (value % divisor + divisor) % divisor;
}

function vectorTuple(position: Vector3): [number, number, number] {
  return [position.x, position.y, position.z];
}
