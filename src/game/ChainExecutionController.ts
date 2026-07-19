import { Color3, Constants, Mesh, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { AbilityController } from "./AbilityController";
import {
  BLINK_RANGE,
  CHAIN_EXECUTION_CHAIN_DELAY_MS,
  CHAIN_EXECUTION_COOLDOWN_SECONDS,
  CHAIN_EXECUTION_HEAL_PER_KILL,
  CHAIN_EXECUTION_INITIAL_SPEED_MULTIPLIER,
  CHAIN_EXECUTION_MAX_KILLS,
} from "./AbilityConfig";
import { AbilityRouteResolver } from "./AbilityRouteResolver";
import type { EnemyController } from "./EnemyController";
import type { EnemyEncounterManager } from "./EnemyEncounterManager";
import type { PlayerCombatController } from "./PlayerCombatController";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

type ChainState = "IDLE" | "TARGETING" | "CHARGING" | "CHAINING";

type TrailSegment = { mesh: Mesh; material: StandardMaterial; endsAt: number };

/** Focused execution-only state machine; no combat or enemy disposal is owned here. */
export class ChainExecutionController {
  private readonly routes: AbilityRouteResolver;
  private state: ChainState = "IDLE";
  private ready = false;
  private cooldownEndsAt = 0;
  private token = "";
  private target: EnemyController | null = null;
  private targetLanding: Vector3 | null = null;
  private readonly candidateIds = new Set<string>();
  private killed = 0;
  private nextActionAt = 0;
  private blinkChainImpactAt = 0;
  private lastUpdatedAt = performance.now();
  private lastCandidateUpdateAt = 0;
  private readonly trails: TrailSegment[] = [];
  private uses = 0;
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
    if (key === "ESCAPE" && this.state === "TARGETING") {
      event.preventDefault();
      this.cancel(now);
      return true;
    }
    if (key !== "R") return this.isInputLocked;
    event.preventDefault();
    if (event.repeat || this.state !== "IDLE") return true;
    if (!this.ready || !this.player.canAcceptInput || this.abilities.isBlinkTargeting || this.abilities.isTimeShifting
      || this.realms.isTransitioning || this.realms.isCollapsing || this.combat.isDead) return true;
    const remaining = Math.max(0, this.cooldownEndsAt - now);
    if (remaining > 0) {
      this.ui.flashAbility("R");
      this.ui.showMessage(`CHAIN EXECUTION RECHARGING — ${(remaining / 1000).toFixed(1)}s`, 900, 2);
      return true;
    }
    this.state = "TARGETING";
    this.killed = 0;
    this.player.setAbilityLocked(true);
    this.player.setExecutionVisual(true);
    this.refreshCandidates(now, true);
    if (!this.candidateIds.size) {
      this.ui.showMessage("CHAIN EXECUTION — NO REACHABLE TARGET", 1_050, 2);
      this.cancel(now);
      return true;
    }
    this.canvas.style.cursor = "crosshair";
    this.ui.showMessage("CHAIN EXECUTION — SELECT A HIGHLIGHTED TARGET", 1_050, 3);
    this.updateHud(now);
    return true;
  }

  handlePointerDown(event: PointerEvent, now = performance.now()) {
    if (this.state !== "TARGETING") return this.isInputLocked;
    event.preventDefault();
    event.stopPropagation();
    if (event.button === 2) {
      this.cancel(now);
      return true;
    }
    if (event.button !== 0) return true;
    this.refreshCandidates(now, true);
    const target = this.enemies.pickChainTarget(event.clientX, event.clientY, this.canvas, this.candidateIds);
    if (!target || !this.candidateIds.has(target.id)) {
      this.ui.showMessage("CHAIN EXECUTION — SELECT A HIGHLIGHTED TARGET", 800, 2);
      return true;
    }
    this.beginExecution(target, now);
    return true;
  }

  update(now: number) {
    if (this.disposed) return;
    const delta = Math.min(.05, Math.max(0, now - this.lastUpdatedAt) / 1000);
    this.lastUpdatedAt = now;
    this.updateTrails(now);
    if (this.state === "TARGETING") this.refreshCandidates(now);
    if (this.isActive && (this.combat.isDead || this.realms.isTransitioning || this.realms.isCollapsing)) {
      this.cancel(now);
    } else if (this.state === "CHARGING") {
      this.updateCharge(delta, now);
    } else if (this.state === "CHAINING" && now >= this.nextActionAt) {
      this.findAndBeginNextTarget(now);
    }
    this.updateHud(now);
  }

  onPlayerDeath(now = performance.now()) { this.cancel(now); }
  onRealmChanged(now = performance.now()) { this.cancel(now); }
  onLevelComplete(now = performance.now()) { this.cancel(now); this.ready = false; }

  debugLine(now = performance.now()) {
    const remaining = Math.max(0, this.cooldownEndsAt - now) / 1000;
    return `Chain Execution: ${this.state} | ${this.killed}/${CHAIN_EXECUTION_MAX_KILLS} | candidates ${this.candidateIds.size} | cooldown ${remaining.toFixed(1)}s | uses ${this.uses}`;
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

  private refreshCandidates(now: number, force = false) {
    if (!force && now - this.lastCandidateUpdateAt < 120) return;
    this.lastCandidateUpdateAt = now;
    this.candidateIds.clear();
    for (const enemy of this.enemies.getChainCandidates(this.player.position, BLINK_RANGE)) {
      const route = this.routes.resolve(this.player.position, enemy.position, BLINK_RANGE, enemy.id);
      if (route.reachedDestination) this.candidateIds.add(enemy.id);
    }
    this.enemies.setChainHighlights(this.candidateIds);
    if (this.state === "TARGETING" && !this.candidateIds.size) this.cancel(now);
  }

  private beginExecution(target: EnemyController, now: number) {
    const route = this.routes.resolve(this.player.position, target.position, BLINK_RANGE, target.id);
    if (!route.point || !route.reachedDestination) {
      this.refreshCandidates(now, true);
      this.ui.showMessage("CHAIN EXECUTION — TARGET PATH LOST", 850, 2);
      return;
    }
    this.token = `chain-${now.toFixed(3)}-${Math.random().toString(36).slice(2)}`;
    const reserved = this.enemies.reserveChainEnemy(target.id, this.token);
    if (!reserved) {
      this.refreshCandidates(now, true);
      return;
    }
    this.target = reserved;
    this.targetLanding = route.point;
    this.state = "CHARGING";
    this.enemies.setChainHighlights(new Set());
    this.combat.setAbilityInvulnerable(true);
    this.player.faceTowards(target.position);
    this.updateHud(now);
  }

  private updateCharge(deltaSeconds: number, now: number) {
    if (!this.target || !this.targetLanding || !this.target.isAlive) {
      this.findAndBeginNextTarget(now);
      return;
    }
    if (this.blinkChainImpactAt > 0) {
      if (now >= this.blinkChainImpactAt) {
        this.blinkChainImpactAt = 0;
        this.impactTarget(now);
      }
      return;
    }
    const before = this.player.position.clone();
    const offset = this.targetLanding.subtract(before);
    offset.y = 0;
    const remaining = offset.length();
    const step = this.player.moveSpeed * CHAIN_EXECUTION_INITIAL_SPEED_MULTIPLIER * deltaSeconds;
    if (remaining > .13 && step > 0) {
      const direction = offset.scale(1 / remaining);
      const next = before.add(direction.scale(Math.min(step, remaining)));
      const landing = this.realms.resolveAbilityLanding(next);
      if (!landing || this.enemies.isEnemyBodyBlocking(landing.playerPosition, this.target.id)) {
        this.cancel(now);
        return;
      }
      this.player.moveForAbility(landing.point);
      this.player.faceTowards(this.target.position);
      this.spawnTrail(before, this.player.position.clone(), now);
      return;
    }
    this.player.moveForAbility(this.targetLanding);
    this.player.faceTowards(this.target.position);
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
    for (const enemy of this.enemies.getChainCandidates(this.player.position, BLINK_RANGE)) {
      const route = this.routes.resolve(this.player.position, enemy.position, BLINK_RANGE, enemy.id);
      if (!route.point || !route.reachedDestination) continue;
      const token = `chain-${now.toFixed(3)}-${Math.random().toString(36).slice(2)}`;
      const reserved = this.enemies.reserveChainEnemy(enemy.id, token);
      if (!reserved) continue;
      this.token = token;
      this.target = reserved;
      this.targetLanding = route.point;
      const before = this.player.position.clone();
      this.player.blinkToSurface(route.point);
      this.player.faceTowards(reserved.position);
      this.player.playBlinkVisual(now);
      this.spawnTrail(before, this.player.position.clone(), now);
      this.state = "CHARGING";
      this.blinkChainImpactAt = now + 65;
      return;
    }
    this.finish(now);
  }

  private finish(now: number) {
    this.enemies.releaseChainReservations(this.token);
    this.enemies.setChainHighlights(new Set());
    this.token = "";
    this.target = null;
    this.targetLanding = null;
    this.blinkChainImpactAt = 0;
    this.state = "IDLE";
    this.cooldownEndsAt = now + CHAIN_EXECUTION_COOLDOWN_SECONDS * 1000;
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
    this.candidateIds.clear();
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
    if (this.state === "TARGETING") {
      this.ui.setAbilityHud("R", "active", 0, 0, null, { statusText: "TARGETING", durationText: `${this.candidateIds.size} TARGETS` });
    } else if (this.state === "CHARGING" || this.state === "CHAINING") {
      this.ui.setAbilityHud("R", "active", 0, 0, null, { statusText: "CHARGING", durationText: `${this.killed}/${CHAIN_EXECUTION_MAX_KILLS}` });
    } else if (cooldown > 0) {
      this.ui.setAbilityHud("R", "cooldown", cooldown, CHAIN_EXECUTION_COOLDOWN_SECONDS, null, { statusText: "RECHARGING" });
    } else {
      this.ui.setAbilityHud("R", "ready", 0, 0, null, { statusText: "READY" });
    }
  }
}
