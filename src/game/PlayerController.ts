import { Color3, Mesh, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { RealmName } from "./ForestMap";
import { LEVEL_NORTH_VECTOR } from "./Level1Config";
import {
  movementSpeedForRealm,
  PLAYER_MAX_SPAWN_PLATE_STEP_HEIGHT,
  PLAYER_MAX_STEP_HEIGHT,
} from "./MovementConfig";
import type { RealmManager } from "./RealmManager";

export class PlayerController {
  readonly mesh: Mesh;
  private readonly playerMaterial: StandardMaterial;
  private activeMoveSpeed = movementSpeedForRealm("MAIN");
  private destination: Vector3 | null = null;
  private readonly marker: Mesh;
  private latestSafePosition: Vector3;
  private falling = false;
  private fallElapsed = 0;
  private fallEventPending = false;
  private permanentlyLocked = false;
  private realmCollapseLocked = false;
  private blockedFor = 0;
  private timeShiftVisualActive = false;
  private blinkVisualEndsAt = 0;

  constructor(scene: Scene, spawnPosition: Vector3) {
    this.mesh = MeshBuilder.CreateCapsule("player", { height: 1.8, radius: .48 }, scene);
    this.mesh.position.copyFrom(spawnPosition);
    this.mesh.rotation.y = Math.atan2(LEVEL_NORTH_VECTOR.x, LEVEL_NORTH_VECTOR.z);
    this.mesh.renderingGroupId = 2;
    this.mesh.checkCollisions = true;
    this.mesh.ellipsoid.set(.46, .9, .46);
    this.mesh.ellipsoidOffset.set(0, 0, 0);
    this.latestSafePosition = spawnPosition.clone();

    this.playerMaterial = new StandardMaterial("player-material", scene);
    this.playerMaterial.diffuseColor = new Color3(.18, .72, 1);
    this.playerMaterial.emissiveColor = new Color3(.03, .18, .27);
    this.mesh.material = this.playerMaterial;

    const arrow = MeshBuilder.CreateCylinder("player-facing-marker", {
      height: .18,
      diameterTop: 0,
      diameterBottom: .65,
      tessellation: 3,
    }, scene);
    arrow.parent = this.mesh;
    arrow.renderingGroupId = 2;
    arrow.position.set(0, 1.1, .55);
    arrow.rotation.x = Math.PI / 2;
    arrow.isPickable = false;
    const arrowMaterial = new StandardMaterial("marker-material", scene);
    arrowMaterial.emissiveColor = new Color3(1, .84, .2);
    arrow.material = arrowMaterial;

    this.marker = MeshBuilder.CreateTorus("destination-marker", { diameter: .8, thickness: .06 }, scene);
    this.marker.renderingGroupId = 2;
    this.marker.setEnabled(false);
    this.marker.isPickable = false;
    const markerMaterial = new StandardMaterial("destination-material", scene);
    markerMaterial.emissiveColor = new Color3(.35, 1, .65);
    this.marker.material = markerMaterial;
  }

  get position() { return this.mesh.position; }
  get currentDestination() { return this.destination; }
  get canAcceptInput() { return !this.falling && !this.permanentlyLocked && !this.realmCollapseLocked; }
  get isFalling() { return this.falling; }
  get isRealmCollapseLocked() { return this.realmCollapseLocked; }
  get moveSpeed() { return this.activeMoveSpeed; }
  get maxStepHeight() { return PLAYER_MAX_STEP_HEIGHT; }
  get yaw() { return this.mesh.rotation.y; }

  setMovementProfile(realm: RealmName) {
    this.activeMoveSpeed = movementSpeedForRealm(realm);
  }

  setDestination(surfacePoint: Vector3) {
    if (!this.canAcceptInput) return false;
    const destination = surfacePoint.add(new Vector3(0, .97, 0));
    if (planarDistanceSquared(destination, this.mesh.position) < .12) return false;
    this.destination = destination;
    this.marker.position.set(surfacePoint.x, surfacePoint.y + .05, surfacePoint.z);
    this.marker.setEnabled(true);
    this.blockedFor = 0;
    return true;
  }

  stop() {
    this.destination = null;
    this.marker.setEnabled(false);
    this.blockedFor = 0;
  }

  blinkToSurface(surfacePoint: Vector3) {
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.mesh.setEnabled(true);
    this.mesh.scaling.setAll(1);
    this.mesh.position.set(surfacePoint.x, surfacePoint.y + .97, surfacePoint.z);
    this.latestSafePosition.copyFrom(this.mesh.position);
  }

  playBlinkVisual(now: number) {
    this.blinkVisualEndsAt = now + 460;
    this.updateAbilityVisuals(now);
  }

  setTimeShiftVisual(active: boolean) {
    this.timeShiftVisualActive = active;
    if (!active) this.updateAbilityVisuals(performance.now());
  }

  updateAbilityVisuals(now: number) {
    if (this.timeShiftVisualActive) {
      const pulse = .5 + Math.sin(now * .014) * .5;
      this.playerMaterial.diffuseColor.set(.28 + pulse * .14, .46 + pulse * .14, .92);
      this.playerMaterial.emissiveColor.set(.14 + pulse * .08, .32 + pulse * .16, .66 + pulse * .22);
      this.playerMaterial.alpha = .72 + pulse * .16;
      return;
    }
    if (now < this.blinkVisualEndsAt) {
      const strength = Math.max(0, Math.min(1, (this.blinkVisualEndsAt - now) / 460));
      this.playerMaterial.diffuseColor.set(.22, .78 + strength * .18, 1);
      this.playerMaterial.emissiveColor.set(.08 + strength * .22, .34 + strength * .48, .5 + strength * .5);
      this.playerMaterial.alpha = .82 + (1 - strength) * .18;
      return;
    }
    this.playerMaterial.diffuseColor.set(.18, .72, 1);
    this.playerMaterial.emissiveColor.set(.03, .18, .27);
    this.playerMaterial.alpha = 1;
  }

  applyHistoricalPose(position: Vector3, yaw: number) {
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.mesh.setEnabled(true);
    this.mesh.scaling.setAll(1);
    this.mesh.position.copyFrom(position);
    this.mesh.rotation.y = yaw;
    this.latestSafePosition.copyFrom(position);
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
    this.latestSafePosition.copyFrom(position);
    this.mesh.setEnabled(true);
    this.realmCollapseLocked = false;
  }

  teleportForValidation(position: Vector3, preserveSafePosition = false) {
    this.stop();
    this.falling = false;
    this.fallElapsed = 0;
    this.mesh.setEnabled(true);
    this.mesh.scaling.setAll(1);
    this.mesh.position.copyFrom(position);
    if (!preserveSafePosition) this.latestSafePosition.copyFrom(position);
  }

  takeFallEvent() {
    const pending = this.fallEventPending;
    this.fallEventPending = false;
    return pending;
  }

  update(deltaSeconds: number, realms: RealmManager) {
    if (this.realmCollapseLocked) return;
    if (this.falling) {
      this.updateFall(deltaSeconds);
      return;
    }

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
    this.latestSafePosition.copyFrom(this.mesh.position);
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
    const currentSurface = realms.getSurfaceBelow(before);
    // Probe beyond the capsule's leading edge. Testing only the capsule centre
    // notices a plate too late because the ellipsoid has already contacted its
    // vertical rim and blocked horizontal motion.
    const stepProbeDistance = distance + this.mesh.ellipsoid.x + .06;
    const incomingSurface = realms.getSurfaceBelow(new Vector3(
      before.x + direction.x * stepProbeDistance,
      before.y + PLAYER_MAX_STEP_HEIGHT + 1,
      before.z + direction.z * stepProbeDistance,
    ));
    let bypassSpawnPlateRim = false;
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
        bypassSpawnPlateRim = incomingSurface.authoredObject === "spawnPlateCollision";
      }
    }
    if (bypassSpawnPlateRim) {
      // The Spawn Plate helper is a single closed shell around visible stairs.
      // Advance across only that verified rim instead of letting the shell's
      // vertical side reject the step before the capsule reaches its top.
      this.mesh.position.x += direction.x * distance;
      this.mesh.position.z += direction.z * distance;
    } else {
      this.mesh.moveWithCollisions(new Vector3(direction.x * distance, 0, direction.z * distance));
    }

    const surface = realms.getSurfaceBelow(this.mesh.position);
    if (!surface) {
      this.mesh.position.copyFrom(before);
      this.stop();
      return;
    }

    this.mesh.position.y = surface.point.y + .97;
    this.mesh.rotation.y = Math.atan2(direction.x, direction.z);
    const moved = Math.sqrt(planarDistanceSquared(before, this.mesh.position));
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
    if (this.fallElapsed < .52) {
      this.mesh.position.y -= (3.5 + this.fallElapsed * 11) * deltaSeconds;
      this.mesh.rotation.y += deltaSeconds * 4;
      this.mesh.scaling.y = Math.max(.35, 1 - this.fallElapsed * .75);
      return;
    }
    if (this.fallElapsed < .67) {
      this.mesh.setEnabled(false);
      this.mesh.position.copyFrom(this.latestSafePosition);
      return;
    }
    this.mesh.setEnabled(true);
    this.mesh.scaling.setAll(1);
    this.falling = false;
    this.fallElapsed = 0;
  }
}

function planarDistanceSquared(a: Vector3, b: Vector3) {
  return (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
}
