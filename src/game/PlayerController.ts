import { Color3, Mesh, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { RealmName } from "./ForestMap";
import type { MovementSurface } from "./Level1Loader";
import { LEVEL_NORTH_VECTOR } from "./Level1Config";
import {
  movementSpeedForRealm,
  PLAYER_MAX_SPAWN_PLATE_STEP_HEIGHT,
  PLAYER_MAX_STEP_HEIGHT,
} from "./MovementConfig";
import { PlayerVisualController } from "./PlayerVisualController";
import type { PlayerAttackAnimation } from "./PlayerVisualController";
import type { RealmManager } from "./RealmManager";

const PLAYER_PIT_COMMIT_DISTANCE = 1.45;

export class PlayerController {
  readonly mesh: Mesh;
  private readonly collisionMaterial: StandardMaterial;
  private readonly markerMaterial: StandardMaterial;
  private readonly visual: PlayerVisualController;
  private activeMoveSpeed = movementSpeedForRealm("MAIN");
  private destination: Vector3 | null = null;
  private destinationSurface: MovementSurface | null = null;
  private readonly marker: Mesh;
  private falling = false;
  private fallElapsed = 0;
  private fallEventPending = false;
  private permanentlyLocked = false;
  private realmCollapseLocked = false;
  private combatLocked = false;
  private abilityLocked = false;
  private blockedFor = 0;
  private movingThisFrame = false;
  private lastVisualUpdateAt = performance.now();
  private disposed = false;
  private resolveEnemySoftCollision: (before: Vector3, proposed: Vector3) => Vector3 = (_before, proposed) => proposed;

  constructor(scene: Scene, spawnPosition: Vector3) {
    this.mesh = MeshBuilder.CreateCapsule("player", { height: 1.8, radius: .48 }, scene);
    this.mesh.position.copyFrom(spawnPosition);
    this.mesh.rotation.y = Math.atan2(LEVEL_NORTH_VECTOR.x, LEVEL_NORTH_VECTOR.z);
    this.mesh.renderingGroupId = 2;
    this.mesh.isPickable = false;
    this.mesh.checkCollisions = true;
    this.mesh.ellipsoid.set(.46, .9, .46);
    this.mesh.ellipsoidOffset.set(0, 0, 0);

    // Keep the capsule active as the single collision body while presenting the
    // procedural prince through a non-pickable child hierarchy.
    this.collisionMaterial = new StandardMaterial("player-collision-material", scene);
    this.collisionMaterial.alpha = 0;
    this.collisionMaterial.disableLighting = true;
    this.collisionMaterial.disableDepthWrite = true;
    this.mesh.material = this.collisionMaterial;
    this.visual = new PlayerVisualController(scene, this.mesh);

    this.marker = MeshBuilder.CreateTorus("destination-marker", { diameter: .8, thickness: .06 }, scene);
    this.marker.renderingGroupId = 2;
    this.marker.setEnabled(false);
    this.marker.isPickable = false;
    this.markerMaterial = new StandardMaterial("destination-material", scene);
    this.markerMaterial.emissiveColor = new Color3(.35, 1, .65);
    this.marker.material = this.markerMaterial;
  }

  get position() { return this.mesh.position; }
  get currentDestination() { return this.destination; }
  get canAcceptInput() {
    return !this.falling && !this.permanentlyLocked && !this.realmCollapseLocked && !this.combatLocked && !this.abilityLocked;
  }
  get isFalling() { return this.falling; }
  get isRealmCollapseLocked() { return this.realmCollapseLocked; }
  get isCombatLocked() { return this.combatLocked; }
  get moveSpeed() { return this.activeMoveSpeed; }
  get maxStepHeight() { return PLAYER_MAX_STEP_HEIGHT; }
  get yaw() { return this.mesh.rotation.y; }

  setMovementProfile(realm: RealmName) {
    this.activeMoveSpeed = movementSpeedForRealm(realm);
  }

  faceTowards(point: Vector3) {
    const dx = point.x - this.mesh.position.x;
    const dz = point.z - this.mesh.position.z;
    if (dx * dx + dz * dz <= .0001) return false;
    this.mesh.rotation.y = Math.atan2(dx, dz);
    return true;
  }

  playAttackAnimation(kind: PlayerAttackAnimation, now = performance.now()) {
    this.visual.playAttackAnimation(kind, now);
  }

  playHitVisual(now = performance.now()) {
    this.visual.playHitVisual(now);
  }

  setKillStreakTier(tier: number, now = performance.now()) {
    this.visual.setKillStreakTier(tier, now);
  }

  setDestination(surfacePoint: Vector3, surfaceKind: MovementSurface) {
    if (!this.canAcceptInput) return false;
    const destination = surfacePoint.add(new Vector3(0, .97, 0));
    if (planarDistanceSquared(destination, this.mesh.position) < .12) return false;
    this.destination = destination;
    this.destinationSurface = surfaceKind;
    this.marker.position.set(surfacePoint.x, surfacePoint.y + .05, surfacePoint.z);
    this.marker.setEnabled(true);
    this.blockedFor = 0;
    return true;
  }

  stop() {
    this.destination = null;
    this.destinationSurface = null;
    this.marker.setEnabled(false);
    this.blockedFor = 0;
    this.movingThisFrame = false;
  }

  blinkToSurface(surfacePoint: Vector3) {
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.mesh.setEnabled(true);
    this.mesh.scaling.setAll(1);
    this.mesh.position.set(surfacePoint.x, surfacePoint.y + .97, surfacePoint.z);
  }

  playBlinkVisual(now: number) {
    this.visual.playBlinkVisual(now);
  }

  setExecutionVisual(active: boolean) {
    this.visual.setExecutionVisual(active);
  }

  setAbilityLocked(locked: boolean) {
    this.abilityLocked = locked;
    if (locked) this.stop();
  }

  setEnemySoftCollisionResolver(resolver: (before: Vector3, proposed: Vector3) => Vector3) {
    this.resolveEnemySoftCollision = resolver;
  }

  moveForAbility(surfacePoint: Vector3) {
    if (this.combatLocked || this.realmCollapseLocked || this.falling) return false;
    this.mesh.position.set(surfacePoint.x, surfacePoint.y + .97, surfacePoint.z);
    return true;
  }

  updateAbilityVisuals(now: number) {
    const deltaSeconds = Math.min(Math.max(0, now - this.lastVisualUpdateAt) / 1000, .05);
    this.lastVisualUpdateAt = now;
    this.visual.update(now, deltaSeconds, this.movingThisFrame && !this.falling && !this.combatLocked);
  }

  applyHistoricalPose(position: Vector3, yaw: number) {
    if (this.combatLocked || this.realmCollapseLocked) return;
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.mesh.setEnabled(true);
    this.mesh.scaling.setAll(1);
    this.mesh.position.copyFrom(position);
    this.mesh.rotation.y = yaw;
  }

  lockControls() {
    this.permanentlyLocked = true;
    this.stop();
  }

  beginRealmCollapseDeath() {
    this.realmCollapseLocked = true;
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.fallEventPending = false;
    this.mesh.setEnabled(false);
  }

  respawnAfterRealmCollapse(position: Vector3) {
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.fallEventPending = false;
    this.mesh.setEnabled(false);
    this.mesh.scaling.setAll(1);
    this.mesh.position.copyFrom(position);
    this.mesh.rotation.x = 0;
    this.mesh.rotation.z = 0;
    this.mesh.setEnabled(true);
    this.realmCollapseLocked = false;
    this.combatLocked = false;
    this.abilityLocked = false;
    this.visual.resetAfterRespawn();
  }

  beginCombatDeath(preserveExistingFall: boolean) {
    if (this.combatLocked) return;
    const preserveFall = preserveExistingFall && this.falling;
    this.combatLocked = true;
    this.stop();
    this.fallEventPending = false;
    if (preserveFall) return;
    this.falling = false;
    this.fallElapsed = 0;
    this.mesh.setEnabled(false);
  }

  respawnAfterDeath(position: Vector3) {
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.fallEventPending = false;
    this.realmCollapseLocked = false;
    this.mesh.setEnabled(false);
    this.mesh.scaling.setAll(1);
    this.mesh.rotation.set(0, Math.atan2(LEVEL_NORTH_VECTOR.x, LEVEL_NORTH_VECTOR.z), 0);
    this.mesh.position.copyFrom(position);
    this.visual.resetAfterRespawn();
    this.mesh.setEnabled(true);
    this.combatLocked = false;
    this.abilityLocked = false;
  }

  teleportForValidation(position: Vector3, preserveSafePosition = false) {
    void preserveSafePosition;
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.fallEventPending = false;
    this.combatLocked = false;
    this.realmCollapseLocked = false;
    this.abilityLocked = false;
    this.mesh.setEnabled(true);
    this.mesh.scaling.setAll(1);
    this.mesh.position.copyFrom(position);
    this.mesh.rotation.x = 0;
    this.mesh.rotation.z = 0;
    this.visual.resetAfterRespawn();
  }

  takeFallEvent() {
    const pending = this.fallEventPending;
    this.fallEventPending = false;
    return pending;
  }

  update(deltaSeconds: number, realms: RealmManager) {
    this.movingThisFrame = false;
    if (this.realmCollapseLocked) return;
    if (this.falling) {
      this.updateFall(deltaSeconds);
      return;
    }
    if (this.combatLocked || this.abilityLocked) return;

    if (this.destination && !realms.isTransitioning && !this.permanentlyLocked) {
      this.moveTowardsDestination(deltaSeconds, realms);
    }

    const surface = realms.getSurfaceBelow(this.mesh.position);
    if (!surface) return;
    if (surface.kind === "pit") {
      this.beginFall();
      return;
    }
    this.mesh.position.y = surface.point.y + .97;
  }

  private moveTowardsDestination(deltaSeconds: number, realms: RealmManager) {
    if (!this.destination) return;
    const offset = this.destination.subtract(this.mesh.position);
    offset.y = 0;
    const remaining = offset.length();
    if (remaining < .08) {
      this.mesh.position.x = this.destination.x;
      this.mesh.position.z = this.destination.z;
      this.stop();
      return;
    }

    const direction = offset.scale(1 / remaining);
    const distance = Math.min(this.activeMoveSpeed * deltaSeconds, remaining);
    const before = this.mesh.position.clone();
    if (this.destinationSurface === "pit" && remaining <= PLAYER_PIT_COMMIT_DISTANCE) {
      // Ground and pit helpers overlap in the imported map. Once the player has
      // safely navigated to a deliberately selected pit destination, commit the
      // fall instead of allowing the ground helper to mask the hole forever.
      this.mesh.position.x += direction.x * distance;
      this.mesh.position.z += direction.z * distance;
      this.mesh.rotation.y = Math.atan2(direction.x, direction.z);
      this.beginFall();
      return;
    }
    const currentSurface = realms.getSurfaceBelow(before);
    // Probe beyond the capsule's leading edge. Testing only the capsule centre
    // notices a plate too late because the ellipsoid has already contacted its
    // vertical rim and blocked horizontal motion.
    const stepProbeDistance = distance + this.mesh.ellipsoid.x + .06;
    const incomingProbe = new Vector3(
      before.x + direction.x * stepProbeDistance,
      before.y + PLAYER_MAX_STEP_HEIGHT + 1,
      before.z + direction.z * stepProbeDistance,
    );
    const incomingSurface = realms.getSurfaceBelow(incomingProbe);
    let advanceAcrossSpawnPlateRim = false;
    // The authored plate helper is both a collision mesh and a supporting
    // surface. Raise only for this bounded step so collision does not turn the
    // plate rim into a wall or enable generic wall climbing.
    if (incomingSurface?.kind === "plate" && currentSurface) {
      const step = incomingSurface.point.y - currentSurface.point.y;
      if (step > .001) {
        const maximumStep = incomingSurface.authoredObject === "spawnPlateCollision"
          ? PLAYER_MAX_SPAWN_PLATE_STEP_HEIGHT
          : PLAYER_MAX_STEP_HEIGHT;
        if (step > maximumStep) {
          this.stop();
          return;
        }
        this.mesh.position.y = incomingSurface.point.y + .97;
        advanceAcrossSpawnPlateRim = incomingSurface.authoredObject === "spawnPlateCollision";
      }
    }
    const enterVerifiedPit = this.destinationSurface === "pit"
      && realms.getPitSurfaceBelowInRealm(incomingProbe, realms.realm) !== null;
    const enterUnsupportedDrop = currentSurface !== null && incomingSurface === null;
    if (enterVerifiedPit || enterUnsupportedDrop) {
      // A pit destination is intentional. Allow only this verified small step
      // across the authored pit rim. Unsupported authored gaps use the same
      // bounded step so levels without pit helper meshes can still enter the
      // existing fall pipeline instead of stopping at an invisible edge.
      this.mesh.position.x += direction.x * distance;
      this.mesh.position.z += direction.z * distance;
    } else if (advanceAcrossSpawnPlateRim) {
      // The Spawn Plate helper is a single closed shell around visible stairs.
      // Preserve its existing, separately bounded step-up behavior.
      this.mesh.position.x += direction.x * distance;
      this.mesh.position.z += direction.z * distance;
    } else {
      this.mesh.moveWithCollisions(new Vector3(direction.x * distance, 0, direction.z * distance));
    }

    const softened = this.resolveEnemySoftCollision(before, this.mesh.position.clone());
    const softCorrection = new Vector3(
      softened.x - this.mesh.position.x,
      0,
      softened.z - this.mesh.position.z,
    );
    if (softCorrection.lengthSquared() > .000001) this.mesh.moveWithCollisions(softCorrection);

    const surface = realms.getSurfaceBelow(this.mesh.position);
    if (!surface) {
      this.beginFall();
      return;
    }

    this.mesh.position.y = surface.point.y + .97;
    this.mesh.rotation.y = Math.atan2(direction.x, direction.z);
    const moved = Math.sqrt(planarDistanceSquared(before, this.mesh.position));
    this.movingThisFrame = moved > .001;
    this.blockedFor = moved < Math.min(.012, distance * .2) ? this.blockedFor + deltaSeconds : 0;
    if (this.blockedFor > .32) this.stop();
  }

  private beginFall() {
    if (this.falling) return;
    this.falling = true;
    this.fallElapsed = 0;
    this.fallEventPending = true;
    this.stop();
  }

  private updateFall(deltaSeconds: number) {
    this.fallElapsed += deltaSeconds;
    if (this.fallElapsed < 1.4) {
      this.mesh.position.y -= (2.8 + this.fallElapsed * 6.2) * deltaSeconds;
      this.mesh.rotation.y += deltaSeconds * (3.2 + this.fallElapsed * 2.1);
      this.mesh.rotation.x += deltaSeconds * .7;
      this.mesh.rotation.z += deltaSeconds * .45;
      this.mesh.scaling.setAll(Math.max(.18, 1 - this.fallElapsed * .58));
      return;
    }
    // Pit recovery is owned by the authoritative combat/death pipeline. Keep
    // the player hidden and input-locked until respawnAfterDeath is called.
    this.mesh.setEnabled(false);
    this.fallElapsed = 1.4;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.visual.dispose();
    this.marker.dispose(false, false);
    this.markerMaterial.dispose(false, false);
    this.mesh.dispose(false, false);
    this.collisionMaterial.dispose(false, false);
  }
}

function planarDistanceSquared(a: Vector3, b: Vector3) {
  return (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
}
