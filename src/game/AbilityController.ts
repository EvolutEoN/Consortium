import {
  Color3,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  Vector3,
} from "@babylonjs/core";
import type { PickingInfo, Scene } from "@babylonjs/core";
import {
  BLINK_COOLDOWN_SECONDS,
  BLINK_RANGE,
  BLINK_RANGE_PULSE_SECONDS,
  TIME_SHIFT_COOLDOWN_SECONDS,
  TIME_SHIFT_MAX_HISTORY_SAMPLES,
  TIME_SHIFT_MAX_SECONDS,
  TIME_SHIFT_MIN_HOLD_SECONDS,
  TIME_SHIFT_RECORD_HZ,
  TIME_SHIFT_REWIND_RATE,
} from "./AbilityConfig";
import { AbilityRouteResolver } from "./AbilityRouteResolver";
import type { RealmName } from "./ForestMap";
import type { FogOfWarController } from "./FogOfWarController";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

export type AbilityState = "Idle" | "BlinkTargeting" | "TimeShifting";

type BlinkInvalidReason = "AREA NOT VISIBLE" | "INVALID TARGET" | "NO SAFE BLINK PATH";

type BlinkCandidate = {
  point: Vector3 | null;
  reason: BlinkInvalidReason | null;
};

type HistorySample = {
  timestamp: number;
  position: Vector3;
  yaw: number;
  health: number;
  realm: RealmName;
  segment: number;
};

const PLAYER_GROUND_OFFSET = .97;
const HISTORY_SAMPLE_INTERVAL_MS = 1000 / TIME_SHIFT_RECORD_HZ;

