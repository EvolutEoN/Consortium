import { Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { DifficultySettings } from "./DifficultyConfig";
import {
  AMBIENT_GROUP_MEMBER_SPACING,
  AMBIENT_GROUP_MINIMUM_SEPARATION,
  AMBIENT_GROUP_PLATE_CLEARANCE,
  AMBIENT_GROUP_PLAYER_CLEARANCE,
  AMBIENT_GROUP_SIZES,
  AMBIENT_GROUP_TREE_CLEARANCE,
  AMBIENT_GROUPS_PER_REALM,
  AMBIENT_SPAWN_ATTEMPTS,
  GROUP_COMPOSITION,
  GUARDIAN_COMPOSITION,
  GUARDIAN_RING_MAXIMUM_RADIUS,
  GUARDIAN_RING_MINIMUM_RADIUS,
} from "./EnemyConfig";
import type { EnemyType } from "./EnemyConfig";
import type { RealmName, TreeSite } from "./ForestMap";
import type { RealmManager } from "./RealmManager";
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
};

type EnemyEncounter = {
  id: string;
  kind: EnemyEncounterKind;
  realm: RealmName;
  guardianTreeId?: string;
  centre: Vector3;
  enemies: EnemyController[];
  alerted: boolean;
  cleared: boolean;
};

