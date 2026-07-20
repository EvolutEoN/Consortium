import { Color3, HemisphericLight, Ray, Vector3 } from "@babylonjs/core";
import type { AbstractMesh, Scene, TransformNode } from "@babylonjs/core";
import type { MapPoint, RealmName, TreeSite } from "./ForestMap";
import type {
  AncientTreeVisual,
  EnemySpawnZone,
  Level1Registry,
  Level1Statistics,
  MovementSurface,
  WorldBounds,
} from "./Level1Loader";
import { footprintContainsCircle, footprintOverlapsCircle } from "./Level1Loader";
import { RealmAnchor } from "./RealmAnchor";
import { SPLIT_PLATE_COOLDOWN_MS, TORN_REALM_DURATION_MS } from "./RealmTimingConfig";

export type { RealmName } from "./ForestMap";

export type SurfaceHit = {
  kind: MovementSurface;
  point: Vector3;
  authoredObject?: string;
};

export type AbilityLanding = SurfaceHit & {
  playerPosition: Vector3;
};

export class RealmManager {
  readonly anchors: RealmAnchor[];
  private active: RealmName = "MAIN";
  private transitioning = false;
  private shiftCooldownEndsAt = 0;
  private tornRealmEndsAt = 0;
  private collapsePending = false;
  private collapseActive = false;
  private lastMainEntryAnchorIndex: number | null = null;
  private successfulShiftCount = 0;
  private collapseCount = 0;
  private transitionToken = 0;
  private readonly transitionDelays = new Map<number, () => void>();
  private surfaceQueryRealmOverride: RealmName | null = null;
  private disposed = false;
  private readonly light: HemisphericLight;
  private stabilized = false;
  private exitActivated = false;
  private readonly authoredCollisionMeshes: Record<RealmName, AbstractMesh[]>;
  private readonly movementSurfaceMeshes: Record<RealmName, AbstractMesh[]>;

  constructor(private readonly scene: Scene, private readonly level: Level1Registry) {
    this.scene.collisionsEnabled = true;
    this.anchors = level.realms.MAIN.splitPlates.map((plate, index) => new RealmAnchor(
      plate.position,
      `Split Plate ${index + 1}`,
      plate.radius,
    ));
    if (this.anchors.length !== 7) throw new Error(`Expected seven imported Split Plates, found ${this.anchors.length}.`);
    this.authoredCollisionMeshes = {
      MAIN: uniqueMeshes([
        ...level.realms.MAIN.blockerMeshes,
        ...level.realms.MAIN.plateCollisionMeshes,
        ...[...level.ancientTreeVisuals.values()].flatMap((tree) => tree.treeMeshes.MAIN),
      ]),
      TORN: uniqueMeshes([
        ...level.realms.TORN.blockerMeshes,
        ...level.realms.TORN.plateCollisionMeshes,
        ...[...level.ancientTreeVisuals.values()].flatMap((tree) => tree.treeMeshes.TORN),
      ]),
    };
    this.movementSurfaceMeshes = {
      MAIN: uniqueMeshes([
        ...level.realms.MAIN.groundMeshes,
        ...level.realms.MAIN.pathMeshes,
        ...level.realms.MAIN.pitMeshes,
        ...level.realms.MAIN.plateCollisionMeshes,
      ]),
      TORN: uniqueMeshes([
        ...level.realms.TORN.groundMeshes,
        ...level.realms.TORN.pathMeshes,
        ...level.realms.TORN.pitMeshes,
        ...level.realms.TORN.plateCollisionMeshes,
      ]),
    };

    this.light = new HemisphericLight("realm-ambient", new Vector3(.25, 1, .15), scene);
    this.light.intensity = .92;
    this.level.realms.MAIN.root.setEnabled(true);
    this.level.realms.TORN.root.setEnabled(false);
    this.applyAtmosphere();
  }

  get realm() { return this.active; }
  get isTransitioning() { return this.transitioning; }
  get isCollapsing() { return this.collapseActive; }
  get isExitActive() { return this.exitActivated; }
  get statistics(): Level1Statistics { return this.level.statistics; }
  get treeSites() { return this.level.treeSites; }
  get mainSpawnPosition() { return this.level.spawnPosition.clone(); }
  get exitPosition() { return this.level.exitPosition.clone(); }
  get exitBarrierRadius() { return this.level.exitRadius + .65; }
  get anchorAtPlayer() { return (position: Vector3) => this.anchors.some((anchor) => anchor.contains(position)); }

