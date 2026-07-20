import { Color3, Constants, Mesh, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { AbilityController } from "./AbilityController";
import {
  CHAIN_EXECUTION_RANGE,
  CHAIN_EXECUTION_CHAIN_DELAY_MS,
  CHAIN_EXECUTION_COOLDOWN_SECONDS,
  CHAIN_EXECUTION_HEAL_PER_KILL,
  CHAIN_EXECUTION_MAX_KILLS,
} from "./AbilityConfig";
import { AbilityRouteResolver } from "./AbilityRouteResolver";
import type { EnemyController } from "./EnemyController";
import type { EnemyEncounterManager } from "./EnemyEncounterManager";
import type { PlayerCombatController } from "./PlayerCombatController";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

type ChainState = "IDLE" | "CHARGING" | "CHAINING";

type TrailSegment = { mesh: Mesh; material: StandardMaterial; endsAt: number };

/** Focused execution-only state machine; no combat or enemy disposal is owned here. */
export class ChainExecutionController {
  private readonly routes: AbilityRouteResolver;
  private state: ChainState = "IDLE";
  private ready = false;
  private cooldownEndsAt = 0;
  private cooldownDurationSeconds = CHAIN_EXECUTION_COOLDOWN_SECONDS;
  private token = "";
  private target: EnemyController | null = null;
  private targetLanding: Vector3 | null = null;
  private killed = 0;
  private nextActionAt = 0;
  private blinkChainImpactAt = 0;
  private pendingInitialBlink = false;
  private readonly trails: TrailSegment[] = [];
  private uses = 0;
  private lastAcquisitionDurationMs = 0;
  private maxAcquisitionDurationMs = 0;
  private acquisitionDurationTotalMs = 0;
  private acquisitionCount = 0;
  private lastCandidatesInspected = 0;
  private lastLandingProbes = 0;
  private chainTargetsSelected = 0;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly player: PlayerController,
    private readonly combat: PlayerCombatController,
    private readonly abilities: AbilityController,
    private readonly realms: RealmManager,
    private readonly enemies: EnemyEncounterManager,
    private readonly ui: UIManager,
  ) {
    this.routes = new AbilityRouteResolver(realms, (position, ignoredId) => enemies.isEnemyBodyBlocking(position, ignoredId));
    this.updateHud(performance.now());
  }

  get isInputLocked() { return this.state !== "IDLE"; }
  get isActive() { return this.state === "CHARGING" || this.state === "CHAINING"; }
  get activeState() { return this.state; }

  setReady(ready: boolean, now = performance.now()) {
    this.ready = ready;
    if (!ready) this.cancel(now);
    this.updateHud(now);
  }

  handleKeyDown(event: KeyboardEvent, now = performance.now()) {
    const key = event.key.toUpperCase();
    if (key !== "R") return this.isInputLocked;
    event.preventDefault();
    if (event.repeat || this.state !== "IDLE") return true;
    if (!this.ready || !this.player.canAcceptInput || this.abilities.isBlinkTargeting
      || this.realms.isTransitioning || this.realms.isCollapsing || this.combat.isDead) return true;
    const remaining = Math.max(0, this.cooldownEndsAt - now);
    if (remaining > 0) {
      this.ui.flashAbility("R");
      this.ui.showMessage(`CHAIN EXECUTION RECHARGING — ${(remaining / 1000).toFixed(1)}s`, 900, 2);
      return true;
    }
    this.resetAcquisitionDiagnostics();
    if (!this.beginRandomExecution(now, false)) {
      this.ui.showMessage("NO ENEMIES IN RANGE.", 1_050, 2);
      return true;
    }
    this.killed = 0;
    this.player.setAbilityLocked(true);
    this.player.setExecutionVisual(true);
    this.combat.setAbilityInvulnerable(true);
    this.ui.showMessage("CHAIN EXECUTION — ENGAGED", 850, 3);
    this.updateHud(now);
    return true;
  }

  handlePointerDown(_event: PointerEvent, _now = performance.now()) {
    return this.isInputLocked;
  }

  update(now: number) {
    if (this.disposed) return;
    this.updateTrails(now);
    if (this.isActive && (this.combat.isDead || this.realms.isTransitioning || this.realms.isCollapsing)) {
      this.cancel(now);
    } else if (this.state === "CHARGING") {
      this.updateCharge(now);
    } else if (this.state === "CHAINING" && now >= this.nextActionAt) {
      this.findAndBeginNextTarget(now);
    }
    this.updateHud(now);
  }

  onPlayerDeath(now = performance.now()) { this.cancel(now); }
  onRealmChanged(now = performance.now()) { this.cancel(now); }
  onLevelComplete(now = performance.now()) { this.cancel(now); this.ready = false; }

  shiftTimeline(pausedMilliseconds: number) {
    if (!Number.isFinite(pausedMilliseconds) || pausedMilliseconds <= 0) return;
    if (this.cooldownEndsAt > 0) this.cooldownEndsAt += pausedMilliseconds;
    if (this.nextActionAt > 0) this.nextActionAt += pausedMilliseconds;
    if (this.blinkChainImpactAt > 0) this.blinkChainImpactAt += pausedMilliseconds;
    for (const trail of this.trails) trail.endsAt += pausedMilliseconds;
  }

  debugLine(now = performance.now()) {
    const remaining = Math.max(0, this.cooldownEndsAt - now) / 1000;
    const average = this.acquisitionCount > 0 ? this.acquisitionDurationTotalMs / this.acquisitionCount : 0;
    return `Chain Execution: ${this.state} | ${this.killed}/${CHAIN_EXECUTION_MAX_KILLS} | cooldown ${remaining.toFixed(1)}s | uses ${this.uses} | acquire ${this.lastAcquisitionDurationMs.toFixed(2)}ms avg ${average.toFixed(2)} max ${this.maxAcquisitionDurationMs.toFixed(2)} | candidates ${this.lastCandidatesInspected} probes ${this.lastLandingProbes} targets ${this.chainTargetsSelected}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel(performance.now());
    for (const trail of this.trails) {
      trail.mesh.dispose(false, false);
      trail.material.dispose(false, false);
    }
    this.trails.length = 0;
  }

  private beginRandomExecution(now: number, chained: boolean) {
    const startedAt = performance.now();
    const candidates = this.enemies.getChainCandidates(this.player.position, CHAIN_EXECUTION_RANGE);
    const firstIndex = candidates.length > 0 ? Math.floor(Math.random() * candidates.length) : 0;
    let inspected = 0;
    let probes = 0;

    while (inspected < candidates.length) {
      const enemy = candidates[(firstIndex + inspected) % candidates.length];
      inspected += 1;
      const route = this.routes.resolveChainExecutionLanding(
        this.player.position,
        enemy.position,
        CHAIN_EXECUTION_RANGE,
        enemy.id,
      );
      probes += route.probes;
      if (!route.point) continue;
      const token = `chain-${now.toFixed(3)}-${Math.random().toString(36).slice(2)}`;
      const reserved = this.enemies.reserveChainEnemy(enemy.id, token);
      if (!reserved || !route.point) continue;
      this.token = token;
      this.target = reserved;
      this.targetLanding = route.point;
      this.state = "CHARGING";
      this.enemies.setChainHighlights(new Set());
      if (!chained) {
        this.pendingInitialBlink = true;
        this.player.faceTowards(reserved.position);
        this.blinkChainImpactAt = now + 110;
        this.recordAcquisition(startedAt, inspected, probes, true);
        return true;
      }
      this.pendingInitialBlink = false;
      const before = this.player.position.clone();
      this.player.blinkToSurface(route.point);
      this.player.faceTowards(reserved.position);
      this.player.playBlinkVisual(now);
      this.spawnTrail(before, this.player.position.clone(), now);
      this.blinkChainImpactAt = now + 65;
      this.recordAcquisition(startedAt, inspected, probes, true);
      return true;
    }
    this.recordAcquisition(startedAt, inspected, probes, false);
    return false;
  }

  private resetAcquisitionDiagnostics() {
    this.lastAcquisitionDurationMs = 0;
    this.maxAcquisitionDurationMs = 0;
    this.acquisitionDurationTotalMs = 0;
    this.acquisitionCount = 0;
    this.lastCandidatesInspected = 0;
    this.lastLandingProbes = 0;
    this.chainTargetsSelected = 0;
  }

  private recordAcquisition(startedAt: number, inspected: number, probes: number, selected: boolean) {
    const duration = performance.now() - startedAt;
    this.lastAcquisitionDurationMs = duration;
    this.maxAcquisitionDurationMs = Math.max(this.maxAcquisitionDurationMs, duration);
    this.acquisitionDurationTotalMs += duration;
    this.acquisitionCount += 1;
    this.lastCandidatesInspected = inspected;
    this.lastLandingProbes = probes;
    if (selected) this.chainTargetsSelected += 1;
  }

  private updateCharge(now: number) {
    if (!this.target || !this.targetLanding || !this.target.isAlive) {
      this.findAndBeginNextTarget(now);
      return;
    }
    if (this.blinkChainImpactAt > 0) {
      if (now >= this.blinkChainImpactAt) {
        if (this.pendingInitialBlink) {
          this.pendingInitialBlink = false;
          const before = this.player.position.clone();
          this.player.blinkToSurface(this.targetLanding);
          this.player.faceTowards(this.target.position);
          this.player.playBlinkVisual(now);
          this.spawnTrail(before, this.player.position.clone(), now);
          this.blinkChainImpactAt = now + 65;
        } else {
          this.blinkChainImpactAt = 0;
          this.impactTarget(now);
        }
      }
      return;
    }
    // Every endpoint was fully validated before reservation. Intermediate
    // world geometry is intentionally irrelevant to this supernatural jump.
    this.impactTarget(now);
  }

  private impactTarget(now: number) {
    if (!this.target) return;
    const targetId = this.target.id;
    const result = this.enemies.executeReservedEnemy(targetId, this.token, now);
    this.enemies.releaseChainReservations(this.token);
    this.player.playAttackAnimation("arc", now);
    if (result?.killed) {
      this.killed += 1;
      this.combat.restoreHealth(CHAIN_EXECUTION_HEAL_PER_KILL);
    }
    this.target = null;
    this.targetLanding = null;
    if (this.killed >= CHAIN_EXECUTION_MAX_KILLS) {
      this.finish(now);
      return;
    }
    this.state = "CHAINING";
    this.nextActionAt = now + CHAIN_EXECUTION_CHAIN_DELAY_MS;
  }

  private findAndBeginNextTarget(now: number) {
    if (!this.beginRandomExecution(now, true)) this.finish(now);
  }

  private finish(now: number) {
    this.enemies.releaseChainReservations(this.token);
    this.enemies.setChainHighlights(new Set());
    this.token = "";
    this.target = null;
    this.targetLanding = null;
    this.blinkChainImpactAt = 0;
    this.pendingInitialBlink = false;
    this.state = "IDLE";
    this.cooldownDurationSeconds = CHAIN_EXECUTION_COOLDOWN_SECONDS * (this.realms.realm === "TORN" ? .5 : 1);
    this.cooldownEndsAt = now + this.cooldownDurationSeconds * 1000;
    this.uses += 1;
    this.player.setAbilityLocked(false);
    this.player.setExecutionVisual(false);
    this.combat.setAbilityInvulnerable(false);
    this.canvas.style.cursor = "";
    this.ui.showMessage(`CHAIN EXECUTION — ${this.killed} ELIMINATED`, 1_000, 3);
  }

  private cancel(now: number) {
    this.enemies.releaseChainReservations(this.token);
    this.enemies.setChainHighlights(new Set());
    this.token = "";
    this.target = null;
    this.targetLanding = null;
    this.blinkChainImpactAt = 0;
    this.pendingInitialBlink = false;
    this.state = "IDLE";
    this.player.setAbilityLocked(false);
    this.player.setExecutionVisual(false);
    this.combat.setAbilityInvulnerable(false);
    this.canvas.style.cursor = "";
    this.updateHud(now);
  }

  private spawnTrail(from: Vector3, to: Vector3, now: number) {
    if (Vector3.DistanceSquared(from, to) < .02) return;
    const mesh = MeshBuilder.CreateTube("chain-execution-trail", {
      path: [from.add(new Vector3(0, -.58, 0)), to.add(new Vector3(0, -.58, 0))],
      radius: .09,
      tessellation: 6,
      cap: Mesh.CAP_ALL,
    }, this.scene);
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.renderingGroupId = 2;
    mesh.metadata = { abilityVisual: true, cameraOccluder: false };
    const material = new StandardMaterial("chain-execution-trail-material", this.scene);
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.alphaMode = Constants.ALPHA_ADD;
    material.emissiveColor = new Color3(.35, .9, 1);
    material.alpha = .72;
    mesh.material = material;
    this.trails.push({ mesh, material, endsAt: now + 220 });
  }

  private updateTrails(now: number) {
    for (let index = this.trails.length - 1; index >= 0; index -= 1) {
      const trail = this.trails[index];
      if (now < trail.endsAt) {
        trail.material.alpha = Math.max(0, (trail.endsAt - now) / 220) * .72;
        continue;
      }
      trail.mesh.dispose(false, false);
      trail.material.dispose(false, false);
      this.trails.splice(index, 1);
    }
  }

  private updateHud(now: number) {
    const cooldown = Math.max(0, this.cooldownEndsAt - now) / 1000;
    if (this.state === "CHARGING" || this.state === "CHAINING") {
      this.ui.setAbilityHud("R", "active", 0, 0, null, { statusText: "CHARGING", durationText: `${this.killed}/${CHAIN_EXECUTION_MAX_KILLS}` });
    } else if (cooldown > 0) {
      this.ui.setAbilityHud("R", "cooldown", cooldown, this.cooldownDurationSeconds, null, { statusText: "RECHARGING" });
    } else {
      this.ui.setAbilityHud("R", "ready", 0, 0, null, { statusText: "READY" });
    }
  }
}
