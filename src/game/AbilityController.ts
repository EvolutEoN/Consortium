import { Color3, Matrix, Mesh, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import { BLINK_COOLDOWN_SECONDS, BLINK_RANGE, BLINK_RANGE_PULSE_SECONDS } from "./AbilityConfig";
import { AbilityRouteResolver } from "./AbilityRouteResolver";
import type { FogOfWarController } from "./FogOfWarController";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

export type AbilityState = "Idle" | "BlinkTargeting";
type BlinkInvalidReason = "AREA NOT VISIBLE" | "INVALID TARGET" | "NO SAFE BLINK LANDING" | "EXIT PLATE LOCKED";
type BlinkCandidate = { point: Vector3 | null; rawPoint: Vector3 | null; reason: BlinkInvalidReason | null };

const PLAYER_GROUND_OFFSET = .97;

/** Focused traversal controller. Repulsor Emission owns E independently. */
export class AbilityController {
  private state: AbilityState = "Idle";
  private ready = false;
  private disposed = false;
  private blinkCooldownEndsAt = 0;
  private blinkCooldownDurationSeconds = BLINK_COOLDOWN_SECONDS;
  private readonly routes: AbilityRouteResolver;
  private enemyBodyBlocked: (position: Vector3, ignoredEnemyId?: string) => boolean = () => false;
  private blinkStartedAt = 0;
  private blinkCandidate: BlinkCandidate = { point: null, rawPoint: null, reason: "INVALID TARGET" };
  private pointerInsideCanvas = false;
  private lastPointerClientX = 0;
  private lastPointerClientY = 0;
  private blinkRangeHovered = false;
  private blinkRangeHoverStartedAt = 0;
  private readonly removeBlinkRangeHoverListener: () => void;
  private readonly rangeMarker: Mesh;
  private readonly targetReticle: Mesh;
  private readonly rangeMaterial: StandardMaterial;
  private readonly targetMaterial: StandardMaterial;
  private blinkCasts = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly player: PlayerController,
    private readonly realms: RealmManager,
    private readonly fogOfWar: FogOfWarController,
    private readonly ui: UIManager,
  ) {
    this.routes = new AbilityRouteResolver(realms, (position, ignoredEnemyId) => this.enemyBodyBlocked(position, ignoredEnemyId));
    this.rangeMarker = MeshBuilder.CreateTorus("ability-blink-range", {
      diameter: BLINK_RANGE * 2, thickness: .095, tessellation: 96,
    }, scene);
    this.rangeMarker.renderingGroupId = 2;
    this.rangeMarker.isPickable = false;
    this.rangeMarker.checkCollisions = false;
    this.rangeMarker.metadata = { abilityVisual: true, cameraOccluder: false };
    this.rangeMarker.setEnabled(false);
    this.rangeMaterial = new StandardMaterial("ability-blink-range-material", scene);
    this.rangeMaterial.disableLighting = true;
    this.rangeMaterial.emissiveColor = new Color3(.2, .86, 1);
    this.rangeMaterial.alpha = .8;
    this.rangeMarker.material = this.rangeMaterial;

    this.targetReticle = MeshBuilder.CreateTorus("ability-blink-target", {
      diameter: .9, thickness: .11, tessellation: 40,
    }, scene);
    this.targetReticle.renderingGroupId = 2;
    this.targetReticle.isPickable = false;
    this.targetReticle.checkCollisions = false;
    this.targetReticle.metadata = { abilityVisual: true, cameraOccluder: false };
    this.targetReticle.setEnabled(false);
    this.targetMaterial = new StandardMaterial("ability-blink-target-material", scene);
    this.targetMaterial.disableLighting = true;
    this.targetMaterial.emissiveColor = new Color3(.32, 1, .72);
    this.targetMaterial.alpha = .95;
    this.targetReticle.material = this.targetMaterial;
    this.removeBlinkRangeHoverListener = this.ui.onAbilityHover("W", (hovered) => {
      this.blinkRangeHovered = hovered;
      if (hovered) {
        this.blinkRangeHoverStartedAt = performance.now();
        if (this.shouldShowBlinkRange()) this.updateBlinkVisual(this.blinkRangeHoverStartedAt, this.blinkRangeHoverStartedAt);
      } else if (!this.isBlinkTargeting) this.rangeMarker.setEnabled(false);
    });
    this.updateHud(performance.now());
  }

  get activeState() { return this.state; }
  get isBlinkTargeting() { return this.state === "BlinkTargeting"; }
  get canRealmShift() { return true; }

  setEnemyBodyBlocker(blocker: (position: Vector3, ignoredEnemyId?: string) => boolean) {
    this.enemyBodyBlocked = blocker;
  }

  setReady(ready: boolean, now = performance.now()) {
    this.ready = ready;
    if (!ready) this.cancelActiveAbility();
    this.updateHud(now);
  }

  update(now: number) {
    if (this.disposed) return;
    if (this.state === "BlinkTargeting") this.updateBlinkVisual(now, this.blinkStartedAt);
    else if (this.shouldShowBlinkRange()) this.updateBlinkVisual(now, this.blinkRangeHoverStartedAt);
    else this.rangeMarker.setEnabled(false);
    this.updateHud(now);
  }

  handleKeyDown(event: KeyboardEvent, now = performance.now()) {
    const key = event.key.toUpperCase();
    if (key === "ESCAPE" && this.isBlinkTargeting) {
      event.preventDefault();
      this.cancelBlink();
      return true;
    }
    if (key !== "W") return false;
    event.preventDefault();
    if (event.repeat || !this.ready || !this.player.canAcceptInput) return true;
    if (this.isBlinkTargeting) {
      this.cancelBlink();
      return true;
    }
    const remaining = Math.max(0, this.blinkCooldownEndsAt - now);
    if (remaining > 0) {
      this.ui.showMessage(`BLINK RECHARGING — ${(remaining / 1000).toFixed(1)}s`, 850);
      return true;
    }
    if (this.realms.isTransitioning || this.realms.isCollapsing) return true;
    if (!this.pointerInsideCanvas) {
      this.ui.showMessage("BLINK — MOVE CURSOR OVER THE WORLD", 950);
      return true;
    }
    this.beginBlink(now);
    this.updateBlinkCandidate(this.lastPointerClientX, this.lastPointerClientY);
    this.commitBlink(now);
    return true;
  }

  handlePointerDown(event: PointerEvent, now = performance.now()) {
    this.cachePointerPosition(event.clientX, event.clientY);
    if (!this.isBlinkTargeting) return false;
    event.preventDefault();
    event.stopPropagation();
    if (event.button === 2) {
      this.cancelBlink();
      return true;
    }
    if (event.button !== 0) return true;
    this.updateBlinkCandidate(event.clientX, event.clientY);
    this.commitBlink(now);
    return true;
  }

  handlePointerMove(event: PointerEvent) {
    this.cachePointerPosition(event.clientX, event.clientY);
    if (!this.isBlinkTargeting) return false;
    this.updateBlinkCandidate(event.clientX, event.clientY);
    event.preventDefault();
    return true;
  }

  handlePointerLeave() { this.pointerInsideCanvas = false; this.targetReticle.setEnabled(false); }
  handleFocusLost() { this.cancelActiveAbility(); }
  cancelBlinkForRealmShift() { if (this.isBlinkTargeting) this.cancelBlink(); }
  onRealmChanged(_now = performance.now()) { this.cancelActiveAbility(); }
  onRelocation(_now = performance.now()) { this.cancelActiveAbility(); }
  onPlayerDeath(_now = performance.now()) { this.cancelActiveAbility(); }
  onLevelComplete(now = performance.now()) { this.cancelActiveAbility(); this.ready = false; this.updateHud(now); }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0) return;
    if (this.blinkCooldownEndsAt > 0) this.blinkCooldownEndsAt += pausedMilliseconds;
    if (this.blinkStartedAt > 0) this.blinkStartedAt += pausedMilliseconds;
    if (this.blinkRangeHoverStartedAt > 0) this.blinkRangeHoverStartedAt += pausedMilliseconds;
  }

  debugLine(now = performance.now()) {
    const blink = Math.max(0, this.blinkCooldownEndsAt - now) / 1000;
    return `Abilities: ${this.state} | Blink ${blink.toFixed(1)}s casts ${this.blinkCasts}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    this.removeBlinkRangeHoverListener();
    this.cancelActiveAbility();
    this.rangeMarker.dispose(false, false);
    this.targetReticle.dispose(false, false);
    this.rangeMaterial.dispose(false, false);
    this.targetMaterial.dispose(false, false);
  }

  private beginBlink(now: number) {
    this.player.stop();
    this.state = "BlinkTargeting";
    this.blinkStartedAt = now;
    this.blinkCandidate = { point: null, rawPoint: null, reason: "INVALID TARGET" };
    this.rangeMarker.position.set(this.player.position.x, this.player.position.y - PLAYER_GROUND_OFFSET + .08, this.player.position.z);
    this.rangeMarker.scaling.setAll(1);
    this.rangeMarker.setEnabled(true);
    this.targetReticle.setEnabled(false);
    this.canvas.style.cursor = "crosshair";
    this.updateHud(now);
  }

  private updateBlinkVisual(now: number, startedAt: number) {
    this.rangeMarker.setEnabled(true);
    this.rangeMarker.position.set(this.player.position.x, this.player.position.y - PLAYER_GROUND_OFFSET + .08, this.player.position.z);
    const elapsed = Math.max(0, (now - startedAt) / 1000);
    if (elapsed < BLINK_RANGE_PULSE_SECONDS) {
      const pulse = 1 + Math.sin(elapsed * Math.PI * 4) * .035;
      this.rangeMarker.scaling.setAll(pulse);
      this.rangeMaterial.alpha = .72 + Math.sin(elapsed * Math.PI * 4) * .18;
    } else {
      this.rangeMarker.scaling.setAll(1);
      this.rangeMaterial.alpha = .42;
    }
  }

  private updateBlinkCandidate(clientX: number, clientY: number) {
    const rawPoint = this.projectCursorToGroundPlane(clientX, clientY);
    this.blinkCandidate = this.resolveBlinkCandidate(rawPoint);
    const reticlePoint = this.blinkCandidate.point ?? rawPoint;
    if (!reticlePoint || !this.pointerInsideCanvas) {
      this.targetReticle.setEnabled(false);
      return;
    }
    const surface = this.realms.getSurfaceBelow(reticlePoint);
    this.targetReticle.position.set(reticlePoint.x, (surface?.point.y ?? reticlePoint.y) + .09, reticlePoint.z);
    const valid = this.blinkCandidate.point !== null && this.blinkCandidate.reason === null;
    this.targetMaterial.emissiveColor.set(valid ? .32 : 1, valid ? 1 : .22, valid ? .72 : .25);
    this.targetReticle.setEnabled(true);
  }

  private projectCursorToGroundPlane(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    this.pointerInsideCanvas = true;
    const camera = this.scene.activeCamera;
    if (!camera) return null;
    const engine = this.scene.getEngine();
    const x = (clientX - rect.left) * engine.getRenderWidth() / Math.max(1, rect.width);
    const y = (clientY - rect.top) * engine.getRenderHeight() / Math.max(1, rect.height);
    const ray = this.scene.createPickingRay(x, y, Matrix.Identity(), camera, false);
    if (Math.abs(ray.direction.y) < .00001) return null;
    const groundY = this.player.position.y - PLAYER_GROUND_OFFSET;
    const distance = (groundY - ray.origin.y) / ray.direction.y;
    return distance > 0 ? ray.origin.add(ray.direction.scale(distance)) : null;
  }

  private resolveBlinkCandidate(rawPoint: Vector3 | null): BlinkCandidate {
    if (!rawPoint) return { point: null, rawPoint, reason: "INVALID TARGET" };
    if (this.realms.isInsideLockedExitBarrier(rawPoint)) return { point: null, rawPoint, reason: "EXIT PLATE LOCKED" };
    const route = this.routes.resolveNearestTeleportLanding(this.player.position, rawPoint, BLINK_RANGE);
    if (!route.point) return { point: null, rawPoint, reason: "NO SAFE BLINK LANDING" };
    if (!this.fogOfWar.isWorldPositionVisible(route.point, this.realms.realm)) {
      return { point: null, rawPoint, reason: "AREA NOT VISIBLE" };
    }
    return { point: route.point, rawPoint, reason: null };
  }

  private commitBlink(now: number) {
    const candidate = this.blinkCandidate;
    if (!candidate.point || candidate.reason) {
      this.ui.showMessage(candidate.reason ?? "INVALID TARGET", 1050);
      this.cancelBlink();
      return;
    }
    this.player.blinkToSurface(candidate.point);
    this.player.playBlinkVisual(now);
    this.ui.playBlinkEffect();
    this.fogOfWar.revealImmediately(now, this.realms.realm, this.player.position);
    this.blinkCooldownDurationSeconds = BLINK_COOLDOWN_SECONDS * (this.realms.realm === "TORN" ? .5 : 1);
    this.blinkCooldownEndsAt = now + this.blinkCooldownDurationSeconds * 1000;
    this.blinkCasts += 1;
    this.exitBlinkTargeting();
    this.updateHud(now);
  }

  private cancelBlink() { if (this.isBlinkTargeting) { this.exitBlinkTargeting(); this.updateHud(performance.now()); } }
  private cancelActiveAbility() { if (this.isBlinkTargeting) this.exitBlinkTargeting(); }
  private exitBlinkTargeting() {
    this.state = "Idle";
    if (this.shouldShowBlinkRange()) this.updateBlinkVisual(performance.now(), this.blinkRangeHoverStartedAt);
    else this.rangeMarker.setEnabled(false);
    this.targetReticle.setEnabled(false);
    this.blinkCandidate = { point: null, rawPoint: null, reason: "INVALID TARGET" };
    this.canvas.style.cursor = "";
  }
  private shouldShowBlinkRange() {
    return this.blinkRangeHovered && this.ready && this.state === "Idle" && this.player.canAcceptInput
      && !this.realms.isTransitioning && !this.realms.isCollapsing;
  }
  private cachePointerPosition(clientX: number, clientY: number) {
    this.lastPointerClientX = clientX;
    this.lastPointerClientY = clientY;
    const rect = this.canvas.getBoundingClientRect();
    this.pointerInsideCanvas = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }
  private updateHud(now: number) {
    const remaining = Math.max(0, this.blinkCooldownEndsAt - now) / 1000;
    this.ui.setAbilityHud("W", this.isBlinkTargeting ? "active" : remaining > 0 ? "cooldown" : "ready", remaining, this.blinkCooldownDurationSeconds);
  }
}
