import { Color3, Constants, Mesh, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import {
  GROUND_SLAM_CHANNEL_MS,
  GROUND_SLAM_COOLDOWN_SECONDS,
  GROUND_SLAM_FINAL_DAMAGE,
  GROUND_SLAM_FINAL_KNOCKBACK,
  GROUND_SLAM_FINAL_SLOW_MS,
  GROUND_SLAM_NORMAL_KNOCKBACK,
  GROUND_SLAM_NORMAL_SLOW_MS,
  GROUND_SLAM_PULSE_COUNT,
  GROUND_SLAM_PULSE_INTERVAL_MS,
  GROUND_SLAM_PULSE_RADII,
  GROUND_SLAM_SLOW_MULTIPLIER,
} from "./AbilityConfig";
import type { EnemyEncounterManager } from "./EnemyEncounterManager";
import type { PlayerCombatController } from "./PlayerCombatController";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

type SlamState = "IDLE" | "CHANNELING";
type PulseVisual = { mesh: Mesh; material: StandardMaterial; startedAt: number; endsAt: number; finalScale: number };

/** Deterministic six-pulse channel state machine for the E ability. */
export class GroundSlamController {
  private state: SlamState = "IDLE";
  private ready = false;
  private cooldownEndsAt = 0;
  private cooldownDurationSeconds = GROUND_SLAM_COOLDOWN_SECONDS;
  private channelStartedAt = 0;
  private emittedPulses = 0;
  private readonly channelOrigin = Vector3.Zero();
  private readonly visuals: PulseVisual[] = [];
  private casts = 0;
  private interrupted = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly player: PlayerController,
    private readonly combat: PlayerCombatController,
    private readonly realms: RealmManager,
    private readonly enemies: EnemyEncounterManager,
    private readonly ui: UIManager,
  ) { this.updateHud(performance.now()); }

  get isChanneling() { return this.state === "CHANNELING"; }

  setReady(ready: boolean, now = performance.now()) {
    this.ready = ready;
    if (!ready) this.cancel(false, now);
    this.updateHud(now);
  }

  handleKeyDown(event: KeyboardEvent, now = performance.now()) {
    const key = event.key.toUpperCase();
    if (this.isChanneling) {
      event.preventDefault();
      return true;
    }
    if (key !== "E") return false;
    event.preventDefault();
    if (event.repeat || !this.ready || !this.player.canAcceptInput || this.combat.isDead
      || this.realms.isTransitioning || this.realms.isCollapsing) return true;
    const remaining = Math.max(0, this.cooldownEndsAt - now);
    if (remaining > 0) {
      this.ui.showMessage(`REPULSOR EMISSION RECHARGING — ${(remaining / 1000).toFixed(1)}s`, 900);
      return true;
    }
    this.begin(now);
    return true;
  }

  cancelForMovement(now = performance.now()) {
    if (!this.isChanneling) return false;
    this.cancel(true, now);
    return true;
  }

  update(now: number) {
    if (this.disposed) return;
    this.updateVisuals(now);
    if (this.isChanneling) {
      if (this.combat.isDead || this.realms.isTransitioning || this.realms.isCollapsing) {
        this.cancel(false, now);
      } else {
        while (this.emittedPulses < GROUND_SLAM_PULSE_COUNT
          && now >= this.channelStartedAt + (this.emittedPulses + 1) * GROUND_SLAM_PULSE_INTERVAL_MS) {
          this.emittedPulses += 1;
          this.emitPulse(this.emittedPulses, now);
        }
        if (this.emittedPulses >= GROUND_SLAM_PULSE_COUNT) this.complete(now);
      }
    }
    this.updateHud(now);
  }

  onPlayerDeath(now = performance.now()) { this.cancel(false, now); }
  onRealmChanged(now = performance.now()) { this.cancel(false, now); }
  onRealmCollapse(now = performance.now()) { this.cancel(false, now); }
  onLevelComplete(now = performance.now()) { this.cancel(false, now); this.ready = false; }
  onFocusLost(now = performance.now()) { this.cancel(false, now); }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0) return;
    if (this.cooldownEndsAt > 0) this.cooldownEndsAt += pausedMilliseconds;
    if (this.channelStartedAt > 0) this.channelStartedAt += pausedMilliseconds;
    for (const visual of this.visuals) {
      visual.startedAt += pausedMilliseconds;
      visual.endsAt += pausedMilliseconds;
    }
  }

  triggerForValidation(now = performance.now()) {
    if (!this.ready || this.combat.isDead || this.realms.isTransitioning || this.realms.isCollapsing) return false;
    this.cooldownEndsAt = 0;
    if (this.isChanneling) this.cancel(false, now);
    if (!this.player.canAcceptInput) return false;
    this.begin(now);
    return true;
  }

  debugLine(now = performance.now()) {
    const remaining = Math.max(0, this.cooldownEndsAt - now) / 1000;
    return `Repulsor Emission: ${this.state} | pulses ${this.emittedPulses}/${GROUND_SLAM_PULSE_COUNT} | cooldown ${remaining.toFixed(1)}s | casts ${this.casts} interrupted ${this.interrupted}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel(false, performance.now());
    for (const visual of this.visuals) this.disposeVisual(visual);
    this.visuals.length = 0;
  }

  private begin(now: number) {
    this.player.stop();
    this.player.setAbilityLocked(true);
    this.player.playAttackAnimation("arc", now);
    this.state = "CHANNELING";
    this.channelStartedAt = now;
    this.channelOrigin.copyFrom(this.player.position);
    this.emittedPulses = 0;
    this.cooldownDurationSeconds = GROUND_SLAM_COOLDOWN_SECONDS * (this.realms.realm === "TORN" ? .5 : 1);
    this.cooldownEndsAt = now + this.cooldownDurationSeconds * 1000;
    this.casts += 1;
    this.ui.setGroundSlamChannel(true, 0, GROUND_SLAM_CHANNEL_MS / 1000);
    this.updateHud(now);
  }

  private emitPulse(index: number, now: number) {
    const final = index === GROUND_SLAM_PULSE_COUNT;
    const radius = GROUND_SLAM_PULSE_RADII[index - 1];
    this.spawnRing(radius, final, now);
    if (final) this.spawnRing(radius * .78, true, now);
    this.enemies.applyGroundSlamPulse(
      this.channelOrigin,
      radius,
      final ? GROUND_SLAM_FINAL_KNOCKBACK : GROUND_SLAM_NORMAL_KNOCKBACK,
      GROUND_SLAM_SLOW_MULTIPLIER,
      final ? GROUND_SLAM_FINAL_SLOW_MS : GROUND_SLAM_NORMAL_SLOW_MS,
      final ? GROUND_SLAM_FINAL_DAMAGE : 0,
      now,
    );
  }

  private complete(now: number) {
    this.state = "IDLE";
    this.player.setAbilityLocked(false);
    this.ui.setGroundSlamChannel(false);
    this.updateHud(now);
  }

  private cancel(showMessage: boolean, now: number) {
    if (!this.isChanneling) return;
    this.state = "IDLE";
    this.player.setAbilityLocked(false);
    this.ui.setGroundSlamChannel(false);
    if (showMessage) {
      this.interrupted += 1;
      this.ui.showMessage("REPULSOR EMISSION INTERRUPTED", 1_000, 3);
    }
    this.updateHud(now);
  }

  private spawnRing(radius: number, final: boolean, now: number) {
    const mesh = MeshBuilder.CreateTorus(`ground-slam-pulse-${this.casts}-${this.emittedPulses}`, {
      diameter: 2,
      thickness: final ? .2 : .11,
      tessellation: 72,
    }, this.scene);
    mesh.position.set(this.channelOrigin.x, this.channelOrigin.y - .88, this.channelOrigin.z);
    mesh.scaling.setAll(.12);
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.renderingGroupId = 2;
    mesh.metadata = { abilityVisual: true, cameraOccluder: false };
    const material = new StandardMaterial(`ground-slam-pulse-material-${this.casts}-${this.emittedPulses}`, this.scene);
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.alphaMode = Constants.ALPHA_ADD;
    material.emissiveColor = final ? new Color3(.95, .38, 1) : new Color3(.2, .72, 1);
    material.alpha = final ? .96 : .72;
    mesh.material = material;
    this.visuals.push({ mesh, material, startedAt: now, endsAt: now + GROUND_SLAM_PULSE_INTERVAL_MS, finalScale: radius });
  }

  private updateVisuals(now: number) {
    for (let index = this.visuals.length - 1; index >= 0; index -= 1) {
      const visual = this.visuals[index];
      const progress = Math.max(0, Math.min(1, (now - visual.startedAt) / (visual.endsAt - visual.startedAt)));
      visual.mesh.scaling.setAll(.12 + (visual.finalScale - .12) * progress);
      visual.material.alpha = (1 - progress) * .8;
      if (now < visual.endsAt) continue;
      this.disposeVisual(visual);
      this.visuals.splice(index, 1);
    }
  }

  private disposeVisual(visual: PulseVisual) {
    visual.mesh.dispose(false, false);
    visual.material.dispose(false, false);
  }

  private updateHud(now: number) {
    const cooldown = Math.max(0, this.cooldownEndsAt - now) / 1000;
    if (this.isChanneling) {
      const elapsed = Math.max(0, Math.min(GROUND_SLAM_CHANNEL_MS, now - this.channelStartedAt));
      this.ui.setAbilityHud("E", "active", 0, 0, elapsed / 1000, {
        statusText: "CHANNELING",
        durationText: `${(elapsed / 1000).toFixed(1)} / 3.0s`,
      });
      this.ui.setGroundSlamChannel(true, elapsed / GROUND_SLAM_CHANNEL_MS, (GROUND_SLAM_CHANNEL_MS - elapsed) / 1000);
    } else if (cooldown > 0) {
      this.ui.setAbilityHud("E", "cooldown", cooldown, this.cooldownDurationSeconds, null, { statusText: "RECHARGING" });
    } else {
      this.ui.setAbilityHud("E", "ready", 0, 0, null, { statusText: "READY" });
    }
  }
}
