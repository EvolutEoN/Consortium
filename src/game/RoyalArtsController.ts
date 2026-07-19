import { Color3, Constants, Mesh, MeshBuilder, StandardMaterial } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import {
  CLEANSE_CHARGE_COOLDOWN_MS,
  CLEANSE_CHARGE_DURATION_MS,
  SCAN_COOLDOWN_MS,
  SCAN_REVEAL_DURATION_MS,
} from "./RoyalArtsConfig";
import { TreeCrystalPuzzle } from "./TreeCrystalPuzzle";
import type { UIManager } from "./UIManager";

type CrystalPointer = { treeId: string; index: number };
type CleanseChargeState = "ready" | "active" | "cooldown";

export class RoyalArtsController {
  private scanRevealEndsAt = 0;
  private scanCooldownEndsAt = 0;
  private scanTreeId: string | null = null;
  private scanActivationCount = 0;
  private scanRejectedPressCount = 0;
  private cleanseState: CleanseChargeState = "ready";
  private cleanseActiveEndsAt = 0;
  private cleanseCooldownEndsAt = 0;
  private cleanseActivationCount = 0;
  private cleanseRejectedPressCount = 0;
  private lastCrystalResult = "none";
  private hovered: CrystalPointer | null = null;
  private readonly auraMeshes: Mesh[];
  private readonly auraMaterial: StandardMaterial;
  private readonly scanPulse: Mesh;
  private readonly scanPulseMaterial: StandardMaterial;
  private scanPulseStartsAt = 0;
  private scanPulseEndsAt = 0;
  private levelFinished = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly player: PlayerController,
    private readonly realms: RealmManager,
    private readonly puzzle: TreeCrystalPuzzle,
    private readonly ui: UIManager,
  ) {
    const aura = this.createAura();
    this.auraMeshes = aura.meshes;
    this.auraMaterial = aura.material;
    const pulse = this.createScanPulse();
    this.scanPulse = pulse.mesh;
    this.scanPulseMaterial = pulse.material;
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
  }

  get isCleanseChargeActive() {
    return this.cleanseState === "active" && performance.now() < this.cleanseActiveEndsAt;
  }

  update(now = performance.now()) {
    if (this.scanTreeId && now >= this.scanRevealEndsAt) this.scanTreeId = null;
    this.advanceCleanseState(now);
    if (!this.player.canAcceptInput || this.realms.realm !== "MAIN" || !this.isCleanseChargeActiveAt(now)) {
      this.clearHover();
    } else {
      this.refreshHover(now);
    }
    this.updateAura(now);
    this.updateScanPulse(now);
    this.ui.setRoyalArtStatus(this.scanStatus(now), this.cleanseStatus(now));
  }

  debugLine(now = performance.now()) {
    const aura = this.auraMeshes.some((mesh) => mesh.isEnabled());
    return `Royal Arts: scan ${this.scanStatus(now)} tree ${this.scanTreeId ?? "-"} deadlines ${this.scanRevealEndsAt.toFixed(0)}/${this.scanCooldownEndsAt.toFixed(0)} uses ${this.scanActivationCount} rejects ${this.scanRejectedPressCount} | charge ${this.cleanseStatus(now)} deadlines ${this.cleanseActiveEndsAt.toFixed(0)}/${this.cleanseCooldownEndsAt.toFixed(0)} aura ${aura} uses ${this.cleanseActivationCount} rejects ${this.cleanseRejectedPressCount} click ${this.lastCrystalResult}`;
  }

  isCrystalUnderPointer() { return this.pickCrystal() !== null; }

  tryScan() {
    const now = performance.now();
    if (!this.player.canAcceptInput || this.realms.isTransitioning || this.levelFinished) return;
    if (this.realms.realm !== "TORN") {
      this.ui.showMessage("PRISM SIGHT RESPONDS ONLY IN THE TORN REALM", 1500);
      return;
    }
    if (now < this.scanRevealEndsAt) { this.scanRejectedPressCount += 1; this.ui.showMessage("Scan reveal is already active"); return; }
    if (now < this.scanCooldownEndsAt) { this.scanRejectedPressCount += 1; this.ui.showMessage("Scan is recharging"); return; }

    this.scanRevealEndsAt = 0;
    this.scanCooldownEndsAt = now + SCAN_COOLDOWN_MS;
    this.scanTreeId = null;
    this.scanActivationCount += 1;
    this.startScanPulse(now);

    const tree = this.puzzle.nearestUncleansed(this.player.position, this.puzzle.scanRadius);
    if (!tree || !this.puzzle.scan(tree.id, now)) {
      this.ui.showMessage("NO CORRUPTION SIGNATURE DETECTED", 1500);
      return;
    }

    this.scanRevealEndsAt = now + SCAN_REVEAL_DURATION_MS;
    this.scanTreeId = tree.id;
    this.ui.showMessage("SCAN COMPLETE — REMEMBER THE ACTIVE CORES");
  }

  tryActivateCleanseCharge() {
    const now = performance.now();
    if (!this.player.canAcceptInput || this.realms.isTransitioning || this.levelFinished) return;
    this.advanceCleanseState(now);
    if (this.puzzle.isComplete) { this.ui.showMessage("The forest is already stabilized"); return; }
    if (this.cleanseState === "active") { this.cleanseRejectedPressCount += 1; this.ui.showMessage("Cleanse Charge is already active"); return; }
    if (this.cleanseState === "cooldown") { this.cleanseRejectedPressCount += 1; this.ui.showMessage("Cleanse Charge is recharging"); return; }
    this.cleanseState = "active";
    this.cleanseActiveEndsAt = now + CLEANSE_CHARGE_DURATION_MS;
    this.cleanseCooldownEndsAt = 0;
    this.cleanseActivationCount += 1;
    this.setAuraEnabled(true);
    this.ui.showMessage("CLEANSE CHARGE ACTIVE — LEFT-CLICK A NEARBY CORE", 1500);
  }

  tryCrystalClick() {
    const now = performance.now();
    if (!this.player.canAcceptInput || this.realms.isTransitioning || this.levelFinished || this.puzzle.isComplete) return false;
    const hit = this.pickCrystal();
    if (!hit) return false;
    this.advanceCleanseState(now);
    if (!this.isCleanseChargeActiveAt(now)) {
      this.ui.showMessage("Royal Art 2 — Cleanse Charge is required");
      return true;
    }
    if (this.realms.realm !== "MAIN") {
      this.ui.showMessage("Cleanse cores can only be broken in the Main Realm");
      return true;
    }
    if (!this.puzzle.isInRange(hit.treeId, this.player.position, this.puzzle.cleanseRadius)) {
      this.ui.showMessage("Move closer to that crystal core");
      return true;
    }

    const outcome = this.puzzle.cleanse(hit.treeId, hit.index, now);
    this.lastCrystalResult = `${hit.treeId}#${hit.index}:${outcome}`;
    this.clearHover();
    if (outcome === "correct") { this.ui.showMessage("CORE SHATTERED"); return true; }
    if (outcome === "cleansed") {
      if (this.scanTreeId === hit.treeId) {
        this.scanRevealEndsAt = 0;
        this.scanTreeId = null;
      }
      this.ui.showMessage(`TREE CLEANSED — ${this.puzzle.totalCleansed} / 5`);
      return true;
    }
    if (outcome === "wrong") {
      if (this.scanTreeId === hit.treeId) {
        this.scanRevealEndsAt = 0;
        this.scanTreeId = null;
      }
      this.ui.showMessage("WRONG CORE — PATTERN CHANGED. RETURN TO THE TORN REALM AND SCAN AGAIN", 1800);
      return true;
    }
    this.ui.showMessage("That core cannot be cleansed yet");
    return true;
  }

  onPlayerDeath(now = performance.now()) {
    this.advanceCleanseState(now);
    if (this.cleanseState === "active") this.beginCleanseCooldown(now);
    this.clearHover();
    this.setAuraEnabled(false);
  }

  onRealmCollapse(now = performance.now()) {
    this.onPlayerDeath(now);
    this.scanRevealEndsAt = 0;
    this.scanTreeId = null;
    this.puzzle.clearScanReveals();
  }

  onLevelComplete() {
    this.levelFinished = true;
    this.scanRevealEndsAt = 0;
    this.scanCooldownEndsAt = 0;
    this.scanTreeId = null;
    this.cleanseState = "ready";
    this.cleanseActiveEndsAt = 0;
    this.cleanseCooldownEndsAt = 0;
    this.puzzle.clearScanReveals();
    this.clearHover();
    this.setAuraEnabled(false);
    this.scanPulse.setEnabled(false);
    this.scanPulseEndsAt = 0;
    this.ui.setRoyalArtStatus("READY", "READY");
  }

  dispose() {
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    for (const mesh of this.auraMeshes) mesh.dispose(false, false);
    this.auraMaterial.dispose(true, true);
    this.scanPulse.dispose(false, false);
    this.scanPulseMaterial.dispose(true, true);
  }

  private readonly onPointerMove = () => this.refreshHover(performance.now());
  private readonly onPointerLeave = () => this.clearHover();

  private refreshHover(now: number) {
    if (!this.player.canAcceptInput
      || this.realms.realm !== "MAIN"
      || this.puzzle.isComplete
      || !this.isCleanseChargeActiveAt(now)) {
      this.clearHover();
      return;
    }
    const hit = this.pickCrystal();
    if (!hit
      || !this.puzzle.isInRange(hit.treeId, this.player.position, this.puzzle.cleanseRadius)
      || !this.puzzle.canTarget(hit.treeId, hit.index)) {
      this.clearHover();
      return;
    }
    this.hovered = hit;
    this.puzzle.setHovered(hit.treeId, hit.index);
  }

  private clearHover() {
    if (!this.hovered) return;
    this.hovered = null;
    this.puzzle.setHovered(null, null);
  }

  private pickCrystal(): CrystalPointer | null {
    if (this.ui.containsScreenPoint(this.scene.pointerX, this.scene.pointerY)) return null;
    const hit = this.scene.pick(this.scene.pointerX, this.scene.pointerY, (mesh) => (
      mesh.isEnabled() && mesh.isVisible && mesh.metadata?.crystal === true
    ));
    if (!hit?.hit || !hit.pickedMesh) return null;
    const metadata = hit.pickedMesh.metadata as { treeId?: string; crystalIndex?: number } | undefined;
    if (!metadata?.treeId || typeof metadata.crystalIndex !== "number") return null;
    return { treeId: metadata.treeId, index: metadata.crystalIndex };
  }

  private advanceCleanseState(now: number) {
    if (this.cleanseState === "active" && now >= this.cleanseActiveEndsAt) {
      const scheduledCooldownStart = this.cleanseActiveEndsAt;
      this.cleanseState = "cooldown";
      this.cleanseActiveEndsAt = 0;
      this.cleanseCooldownEndsAt = scheduledCooldownStart + CLEANSE_CHARGE_COOLDOWN_MS;
      this.clearHover();
      this.setAuraEnabled(false);
    }
    if (this.cleanseState === "cooldown" && now >= this.cleanseCooldownEndsAt) {
      this.cleanseState = "ready";
      this.cleanseCooldownEndsAt = 0;
    }
  }

  private beginCleanseCooldown(now: number) {
    this.cleanseState = "cooldown";
    this.cleanseActiveEndsAt = 0;
    this.cleanseCooldownEndsAt = now + CLEANSE_CHARGE_COOLDOWN_MS;
  }

  private scanStatus(now: number) {
    if (now < this.scanRevealEndsAt) return `REVEALING — ${seconds(this.scanRevealEndsAt - now)}`;
    if (now < this.scanCooldownEndsAt) return `COOLDOWN — ${seconds(this.scanCooldownEndsAt - now)}`;
    return "READY";
  }

  private cleanseStatus(now: number) {
    if (this.cleanseState === "active" && now < this.cleanseActiveEndsAt) {
      return `ACTIVE — ${seconds(this.cleanseActiveEndsAt - now)}`;
    }
    if (this.cleanseState === "cooldown" && now < this.cleanseCooldownEndsAt) {
      return `COOLDOWN — ${seconds(this.cleanseCooldownEndsAt - now)}`;
    }
    return "READY";
  }

  private isCleanseChargeActiveAt(now: number) {
    return this.cleanseState === "active" && now < this.cleanseActiveEndsAt;
  }

  private createAura() {
    const material = new StandardMaterial("cleanse-charge-aura-material", this.scene);
    material.diffuseColor = Color3.FromHexString("#2B1263");
    material.emissiveColor = Color3.FromHexString("#A56BFF");
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alphaMode = Constants.ALPHA_ADD;
    material.alpha = .72;

    const lower = MeshBuilder.CreateTorus("cleanse-charge-aura-lower", {
      diameter: 1.5,
      thickness: .075,
      tessellation: 28,
    }, this.scene);
    lower.parent = this.player.mesh;
    lower.position.y = -.72;
    lower.material = material;

    const upper = MeshBuilder.CreateTorus("cleanse-charge-aura-upper", {
      diameter: 1.18,
      thickness: .055,
      tessellation: 24,
    }, this.scene);
    upper.parent = this.player.mesh;
    upper.position.y = .08;
    upper.rotation.x = .68;
    upper.rotation.z = .34;
    upper.material = material;

    for (const mesh of [lower, upper]) {
      mesh.isPickable = false;
      mesh.checkCollisions = false;
      mesh.renderingGroupId = 2;
      mesh.metadata = { gameplayVfx: true, cameraOccluder: false };
      mesh.setEnabled(false);
    }
    return { meshes: [lower, upper], material };
  }

  private updateAura(now: number) {
    const active = this.cleanseState === "active" && now < this.cleanseActiveEndsAt;
    this.setAuraEnabled(active);
    if (!active) return;
    const pulse = 1 + Math.sin(now * .013) * .09;
    this.auraMeshes[0].scaling.setAll(pulse);
    this.auraMeshes[0].rotation.y += .045;
    this.auraMeshes[1].scaling.setAll(2 - pulse * .92);
    this.auraMeshes[1].rotation.y -= .065;
    this.auraMaterial.alpha = .62 + Math.sin(now * .018) * .16;
  }

  private createScanPulse() {
    const material = new StandardMaterial("prism-sight-pulse-material", this.scene);
    material.diffuseColor = Color3.FromHexString("#5AC8FF");
    material.emissiveColor = Color3.FromHexString("#79DDFF");
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alphaMode = Constants.ALPHA_ADD;
    material.alpha = 0;

    const mesh = MeshBuilder.CreateTorus("prism-sight-pulse", {
      diameter: 2,
      thickness: .11,
      tessellation: 64,
    }, this.scene);
    mesh.material = material;
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.renderingGroupId = 2;
    mesh.metadata = { gameplayVfx: true, cameraOccluder: false };
    mesh.setEnabled(false);
    return { mesh, material };
  }

  private startScanPulse(now: number) {
    this.scanPulseStartsAt = now;
    this.scanPulseEndsAt = now + 560;
    this.scanPulse.position.set(this.player.position.x, this.player.position.y - .9, this.player.position.z);
    this.scanPulse.scaling.setAll(.15);
    this.scanPulseMaterial.alpha = .86;
    this.scanPulse.setEnabled(true);
  }

  private updateScanPulse(now: number) {
    if (!this.scanPulse.isEnabled()) return;
    if (now >= this.scanPulseEndsAt) {
      this.scanPulse.setEnabled(false);
      this.scanPulseMaterial.alpha = 0;
      return;
    }
    const progress = Math.max(0, Math.min(1, (now - this.scanPulseStartsAt) / (this.scanPulseEndsAt - this.scanPulseStartsAt)));
    const eased = 1 - (1 - progress) ** 3;
    const scale = .15 + this.puzzle.scanRadius * eased;
    this.scanPulse.scaling.setAll(scale);
    this.scanPulseMaterial.alpha = (1 - progress) * .86;
  }

  private setAuraEnabled(enabled: boolean) {
    for (const mesh of this.auraMeshes) mesh.setEnabled(enabled);
  }
}

function seconds(milliseconds: number) {
  const roundedUpTenths = Math.ceil(Math.max(0, milliseconds) / 100) / 10;
  return `${roundedUpTenths.toFixed(1)}s`;
}