  getRealmRoot(realm: RealmName): TransformNode { return this.level.realms[realm].root; }

  getGroundBounds(realm: RealmName): WorldBounds {
    const bounds = this.level.realms[realm].groundBounds;
    return { min: bounds.min.clone(), max: bounds.max.clone() };
  }

  getEnemySpawnZones(realm: RealmName): readonly EnemySpawnZone[] {
    return this.level.realms[realm].enemySpawnZones;
  }

  isPositionInsideEnemyZone(position: Vector3, zone: EnemySpawnZone, clearanceRadius = 0) {
    return footprintContainsCircle(zone.footprint, position, clearanceRadius);
  }

  /** Exact cached forest-blocker footprint overlap used by teleport and enemy placement. */
  isBlockerOccupied(position: Vector3, realm: RealmName, clearanceRadius = .52) {
    return this.level.realms[realm].blockerFootprints.some((footprint) => (
      footprintOverlapsCircle(footprint, position, clearanceRadius)
    ));
  }

  isEnemySpawnPositionClear(position: Vector3, realm: RealmName, clearanceRadius = .52) {
    const landing = this.resolveSafeLanding(position, realm, clearanceRadius);
    return landing !== null && this.isClearOfPlates(landing.point, realm, clearanceRadius);
  }

  getSplitPlatePositions(realm: RealmName): readonly Vector3[] {
    return this.level.realms[realm].splitPlates.map((plate) => plate.position.clone());
  }

  getSpawnPlatePosition(realm: RealmName) {
    const plate = this.level.realms[realm].spawnPlate;
    if (!plate) throw new Error(`${realm} Realm is missing its required authored Spawn Plate.`);
    return plate.position.clone();
  }

  getExitPlatePosition(realm: RealmName) {
    const plate = this.level.realms[realm].exitPlate;
    if (!plate) throw new Error(`${realm} Realm is missing its required authored Exit Plate.`);
    return plate.position.clone();
  }

  getAncientTreeVisual(treeName: string): AncientTreeVisual {
    const visual = this.level.ancientTreeVisuals.get(treeName);
    if (!visual) throw new Error(`Missing authored Ancient Tree visual for ${treeName}.`);
    return visual;
  }

  getTreeGroundHeight(tree: TreeSite, _realm: RealmName) { return tree.y; }

  setTreeCleansed(treeName: string) {
    this.level.materials.setTreeCleansed(treeName);
  }

  setForestStabilized() {
    if (this.stabilized) return;
    this.stabilized = true;
    this.exitActivated = true;
    this.level.materials.activateExit();
    this.applyAtmosphere();
  }

  update(now: number) {
    this.level.materials.update(now);
    if (this.active === "TORN"
      && this.tornRealmEndsAt > 0
      && now >= this.tornRealmEndsAt
      && !this.transitioning
      && !this.collapseActive) {
      this.collapseActive = true;
      this.collapsePending = true;
      this.collapseCount += 1;
    }
  }

  getShiftCooldownRemainingMs(now = performance.now()) {
    return Math.max(0, this.shiftCooldownEndsAt - now);
  }

  getTornRemainingMs(now = performance.now()) {
    if (this.active !== "TORN" || this.tornRealmEndsAt <= 0) return null;
    return Math.max(0, this.tornRealmEndsAt - now);
  }

  restoreTornRealmDuration(now: number) {
    if (this.disposed || this.active !== "TORN" || this.collapseActive) return false;
    this.tornRealmEndsAt = now + TORN_REALM_DURATION_MS;
    return true;
  }

  canShift(position: Vector3, now = performance.now()) {
    return !this.disposed
      && !this.transitioning
      && !this.collapseActive
      && this.getShiftCooldownRemainingMs(now) <= 0
      && this.findAnchorIndex(position) !== null;
  }

  takeTornCollapseEvent() {
    const pending = this.collapsePending;
    this.collapsePending = false;
    return pending;
  }