const REALMS: readonly RealmName[] = ["MAIN", "TORN"];
const GUARDIAN_PLACEMENT_ATTEMPTS = 180;
const GUARDIAN_MEMBER_ATTEMPTS = 10;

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

  constructor(
    private readonly scene: Scene,
    private readonly realms: RealmManager,
    private readonly difficulty: DifficultySettings,
    private readonly player: PlayerDamageTarget,
    private readonly getPlayerPosition: () => Vector3,
  ) {
    try {
      // Guardian positions are authored-tree constrained, so reserve them first.
      // Torn ambient groups can then enforce the same inter-encounter clearance
      // without making a required guardian ring depend on random spawn order.
      this.realms.withRealmSurfaceQueries("TORN", () => this.createGuardianEncounters());
      for (const realm of REALMS) {
        this.realms.withRealmSurfaceQueries(realm, () => this.createAmbientEncounters(realm));
      }
      this.validateGeneratedEncounters();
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

  getChainCandidates(origin: Vector3, maximumRange: number) {
    return this.getRealmEnemies(this.realms.realm)
      .filter((enemy) => enemy.isAlive && !enemy.isReserved)
      .filter((enemy) => planarDistance(origin, enemy.position) <= maximumRange)
      .sort((left, right) => chainTargetOrder(origin, left, right));
  }

  isEnemyBodyBlocking(position: Vector3, ignoredEnemyId?: string) {
    return this.getRealmEnemies(this.realms.realm).some((enemy) => (
      enemy.isAlive && enemy.id !== ignoredEnemyId && planarDistance(position, enemy.position) < .86
    ));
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
    const enemy = this.enemyById.get(id);
    if (!enemy || !enemy.isAlive || !enemy.isReservedBy(token) || enemy.realm !== this.realms.realm) return null;
    const result = enemy.takeDamage(enemy.maxHealth, now);
    if (!result) return null;
    const encounter = this.requireEncounter(result.encounterId);
    encounter.alerted = true;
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
    const activeRealm = this.realms.realm;
    const playerPosition = this.getPlayerPosition().clone();

    for (const encounter of this.encounters.values()) {
      if (encounter.realm !== activeRealm) continue;
      const alive = encounter.enemies.filter((enemy) => enemy.isAlive);
      if (!this.player.isDead
        && !encounter.cleared
        && !encounter.alerted
        && alive.some((enemy) => enemy.detectsPlayer(playerPosition))) {
        encounter.alerted = true;
      }
      const withinLeash = !this.player.isDead
        && !encounter.cleared
        && alive.some((enemy) => enemy.isWithinDisengagement(playerPosition));
      const groupEngaged = encounter.alerted && withinLeash;
      // Dead enemies remain in their stable encounter registry. Updating them
      // until their short dissolve finishes avoids a per-frame scene scan and
      // keeps guardian completion independent from visual cleanup timing.
      for (const enemy of encounter.enemies) {
        const result = enemy.update(deltaSeconds, now, groupEngaged, playerPosition, this.player);
        if (result.projectile) this.spawnProjectile(result.projectile, now);
      }
      if (encounter.alerted && !withinLeash && alive.every((enemy) => enemy.isAtOrigin)) {
        encounter.alerted = false;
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
      encounter.alerted = true;
      this.events.push({ type: "enemy-hit", hit: result });
      if (result.killed) this.registerKill(encounter, result, now);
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

  takeEvents() {
    const pending = [...this.events];
    this.events.length = 0;
    return pending;
  }

  resetAmbientEnemiesAfterEasyDeath() {
    this.clearProjectiles();
    for (const encounter of this.encounters.values()) {
      if (encounter.kind !== "AMBIENT") continue;
      encounter.alerted = false;
      for (const enemy of encounter.enemies) enemy.resetToOrigin();
    }
  }

  onPlayerDeath() {
    this.clearProjectiles();
    for (const encounter of this.encounters.values()) encounter.alerted = false;
    for (const enemy of this.enemyById.values()) enemy.stopCombat();
  }

  onRealmChanged() {
    this.clearProjectiles();
    this.setChainHighlights(new Set());
  }

  onLevelComplete() {
    this.levelComplete = true;
    this.clearProjectiles();
    for (const enemy of this.enemyById.values()) enemy.stopCombat();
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
    this.events.length = 0;
  }

  private createAmbientEncounters(realm: RealmName) {
    const existingCentres = [...this.encounters.values()]
      .filter((encounter) => encounter.realm === realm)
      .map((encounter) => encounter.centre.clone());
    for (let groupIndex = 0; groupIndex < AMBIENT_GROUPS_PER_REALM; groupIndex += 1) {
      const size = AMBIENT_GROUP_SIZES[Math.floor(Math.random() * AMBIENT_GROUP_SIZES.length)];
      const composition = GROUP_COMPOSITION[size];
      let generated: { centre: Vector3; origins: Vector3[] } | null = null;
      for (let attempt = 0; attempt < AMBIENT_SPAWN_ATTEMPTS; attempt += 1) {
        generated = this.tryGenerateAmbientGroup(realm, composition.length, existingCentres);
        if (generated) break;
      }
      if (!generated) {
        throw new Error(
          `Enemy encounter generation failed: could not place ambient ${realm} group ${groupIndex + 1} after ${AMBIENT_SPAWN_ATTEMPTS} attempts.`,
        );
      }
      const encounter = this.createEncounter(
        `ambient-${realm.toLowerCase()}-${groupIndex + 1}`,
        "AMBIENT",
        realm,
        composition,
        generated.origins,
        generated.centre,
      );
      this.encounters.set(encounter.id, encounter);
      existingCentres.push(generated.centre.clone());
    }
  }

  private tryGenerateAmbientGroup(realm: RealmName, count: number, existingCentres: Vector3[]) {
    const bounds = this.realms.getGroundBounds(realm);
    const edgeMargin = AMBIENT_GROUP_MEMBER_SPACING * 1.5;
    const width = bounds.max.x - bounds.min.x - edgeMargin * 2;
    const depth = bounds.max.z - bounds.min.z - edgeMargin * 2;
    if (width <= 0 || depth <= 0) return null;
    const centre = new Vector3(
      bounds.min.x + edgeMargin + Math.random() * width,
      bounds.max.y + 4,
      bounds.min.z + edgeMargin + Math.random() * depth,
    );
    if (!this.isAmbientPositionClear(centre, existingCentres)) return null;

    const rotation = Math.random() * Math.PI * 2;
    const offsets = formationOffsets(count, rotation);
    const origins: Vector3[] = [];
    for (const offset of offsets) {
      const candidate = centre.add(offset);
      const landing = this.realms.resolveEnemyLanding(candidate, realm);
      if (!landing || landing.kind !== "ground" && landing.kind !== "path") return null;
      const position = landing.playerPosition;
      if (!this.isInsideBounds(position, bounds, .55)
        || !this.isAmbientPositionClear(position, existingCentres)
        || origins.some((other) => planarDistance(other, position) < AMBIENT_GROUP_MEMBER_SPACING * .72)) {
        return null;
      }
      origins.push(position.clone());
    }
    const resolvedCentre = averagePosition(origins);
    if (existingCentres.some((other) => planarDistance(other, resolvedCentre) < AMBIENT_GROUP_MINIMUM_SEPARATION)) {
      return null;
    }
    return { centre: resolvedCentre, origins };
  }

  private isAmbientPositionClear(position: Vector3, existingCentres: Vector3[]) {
    if (planarDistance(position, this.realms.mainSpawnPosition) < AMBIENT_GROUP_PLAYER_CLEARANCE) return false;
    if (planarDistance(position, this.realms.getExitPlatePosition("MAIN")) < AMBIENT_GROUP_PLATE_CLEARANCE) return false;
    if (this.realms.anchors.some((anchor) => (
      planarDistance(position, anchor.position) < Math.max(AMBIENT_GROUP_PLATE_CLEARANCE, anchor.radius + 2)
    ))) return false;
    if (this.realms.treeSites.some((tree) => (
      planarDistance(position, tree) < Math.max(AMBIENT_GROUP_TREE_CLEARANCE, tree.trunkWidth * .5 + 2)
    ))) return false;
    return !existingCentres.some((other) => (
      planarDistance(position, other) < AMBIENT_GROUP_MINIMUM_SEPARATION - AMBIENT_GROUP_MEMBER_SPACING
    ));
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

  private generateGuardianOrigins(tree: TreeSite, treeIndex: number) {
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
          const landing = this.realms.resolveEnemyLanding(candidate, "TORN");
          if (!landing || landing.kind === "pit") continue;
          const position = landing.playerPosition;
          const treeClearance = Math.max(GUARDIAN_RING_MINIMUM_RADIUS - .6, tree.trunkWidth * .5 + 1.35);
          if (!this.isInsideBounds(position, bounds, .5)
            || planarDistance(position, tree) < treeClearance
            || origins.some((other) => planarDistance(other, position) < AMBIENT_GROUP_MEMBER_SPACING * .72)) {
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
      cleared: false,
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
      });
      this.enemyById.set(enemy.id, enemy);
      return enemy;
    });
    return encounter;
  }

  private registerKill(encounter: EnemyEncounter, hit: EnemyHitResult, now: number) {
    this.kills += 1;
    this.events.push({ type: "enemy-killed", hit, totalKills: this.kills });
    if (encounter.kind !== "GUARDIAN") return;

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
    this.realms.restoreTornRealmDuration(now);
    this.events.push({ type: "guardian-cleared", treeId });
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
      if (ambient.length !== AMBIENT_GROUPS_PER_REALM) {
        throw new Error(`Expected ${AMBIENT_GROUPS_PER_REALM} ${realm} ambient groups, generated ${ambient.length}.`);
      }
      for (const encounter of ambient) {
        const size = encounter.enemies.length as (typeof AMBIENT_GROUP_SIZES)[number];
        const expected = GROUP_COMPOSITION[size];
        if (!expected || expected.some((type, index) => encounter.enemies[index]?.type !== type)) {
          throw new Error(`Ambient encounter ${encounter.id} has an invalid enemy composition.`);
        }
        for (const other of this.encounters.values()) {
          if (other.id === encounter.id || other.realm !== realm) continue;
          if (planarDistance(encounter.centre, other.centre) < AMBIENT_GROUP_MINIMUM_SEPARATION) {
            throw new Error(`Ambient encounter ${encounter.id} is too close to ${other.id}.`);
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

function formationOffsets(count: number, rotation: number) {
  if (count < 2) return [Vector3.Zero()];
  const radius = Math.max(AMBIENT_GROUP_MEMBER_SPACING * .72, AMBIENT_GROUP_MEMBER_SPACING / (2 * Math.sin(Math.PI / count)));
  return Array.from({ length: count }, (_, index) => {
    const angle = rotation + index / count * Math.PI * 2;
    return new Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
  });
}

function averagePosition(positions: Vector3[]) {
  const result = Vector3.Zero();
  for (const position of positions) result.addInPlace(position);
  return result.scale(1 / Math.max(1, positions.length));
}

function planarDistance(a: { x: number; z: number }, b: { x: number; z: number }) {
  return Math.hypot(a.x - b.x, a.z - b.z);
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