export class AbilityController {
  private state: AbilityState = "Idle";
  private ready = false;
  private disposed = false;
  private blinkCooldownEndsAt = 0;
  private timeShiftCooldownEndsAt = 0;
  private blinkCooldownDurationSeconds = BLINK_COOLDOWN_SECONDS;
  private timeShiftCooldownDurationSeconds = TIME_SHIFT_COOLDOWN_SECONDS;
  private readonly routes: AbilityRouteResolver;
  private enemyBodyBlocked: (position: Vector3, ignoredEnemyId?: string) => boolean = () => false;
  private readPlayerHealth: (() => number) | null = null;
  private recoverHistoricalHealth: ((health: number) => void) | null = null;
  private blinkStartedAt = 0;
  private blinkCandidate: BlinkCandidate = { point: null, reason: "INVALID TARGET" };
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
  private readonly history: HistorySample[] = [];
  private historySegment = 0;
  private lastHistorySampleAt = Number.NEGATIVE_INFINITY;
  private awaitingHistoryReseed = true;
  private timeShiftStartedAt = 0;
  private timeShiftAnchorTimestamp = 0;
  private selectedHistoryTimestamp = 0;
  private selectedRewindSeconds = 0;
  private readonly rewindPosition = Vector3.Zero();
  private readonly timeShiftOriginPosition = Vector3.Zero();
  private timeShiftOriginYaw = 0;
  private historySamplesRecorded = 0;
  private blinkCasts = 0;
  private timeShiftUses = 0;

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
      diameter: BLINK_RANGE * 2,
      thickness: .095,
      tessellation: 96,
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
      diameter: .9,
      thickness: .11,
      tessellation: 40,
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
      } else if (this.state !== "BlinkTargeting") {
        this.rangeMarker.setEnabled(false);
      }
    });
    this.updateHud(performance.now());
  }

  get activeState() { return this.state; }
  get isBlinkTargeting() { return this.state === "BlinkTargeting"; }
  get isTimeShifting() { return this.state === "TimeShifting"; }
  get canRealmShift() { return this.state !== "TimeShifting"; }
  get historySize() { return this.history.length; }
  get maximumHistorySize() { return TIME_SHIFT_MAX_HISTORY_SAMPLES; }

  setEnemyBodyBlocker(blocker: (position: Vector3, ignoredEnemyId?: string) => boolean) {
    this.enemyBodyBlocked = blocker;
  }

  setTimeShiftHealthSource(readHealth: () => number, recoverToHistoricalHealth: (health: number) => void) {
    this.readPlayerHealth = readHealth;
    this.recoverHistoricalHealth = recoverToHistoricalHealth;
  }

  setReady(ready: boolean, now = performance.now()) {
    this.ready = ready;
    if (ready) this.reseedHistory(now);
    else this.cancelActiveAbility(false, now);
    this.updateHud(now);
  }

  update(now: number) {
    if (this.disposed) return;
    if (!this.ready) {
      this.updateHud(now);
      return;
    }
    if (this.awaitingHistoryReseed && this.player.canAcceptInput && !this.realms.isTransitioning) {
      this.reseedHistory(now);
    }
    if (this.state === "BlinkTargeting") {
      this.updateBlinkVisual(now, this.blinkStartedAt);
    } else {
      if (this.shouldShowBlinkRange()) this.updateBlinkVisual(now, this.blinkRangeHoverStartedAt);
      else this.rangeMarker.setEnabled(false);
      if (this.state === "TimeShifting") this.updateTimeShift(now);
      else this.recordHistory(now);
    }
    this.updateHud(now);
  }

  handleKeyDown(event: KeyboardEvent, now = performance.now()) {
    const key = event.key.toUpperCase();
    if (key === "ESCAPE" && this.state === "BlinkTargeting") {
      event.preventDefault();
      this.cancelBlink();
      return true;
    }
    if (!["W", "E"].includes(key)) return false;
    event.preventDefault();
    if (key === "E" && this.state === "TimeShifting") {
      if (!event.repeat) this.finishTimeShift(now, true);
      return true;
    }
    if (event.repeat || !this.ready || !this.player.canAcceptInput) return true;
    if (key === "W") {
      if (this.state === "TimeShifting") return true;
      if (this.state === "BlinkTargeting") {
        this.cancelBlink();
        return true;
      }
      const remaining = this.cooldownRemaining(this.blinkCooldownEndsAt, now);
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
    if (this.state === "BlinkTargeting") return true;
    const remaining = this.cooldownRemaining(this.timeShiftCooldownEndsAt, now);
    if (remaining > 0) {
      this.ui.showMessage(`TIME SHIFT RECHARGING — ${(remaining / 1000).toFixed(1)}s`, 850);
      return true;
    }
    if (this.realms.isTransitioning || this.realms.isCollapsing) return true;
    if (!this.hasUsableHistory()) {
      this.ui.showMessage("TIME SHIFT — NOT ENOUGH HISTORY", 850);
      return true;
    }
    this.beginTimeShift(now);
    this.finishTimeShift(now, true);
    return true;
  }

  handleKeyUp(event: KeyboardEvent, now = performance.now()) {
    if (event.key.toUpperCase() !== "E" || this.state !== "TimeShifting") return false;
    event.preventDefault();
    return true;
  }

  handlePointerDown(event: PointerEvent, now = performance.now()) {
    this.cachePointerPosition(event.clientX, event.clientY);
    if (this.state === "TimeShifting") {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    if (this.state !== "BlinkTargeting") return false;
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
    if (this.state !== "BlinkTargeting") return false;
    this.updateBlinkCandidate(event.clientX, event.clientY);
    event.preventDefault();
    return true;
  }

  handlePointerLeave() {
    this.pointerInsideCanvas = false;
    this.targetReticle.setEnabled(false);
  }

  handleFocusLost(now = performance.now()) {
    this.cancelActiveAbility(true, now);
  }

  cancelBlinkForRealmShift() {
    if (this.state === "BlinkTargeting") this.cancelBlink();
  }

  onRealmChanged(now = performance.now()) {
    this.cancelActiveAbility(false, now);
    this.historySegment += 1;
    this.reseedHistory(now);
  }

  onRelocation(now = performance.now()) {
    this.cancelActiveAbility(false, now);
    this.historySegment += 1;
    this.reseedHistory(now);
  }

  onPlayerDeath(now = performance.now()) {
    this.cancelActiveAbility(false, now);
    this.history.length = 0;
    this.awaitingHistoryReseed = true;
    this.lastHistorySampleAt = Number.NEGATIVE_INFINITY;
  }

  onLevelComplete(now = performance.now()) {
    this.cancelActiveAbility(false, now);
    this.ready = false;
    this.updateHud(now);
  }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0) return;
    if (this.blinkCooldownEndsAt > 0) this.blinkCooldownEndsAt += pausedMilliseconds;
    if (this.timeShiftCooldownEndsAt > 0) this.timeShiftCooldownEndsAt += pausedMilliseconds;
    if (this.blinkStartedAt > 0) this.blinkStartedAt += pausedMilliseconds;
    if (this.blinkRangeHoverStartedAt > 0) this.blinkRangeHoverStartedAt += pausedMilliseconds;
    if (this.timeShiftStartedAt > 0) this.timeShiftStartedAt += pausedMilliseconds;
    if (this.timeShiftAnchorTimestamp > 0) this.timeShiftAnchorTimestamp += pausedMilliseconds;
    if (this.selectedHistoryTimestamp > 0) this.selectedHistoryTimestamp += pausedMilliseconds;
    if (Number.isFinite(this.lastHistorySampleAt)) this.lastHistorySampleAt += pausedMilliseconds;
    for (const sample of this.history) sample.timestamp += pausedMilliseconds;
  }

  toggleTimeShiftForValidation(now = performance.now()) {
    if (this.state === "TimeShifting") {
      this.finishTimeShift(now, true);
      return true;
    }
    if (!this.ready || this.state !== "Idle" || !this.player.canAcceptInput
      || this.realms.isTransitioning || this.realms.isCollapsing
      || this.cooldownRemaining(this.timeShiftCooldownEndsAt, now) > 0
      || !this.hasUsableHistory()) return false;
    this.beginTimeShift(now);
    this.finishTimeShift(now, true);
    return true;
  }

  debugLine(now = performance.now()) {
    const blink = this.cooldownRemaining(this.blinkCooldownEndsAt, now) / 1000;
    const rewind = this.cooldownRemaining(this.timeShiftCooldownEndsAt, now) / 1000;
    return `Abilities: ${this.state} | Blink ${blink.toFixed(1)}s casts ${this.blinkCasts} | Time Shift ${rewind.toFixed(1)}s uses ${this.timeShiftUses} | history ${this.history.length}/${TIME_SHIFT_MAX_HISTORY_SAMPLES} samples ${this.historySamplesRecorded}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    this.removeBlinkRangeHoverListener();
    this.cancelActiveAbility(false, performance.now());
    this.history.length = 0;
    this.rangeMarker.dispose(false, false);
    this.targetReticle.dispose(false, false);
    this.rangeMaterial.dispose(false, false);
    this.targetMaterial.dispose(false, false);
  }

  private beginBlink(now: number) {
    this.player.stop();
    this.state = "BlinkTargeting";
    this.blinkStartedAt = now;
    this.blinkCandidate = { point: null, reason: "INVALID TARGET" };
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
    const hit = this.pickWalkableSurface(clientX, clientY);
    this.blinkCandidate = this.resolveBlinkCandidate(hit);
    if (!hit?.hit || !hit.pickedPoint || !this.pointerInsideCanvas) {
      this.targetReticle.setEnabled(false);
      return;
    }
    const reticlePoint = this.blinkCandidate.point ?? hit.pickedPoint;
    this.targetReticle.position.set(reticlePoint.x, reticlePoint.y + .09, reticlePoint.z);
    const valid = this.blinkCandidate.point !== null && this.blinkCandidate.reason === null;
    this.targetMaterial.emissiveColor.set(valid ? .32 : 1, valid ? 1 : .22, valid ? .72 : .25);
    this.targetReticle.setEnabled(true);
  }

  private pickWalkableSurface(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    this.pointerInsideCanvas = true;
    const engine = this.scene.getEngine();
    const x = (clientX - rect.left) * engine.getRenderWidth() / Math.max(1, rect.width);
    const y = (clientY - rect.top) * engine.getRenderHeight() / Math.max(1, rect.height);
    return this.scene.pick(x, y, (mesh) => {
      const metadata = mesh.metadata as { realm?: RealmName; movementSurface?: string } | undefined;
      return mesh.isEnabled()
        && mesh.isVisible
        && metadata?.realm === this.realms.realm
        && (metadata.movementSurface === "ground"
          || metadata.movementSurface === "path"
          || metadata.movementSurface === "pit"
          || metadata.movementSurface === "plate");
    }, false, this.scene.activeCamera ?? undefined);
  }

  private resolveBlinkCandidate(hit: PickingInfo | null): BlinkCandidate {
    if (!hit?.hit || !hit.pickedPoint || !hit.pickedMesh) return { point: null, reason: "INVALID TARGET" };
    const route = this.routes.resolveTeleportEndpoint(this.player.position, hit.pickedPoint, BLINK_RANGE);
    if (!route.point) return { point: null, reason: "NO SAFE BLINK PATH" };
    if (!this.fogOfWar.isWorldPositionVisible(route.point, this.realms.realm)) return { point: null, reason: "AREA NOT VISIBLE" };
    return { point: route.point, reason: null };
  }

  private commitBlink(now: number) {
    const candidate = this.blinkCandidate;
    if (!candidate.point || candidate.reason) {
      this.ui.showMessage(candidate.reason ?? "INVALID TARGET", 1050);
      this.cancelBlink();
      return;
    }
    this.recordHistory(now, true);
    this.historySegment += 1;
    this.player.blinkToSurface(candidate.point);
    this.player.playBlinkVisual(now);
    this.ui.playBlinkEffect();
    this.recordHistory(now + .001, true);
    this.fogOfWar.revealImmediately(now, this.realms.realm, this.player.position);
    this.blinkCooldownDurationSeconds = BLINK_COOLDOWN_SECONDS * this.realmCooldownMultiplier();
    this.blinkCooldownEndsAt = now + this.blinkCooldownDurationSeconds * 1000;
    this.blinkCasts += 1;
    this.exitBlinkTargeting();
    this.updateHud(now);
  }

  private cancelBlink() {
    if (this.state !== "BlinkTargeting") return;
    this.exitBlinkTargeting();
    this.updateHud(performance.now());
  }

  private exitBlinkTargeting() {
    this.state = "Idle";
    if (this.shouldShowBlinkRange()) this.updateBlinkVisual(performance.now(), this.blinkRangeHoverStartedAt);
    else this.rangeMarker.setEnabled(false);
    this.targetReticle.setEnabled(false);
    this.blinkCandidate = { point: null, reason: "INVALID TARGET" };
    this.canvas.style.cursor = "";
  }

  private shouldShowBlinkRange() {
    return this.blinkRangeHovered
      && this.ready
      && this.state === "Idle"
      && this.player.canAcceptInput
      && !this.realms.isTransitioning
      && !this.realms.isCollapsing;
  }

  private cachePointerPosition(clientX: number, clientY: number) {
    this.lastPointerClientX = clientX;
    this.lastPointerClientY = clientY;
    const rect = this.canvas.getBoundingClientRect();
    this.pointerInsideCanvas = clientX >= rect.left && clientX <= rect.right
      && clientY >= rect.top && clientY <= rect.bottom;
  }

  private beginTimeShift(now: number) {
    this.player.stop();
    this.state = "TimeShifting";
    this.timeShiftStartedAt = now;
    this.timeShiftAnchorTimestamp = this.history[this.history.length - 1]?.timestamp ?? now;
    this.selectedHistoryTimestamp = this.timeShiftAnchorTimestamp;
    this.selectedRewindSeconds = 0;
    this.timeShiftOriginPosition.copyFrom(this.player.position);
    this.timeShiftOriginYaw = this.player.yaw;
    this.player.setTimeShiftVisual(true);
    this.ui.setTimeShiftEffect(true);
    this.updateHud(now);
  }

  private updateTimeShift(now: number) {
    const oldest = this.history[0];
    if (!oldest) return;
    const heldSeconds = Math.max(0, (now - this.timeShiftStartedAt) / 1000);
    const availableSeconds = Math.max(0, (this.timeShiftAnchorTimestamp - oldest.timestamp) / 1000);
    this.selectedRewindSeconds = Math.min(
      heldSeconds * TIME_SHIFT_REWIND_RATE,
      TIME_SHIFT_MAX_SECONDS,
      availableSeconds,
    );
    this.selectedHistoryTimestamp = this.timeShiftAnchorTimestamp - this.selectedRewindSeconds * 1000;
    this.applyHistoricalPoseAt(this.selectedHistoryTimestamp);
    if (this.selectedRewindSeconds >= Math.min(TIME_SHIFT_MAX_SECONDS, availableSeconds) - .001) {
      this.finishTimeShift(now);
    }
  }

  private finishTimeShift(now: number, jumpToMaximum = false) {
    if (this.state !== "TimeShifting") return;
    if (jumpToMaximum) {
      const oldest = this.history[0];
      const availableSeconds = oldest
        ? Math.max(0, (this.timeShiftAnchorTimestamp - oldest.timestamp) / 1000)
        : 0;
      this.selectedRewindSeconds = Math.min(TIME_SHIFT_MAX_SECONDS, availableSeconds);
      this.selectedHistoryTimestamp = this.timeShiftAnchorTimestamp - this.selectedRewindSeconds * 1000;
    }
    const meaningful = this.selectedRewindSeconds >= TIME_SHIFT_MIN_HOLD_SECONDS;
    this.state = "Idle";
    this.player.setTimeShiftVisual(false);
    this.ui.setTimeShiftEffect(false);
    if (!meaningful) {
      this.player.applyHistoricalPose(this.timeShiftOriginPosition, this.timeShiftOriginYaw);
      this.selectedRewindSeconds = 0;
      this.updateHud(now);
      return;
    }
    this.ui.playTimeShiftEffect();
    const safe = this.findSafeHistoricalSample(this.selectedHistoryTimestamp);
    if (safe) {
      const landing = this.realms.resolveAbilityLanding(safe.position);
      if (landing) {
        this.selectedHistoryTimestamp = safe.timestamp;
        this.player.applyHistoricalPose(landing.playerPosition, safe.yaw);
        this.recoverHistoricalHealth?.(safe.health);
      } else {
        this.player.applyHistoricalPose(this.timeShiftOriginPosition, this.timeShiftOriginYaw);
        this.selectedHistoryTimestamp = this.timeShiftAnchorTimestamp;
      }
    } else {
      this.player.applyHistoricalPose(this.timeShiftOriginPosition, this.timeShiftOriginYaw);
      this.selectedHistoryTimestamp = this.timeShiftAnchorTimestamp;
    }
    for (let index = this.history.length - 1; index >= 0; index -= 1) {
      if (this.history[index].timestamp <= this.selectedHistoryTimestamp) break;
      this.history.pop();
    }
    this.historySegment += 1;
    this.lastHistorySampleAt = Number.NEGATIVE_INFINITY;
    this.recordHistory(now, true);
    this.timeShiftCooldownDurationSeconds = TIME_SHIFT_COOLDOWN_SECONDS * this.realmCooldownMultiplier();
    this.timeShiftCooldownEndsAt = now + this.timeShiftCooldownDurationSeconds * 1000;
    this.timeShiftUses += 1;
    this.selectedRewindSeconds = 0;
    this.updateHud(now);
  }

  private applyHistoricalPoseAt(timestamp: number) {
    if (!this.history.length) return;
    let rightIndex = this.history.findIndex((sample) => sample.timestamp >= timestamp);
    if (rightIndex < 0) rightIndex = this.history.length - 1;
    if (rightIndex === 0) {
      const first = this.history[0];
      this.player.applyHistoricalPose(first.position, first.yaw);
      return;
    }
    const right = this.history[rightIndex];
    const left = this.history[rightIndex - 1];
    if (left.realm !== right.realm || left.segment !== right.segment) {
      const selected = timestamp < right.timestamp ? left : right;
      this.player.applyHistoricalPose(selected.position, selected.yaw);
      return;
    }
    const span = Math.max(.001, right.timestamp - left.timestamp);
    const amount = Math.max(0, Math.min(1, (timestamp - left.timestamp) / span));
    Vector3.LerpToRef(left.position, right.position, amount, this.rewindPosition);
    this.player.applyHistoricalPose(this.rewindPosition, lerpAngle(left.yaw, right.yaw, amount));
  }

  private findSafeHistoricalSample(timestamp: number) {
    let index = this.history.length - 1;
    while (index > 0 && this.history[index].timestamp > timestamp) index -= 1;
    for (; index >= 0; index -= 1) {
      const sample = this.history[index];
      if (sample.realm !== this.realms.realm) continue;
      if (this.realms.resolveAbilityLanding(sample.position)) return sample;
    }
    return null;
  }

  private hasUsableHistory() {
    if (this.history.length < 2) return false;
    return this.history[this.history.length - 1].timestamp - this.history[0].timestamp
      >= TIME_SHIFT_MIN_HOLD_SECONDS * 1000;
  }

  private recordHistory(now: number, forced = false) {
    if (!this.ready || this.state === "TimeShifting" || this.player.isFalling || this.realms.isTransitioning) return;
    if (!forced && now - this.lastHistorySampleAt < HISTORY_SAMPLE_INTERVAL_MS) return;
    this.history.push({
      timestamp: now,
      position: this.player.position.clone(),
      yaw: this.player.yaw,
      health: this.readPlayerHealth?.() ?? 0,
      realm: this.realms.realm,
      segment: this.historySegment,
    });
    while (this.history.length > TIME_SHIFT_MAX_HISTORY_SAMPLES) this.history.shift();
    this.lastHistorySampleAt = now;
    this.awaitingHistoryReseed = false;
    this.historySamplesRecorded += 1;
  }

  private reseedHistory(now: number) {
    this.history.length = 0;
    this.lastHistorySampleAt = Number.NEGATIVE_INFINITY;
    this.awaitingHistoryReseed = false;
    if (this.ready && this.player.canAcceptInput) this.recordHistory(now, true);
  }

  private cancelActiveAbility(finishMeaningfulTimeShift: boolean, now: number) {
    if (this.state === "BlinkTargeting") this.exitBlinkTargeting();
    else if (this.state === "TimeShifting") {
      if (finishMeaningfulTimeShift) this.finishTimeShift(now);
      else {
        this.state = "Idle";
        this.player.setTimeShiftVisual(false);
        this.ui.setTimeShiftEffect(false);
        this.player.applyHistoricalPose(this.timeShiftOriginPosition, this.timeShiftOriginYaw);
        this.selectedRewindSeconds = 0;
      }
    }
    this.canvas.style.cursor = "";
    this.rangeMarker.setEnabled(false);
    this.targetReticle.setEnabled(false);
    if (this.state !== "TimeShifting") {
      this.player.setTimeShiftVisual(false);
      this.ui.setTimeShiftEffect(false);
    }
  }

  private updateHud(now: number) {
    const blinkRemaining = this.cooldownRemaining(this.blinkCooldownEndsAt, now) / 1000;
    const timeRemaining = this.cooldownRemaining(this.timeShiftCooldownEndsAt, now) / 1000;
    this.ui.setAbilityHud(
      "W",
      this.state === "BlinkTargeting" ? "active" : blinkRemaining > 0 ? "cooldown" : "ready",
      blinkRemaining,
      this.blinkCooldownDurationSeconds,
    );
    this.ui.setAbilityHud(
      "E",
      this.state === "TimeShifting" ? "active" : timeRemaining > 0 ? "cooldown" : "ready",
      timeRemaining,
      this.timeShiftCooldownDurationSeconds,
      this.state === "TimeShifting" ? this.selectedRewindSeconds : null,
    );
  }

  private cooldownRemaining(deadline: number, now: number) {
    return Math.max(0, deadline - now);
  }

  private realmCooldownMultiplier() {
    return this.realms.realm === "TORN" ? .5 : 1;
  }
}

function lerpAngle(from: number, to: number, amount: number) {
  const delta = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + delta * amount;
}