  completeTornCollapse() {
    if (!this.collapseActive) return this.level.spawnPosition.clone();
    this.level.realms.TORN.root.setEnabled(false);
    this.active = "MAIN";
    this.level.realms.MAIN.root.setEnabled(true);
    this.tornRealmEndsAt = 0;
    this.transitioning = false;
    this.collapsePending = false;
    this.applyAtmosphere();
    const respawn = this.resolveCollapseRespawn();
    this.collapseActive = false;
    return respawn;
  }

  returnToMainAfterPlayerDeath() {
    if (this.disposed) throw new Error("Cannot return to Main after RealmManager disposal.");
    this.transitionToken += 1;
    for (const [timer, resolve] of this.transitionDelays) {
      window.clearTimeout(timer);
      resolve();
    }
    this.transitionDelays.clear();
    this.transitioning = false;
    this.collapsePending = false;
    this.collapseActive = false;
    this.tornRealmEndsAt = 0;
    this.level.realms.TORN.root.setEnabled(false);
    this.active = "MAIN";
    this.level.realms.MAIN.root.setEnabled(true);
    this.applyAtmosphere();
    return this.mainSpawnPosition;
  }

  stopTimersForLevelComplete() {
    this.shiftCooldownEndsAt = 0;
    this.tornRealmEndsAt = 0;
    this.collapsePending = false;
    this.collapseActive = false;
  }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0) return;
    if (this.shiftCooldownEndsAt > 0) this.shiftCooldownEndsAt += pausedMilliseconds;
    if (this.tornRealmEndsAt > 0) this.tornRealmEndsAt += pausedMilliseconds;
  }

  debugLine(now = performance.now()) {
    const cooldown = this.getShiftCooldownRemainingMs(now);
    const torn = this.getTornRemainingMs(now);
    const plate = this.lastMainEntryAnchorIndex === null ? "fallback" : `${this.lastMainEntryAnchorIndex + 1}`;
    return `Realm timing: shift cooldown ${seconds(cooldown)} deadline ${this.shiftCooldownEndsAt.toFixed(0)} successes ${this.successfulShiftCount} | Torn ${torn === null ? "hidden" : seconds(torn)} deadline ${this.tornRealmEndsAt.toFixed(0)} | collapse ${this.collapseActive} count ${this.collapseCount} respawn plate ${plate}`;
  }

  /**
   * Runs synchronous surface work against one realm without changing active
   * roots or timers. Babylon predicates can inspect disabled imported meshes,
   * so startup encounter placement does not need to flash the inactive realm.
   */
  withRealmSurfaceQueries<T>(realm: RealmName, callback: () => T): T {
    if (this.disposed) throw new Error("Cannot query realm surfaces after RealmManager disposal.");
    const previous = this.surfaceQueryRealmOverride;
    this.surfaceQueryRealmOverride = realm;
    try {
      return callback();
    } finally {
      this.surfaceQueryRealmOverride = previous;
    }
  }

  getSurfaceBelow(position: Vector3): SurfaceHit | null {
    return this.getSurfaceBelowInRealm(position, this.surfaceQueryRealmOverride ?? this.active);
  }

  getSurfaceBelowInRealm(position: Vector3, realm: RealmName): SurfaceHit | null {
    return this.withRealmSurfaceQueries(realm, () => this.pickSurfaceBelow(position, realm));
  }

  getPitSurfaceBelowInRealm(position: Vector3, realm: RealmName): Vector3 | null {
    const origin = new Vector3(position.x, Math.max(position.y + 80, 80), position.z);
    const ray = new Ray(origin, Vector3.Down(), 280);
    let nearestPoint: Vector3 | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const mesh of this.level.realms[realm].pitMeshes) {
      const hit = ray.intersectsMesh(mesh, false);
      if (!hit.hit || !hit.pickedPoint || hit.distance >= nearestDistance) continue;
      nearestPoint = hit.pickedPoint.clone();
      nearestDistance = hit.distance;
    }
    return nearestPoint;
  }

  private pickSurfaceBelow(position: Vector3, realm: RealmName): SurfaceHit | null {
    const origin = new Vector3(position.x, Math.max(position.y + 80, 80), position.z);
    const ray = new Ray(origin, Vector3.Down(), 280);
    let nearestMesh: AbstractMesh | null = null;
    let nearestPoint: Vector3 | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const mesh of this.movementSurfaceMeshes[realm]) {
      const hit = ray.intersectsMesh(mesh, false);
      if (!hit.hit || !hit.pickedPoint || hit.distance >= nearestDistance) continue;
      nearestMesh = mesh;
      nearestPoint = hit.pickedPoint.clone();
      nearestDistance = hit.distance;
    }
    if (!nearestMesh || !nearestPoint) return null;
    const metadata = nearestMesh.metadata as { movementSurface?: MovementSurface; authoredObject?: string } | undefined;
    if (metadata?.movementSurface !== "ground"
      && metadata?.movementSurface !== "path"
      && metadata?.movementSurface !== "pit"
      && metadata?.movementSurface !== "plate") return null;
    return { kind: metadata.movementSurface, point: nearestPoint, authoredObject: metadata.authoredObject };
  }

  getGroundHeight(position: MapPoint) {
    const currentY = "y" in position && typeof position.y === "number" ? position.y : 0;
    return this.getSurfaceBelow(new Vector3(position.x, currentY, position.z))?.point.y ?? currentY;
  }

  resolveAbilityLanding(position: Vector3): AbilityLanding | null {
    if (this.isInsideLockedExitBarrier(position)) return null;
    return this.resolveSafeLanding(position, this.surfaceQueryRealmOverride ?? this.active, .52);
  }

  isInsideLockedExitBarrier(position: Vector3) {
    return this.active === "MAIN"
      && !this.exitActivated
      && planarDistanceSquared(position, this.level.exitPosition) <= this.exitBarrierRadius ** 2;
  }

  resolveSafePlayerPosition(position: Vector3) {
    const landing = this.resolveAbilityLanding(position);
    return landing?.playerPosition ?? null;
  }

  resolveEnemyLanding(position: Vector3, realm: RealmName, clearanceRadius = .52): AbilityLanding | null {
    return this.resolveSafeLanding(position, realm, clearanceRadius);
  }

  hasClearCollisionLine(from: Vector3, to: Vector3, realm: RealmName) {
    const direction = to.subtract(from);
    const distance = direction.length();
    if (distance <= .12) return true;
    direction.scaleInPlace(1 / distance);
    const origin = from.add(direction.scale(.06));
    const ray = new Ray(origin, direction, Math.max(0, distance - .12));
    return !this.authoredCollisionMeshes[realm].some((mesh) => ray.intersectsMesh(mesh, false).hit);
  }

  private resolveSafeLanding(position: Vector3, realm: RealmName, clearanceRadius: number): AbilityLanding | null {
    return this.withRealmSurfaceQueries(realm, () => {
      const surface = this.pickSurfaceBelow(position, realm);
      if (!surface || surface.kind === "pit") return null;
      const bounds = this.level.realms[realm].groundBounds;
      const edgeMargin = Math.max(.01, clearanceRadius);
      if (surface.point.x < bounds.min.x + edgeMargin || surface.point.x > bounds.max.x - edgeMargin
        || surface.point.z < bounds.min.z + edgeMargin || surface.point.z > bounds.max.z - edgeMargin) return null;
      if (!this.isClearOfTrees(surface.point, realm, clearanceRadius)
        || this.isBlockerOccupied(surface.point, realm, clearanceRadius)) return null;
      return {
        kind: surface.kind,
        point: surface.point,
        playerPosition: surface.point.add(new Vector3(0, .97, 0)),
      };
    });
  }

  getNearestTree(position: MapPoint) {
    const nearest = nearestNamedPoint(position, this.level.treeSites);
    return `${nearest.name} — ${nearest.region}`;
  }

  getNearestPlate(position: MapPoint) {
    return nearestNamedPoint(position, this.anchors.map((anchor) => ({
      x: anchor.position.x,
      z: anchor.position.z,
      name: anchor.displayName,
    }))).name;
  }

  isAtExit(position: Vector3) {
    const exit = this.level.exitPosition;
    return planarDistanceSquared(position, exit) <= this.level.exitRadius ** 2;
  }

  getValidationAnchor(index: number) {
    const anchor = this.anchors[index % this.anchors.length];
    return anchor.position.add(new Vector3(0, .97, 0));
  }

  getValidationTree(index: number) {
    const site = this.level.treeSites[index % this.level.treeSites.length];
    const centre = new Vector3(site.x, site.y, site.z);
    const cameraFacing = new Vector3(.62, 0, -.78).normalize();
    let pathPoint: Vector3 | null = null;
    for (let radius = 4.5; radius <= 8.25 && !pathPoint; radius += .5) {
      const candidate = centre.add(cameraFacing.scale(radius));
      const hit = this.getSurfaceBelow(candidate);
      if (hit?.kind === "path") pathPoint = hit.point;
    }
    pathPoint ??= this.findNearbySurface(centre, "path", 8.25, 4.5);
    if (!pathPoint) throw new Error(`No imported path point is within interaction range of ${site.name}.`);
    return pathPoint.add(new Vector3(0, .97, 0));
  }

  getValidationExit() {
    return this.level.exitPosition.add(new Vector3(0, .97, 0));
  }

  getValidationPit() {
    const meshes = this.level.realms[this.active].pitMeshes;
    for (const mesh of meshes) {
      mesh.computeWorldMatrix(true);
      const box = mesh.getBoundingInfo().boundingBox;
      const min = box.minimumWorld;
      const max = box.maximumWorld;
      for (let xStep = 1; xStep < 10; xStep += 1) {
        for (let zStep = 1; zStep < 10; zStep += 1) {
          const candidate = new Vector3(
            min.x + (max.x - min.x) * xStep / 10,
            max.y + 2,
            min.z + (max.z - min.z) * zStep / 10,
          );
          const hit = this.getSurfaceBelow(candidate);
          if (hit?.kind === "pit") return hit.point.add(new Vector3(0, .97, 0));
        }
      }
    }
    throw new Error("No valid point was found on the imported pit surface.");
  }

  async tryShift(position: Vector3) {
    const requestedAt = performance.now();
    const anchorIndex = this.findAnchorIndex(position);
    if (anchorIndex === null || !this.canShift(position, requestedAt)) return false;
    const originRealm = this.active;
    const token = ++this.transitionToken;
    this.transitioning = true;
    await this.waitForTransition(320);
    if (this.disposed || token !== this.transitionToken) return false;
    this.level.realms[this.active].root.setEnabled(false);
    this.active = this.active === "MAIN" ? "TORN" : "MAIN";
    this.level.realms[this.active].root.setEnabled(true);
    const surface = this.getSurfaceBelow(position);
    if (surface) position.y = surface.point.y + .97;
    this.applyAtmosphere();
    await this.waitForTransition(320);
    if (this.disposed || token !== this.transitionToken) return false;
    const completedAt = performance.now();
    this.transitioning = false;
    this.shiftCooldownEndsAt = completedAt + SPLIT_PLATE_COOLDOWN_MS * (this.active === "TORN" ? .5 : 1);
    this.successfulShiftCount += 1;
    if (this.active === "TORN") {
      this.tornRealmEndsAt = completedAt + TORN_REALM_DURATION_MS;
      if (originRealm === "MAIN") this.lastMainEntryAnchorIndex = anchorIndex;
    } else {
      this.tornRealmEndsAt = 0;
    }
    return true;
  }

  dispose() {
    this.disposed = true;
    this.transitionToken += 1;
    for (const [timer, resolve] of this.transitionDelays) {
      window.clearTimeout(timer);
      resolve();
    }
    this.transitionDelays.clear();
    this.transitioning = false;
    this.stopTimersForLevelComplete();
    this.light.dispose();
  }

  private findNearbySurface(centre: Vector3, kind: MovementSurface, maximumRadius: number, minimumRadius = 0) {
    for (let radius = minimumRadius; radius <= maximumRadius; radius += .55) {
      const sampleCount = radius === 0 ? 1 : 32;
      for (let index = 0; index < sampleCount; index += 1) {
        const angle = index / sampleCount * Math.PI * 2;
        const candidate = new Vector3(
          centre.x + Math.cos(angle) * radius,
          centre.y + 2,
          centre.z + Math.sin(angle) * radius,
        );
        const hit = this.getSurfaceBelow(candidate);
        if (hit?.kind === kind) return hit.point;
      }
    }
    return null;
  }

  private waitForTransition(milliseconds: number) {
    return new Promise<void>((resolve) => {
      const timer = window.setTimeout(() => {
        this.transitionDelays.delete(timer);
        resolve();
      }, milliseconds);
      this.transitionDelays.set(timer, resolve);
    });
  }

  private findAnchorIndex(position: Vector3) {
    const index = this.anchors.findIndex((anchor) => anchor.contains(position));
    return index < 0 ? null : index;
  }

  private resolveCollapseRespawn() {
    if (this.lastMainEntryAnchorIndex !== null) {
      const anchor = this.anchors[this.lastMainEntryAnchorIndex];
      const surface = this.getSurfaceBelow(anchor.position.add(new Vector3(0, 3, 0)));
      if (surface?.kind === "path" && this.isClearOfTrees(surface.point, "MAIN")) {
        return surface.point.add(new Vector3(0, .97, 0));
      }
    }
    return this.level.spawnPosition.clone();
  }

  private isClearOfTrees(position: Vector3, realm: RealmName, clearanceRadius = .52) {
    for (const tree of this.level.treeSites) {
      const clearance = tree.trunkWidth / 2 + clearanceRadius + .2;
      if (planarDistanceSquared(position, tree) < clearance ** 2) return false;
    }
    for (const tree of this.level.occlusion.smallTrees[realm].proxies) {
      const clearance = .4 * Math.max(tree.widthFactor, tree.depthFactor) + clearanceRadius + .1;
      if (planarDistanceSquared(position, tree.position) < clearance ** 2) return false;
    }
    return true;
  }

  private isClearOfPlates(position: Vector3, realm: RealmName, clearanceRadius: number) {
    const realmRegistry = this.level.realms[realm];
    const plates = [
      ...realmRegistry.splitPlates,
      ...(realmRegistry.spawnPlate ? [realmRegistry.spawnPlate] : []),
      ...(realmRegistry.exitPlate ? [realmRegistry.exitPlate] : []),
    ];
    return plates.every((plate) => (
      planarDistanceSquared(position, plate.position) >= (plate.radius + clearanceRadius) ** 2
    ));
  }

  private applyAtmosphere() {
    const planarDiagonal = Math.hypot(
      this.level.statistics.overallDimensions.x,
      this.level.statistics.overallDimensions.z,
    );
    if (this.active === "MAIN") {
      this.scene.clearColor.set(.035, .075, .055, 1);
      this.scene.fogColor = new Color3(.06, .115, .085);
      this.scene.fogDensity = Math.min(.0034, 1.08 / planarDiagonal);
      this.light.diffuse = this.stabilized ? new Color3(.68, 1, .84) : new Color3(1, .88, .68);
      this.light.groundColor = new Color3(.12, .18, .11);
      this.light.intensity = this.stabilized ? 1.12 : .92;
    } else {
      this.scene.clearColor.set(.055, .012, .09, 1);
      this.scene.fogColor = new Color3(.085, .018, .13);
      this.scene.fogDensity = Math.min(.0085, 2.72 / planarDiagonal);
      this.light.diffuse = this.stabilized ? new Color3(.5, .92, .75) : new Color3(.55, .32, .95);
      this.light.groundColor = new Color3(.12, .025, .18);
      this.light.intensity = this.stabilized ? 1.05 : .92;
    }
    this.scene.fogMode = 2;
  }
}

function planarDistanceSquared(a: MapPoint, b: MapPoint) {
  return (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
}

function uniqueMeshes(meshes: readonly AbstractMesh[]) {
  return [...new Map(meshes.map((mesh) => [mesh.uniqueId, mesh])).values()];
}

function nearestNamedPoint<T extends MapPoint & { name: string }>(position: MapPoint, points: T[]) {
  if (!points.length) throw new Error("No authored Level 1 reference points are registered.");
  return points.reduce((nearest, candidate) => (
    planarDistanceSquared(position, candidate) < planarDistanceSquared(position, nearest) ? candidate : nearest
  ));
}

function seconds(milliseconds: number) {
  return `${(Math.ceil(Math.max(0, milliseconds) / 100) / 10).toFixed(1)}s`;
}
