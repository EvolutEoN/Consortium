import { Color3, Mesh, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { TreeSite } from "./ForestMap";
import type { RealmName, RealmManager } from "./RealmManager";
import { SCAN_REVEAL_DURATION_MS } from "./TreeAbilityConfig";
import { TreeCrystal } from "./TreeCrystal";

export type CrystalOutcome = "correct" | "wrong" | "cleansed" | "locked";

const MINT = Color3.FromHexString("#72F5C5");

export class AncientTreeController {
  readonly id: string;
  readonly crystals: TreeCrystal[];
  private readonly pulses: Record<RealmName, Mesh>;
  private targetPattern: number[];
  private readonly correctlyBroken = new Set<number>();
  private scanVisibleUntil = 0;
  private resetUntil = 0;
  private cleansingPulseUntil = 0;
  private hoveredIndex: number | null = null;
  private cleansed = false;
  private requiresRescan = false;
  private patternRevision = 0;

  constructor(readonly site: TreeSite, private readonly scene: Scene, private readonly realms: RealmManager) {
    this.id = site.name;
    const visual = realms.getAncientTreeVisual(site.name);
    for (const treeMeshes of Object.values(visual.treeMeshes)) {
      for (const mesh of treeMeshes) {
        // The authored body remains the single visible collision shape. Camera
        // fading changes only mesh visibility, so collision stays authoritative.
        mesh.checkCollisions = true;
        mesh.refreshBoundingInfo(false, false);
        mesh.computeWorldMatrix(true);
      }
    }
    const sourceIndices = [...new Set([
      ...visual.crystalMeshes.MAIN.keys(),
      ...visual.crystalMeshes.TORN.keys(),
    ])].sort((left, right) => left - right);
    this.crystals = sourceIndices.map((sourceIndex, ordinal) => new TreeCrystal(
      this.id,
      ordinal + 1,
      {
        MAIN: visual.crystalMeshes.MAIN.get(sourceIndex) ?? [],
        TORN: visual.crystalMeshes.TORN.get(sourceIndex) ?? [],
      },
    ));
    if (this.crystals.length !== 5) {
      console.warn(`${this.id} uses ${this.crystals.length} authored crystals; gameplay will use the detected set.`);
    }
    this.targetPattern = makePattern(this.crystals.length);
    this.pulses = {
      MAIN: this.createPulse("MAIN"),
      TORN: this.createPulse("TORN"),
    };
  }

  get pattern() { return [...this.targetPattern]; }
  get broken() { return [...this.correctlyBroken].sort((a, b) => a - b); }
  get isCleansed() { return this.cleansed; }
  get isScanVisible() { return performance.now() < this.scanVisibleUntil; }
  get isResetting() { return performance.now() < this.resetUntil; }
  get currentPatternRevision() { return this.patternRevision; }

  distanceTo(position: Vector3) {
    const dx = position.x - this.site.x;
    const dz = position.z - this.site.z;
    return Math.sqrt(dx * dx + dz * dz);
  }

  scan(now: number) {
    if (this.cleansed || this.isResetting || !this.crystals.length) return false;
    this.scanVisibleUntil = now + SCAN_REVEAL_DURATION_MS;
    this.requiresRescan = false;
    return true;
  }

  clearScanReveal() {
    this.scanVisibleUntil = 0;
  }

  canTarget(index: number) {
    const crystal = this.crystals[index - 1];
    return !this.cleansed
      && !this.isResetting
      && !this.requiresRescan
      && !this.correctlyBroken.has(index)
      && !!crystal
      && crystal.hasVisual
      && !crystal.isHidden;
  }

  cleanse(index: number, now: number): CrystalOutcome {
    if (!this.canTarget(index)) return "locked";
    const crystal = this.crystals[index - 1];

    if (!this.targetPattern.includes(index)) {
      this.correctlyBroken.clear();
      this.targetPattern = makePattern(this.crystals.length);
      this.patternRevision += 1;
      this.scanVisibleUntil = 0;
      this.requiresRescan = true;
      this.resetUntil = now + 900;
      this.hoveredIndex = null;
      for (const item of this.crystals) item.restore();
      return "wrong";
    }

    this.correctlyBroken.add(index);
    crystal.beginFracture(now, this.realms.realm);
    this.hoveredIndex = null;
    if (!this.targetPattern.every((target) => this.correctlyBroken.has(target))) return "correct";

    this.cleansed = true;
    this.scanVisibleUntil = 0;
    this.cleansingPulseUntil = now + 1050;
    for (const item of this.crystals) if (!this.correctlyBroken.has(item.index)) item.dissolve(now);
    this.realms.setTreeCleansed(this.id);
    return "cleansed";
  }

  setHovered(index: number | null) {
    this.hoveredIndex = index !== null && this.canTarget(index) ? index : null;
  }

  update(realm: RealmName, now: number, _cameraYaw: number, focused: boolean) {
    if (this.scanVisibleUntil && now >= this.scanVisibleUntil) this.scanVisibleUntil = 0;
    for (const crystal of this.crystals) {
      crystal.update(now);
      if (realm === "MAIN") crystal.applyMain(this.hoveredIndex === crystal.index && !this.cleansed, focused);
      else crystal.applyTorn(
        this.isScanVisible && this.targetPattern.includes(crystal.index) && !this.cleansed,
        focused,
      );
    }

    const pulse = this.pulses[realm];
    if (now >= this.cleansingPulseUntil) {
      pulse.setEnabled(false);
    } else {
      const progress = 1 - (this.cleansingPulseUntil - now) / 1050;
      pulse.setEnabled(true);
      pulse.scaling.set(1 + progress * .28, Math.max(.15, 1 - progress), 1 + progress * .28);
    }
  }

  debugLine() {
    return `${this.id}: targets [${this.targetPattern.join(",")}] rev ${this.patternRevision} broken [${this.broken.join(",") || "-"}] scan ${this.isScanVisible} cleansed ${this.cleansed} rescan ${this.requiresRescan}`;
  }

  private createPulse(realm: RealmName) {
    const pulse = MeshBuilder.CreateCylinder(`${realm.toLowerCase()}-${this.id}-cleansing-pulse`, {
      height: this.site.trunkHeight * .86,
      diameter: this.site.trunkWidth * 1.16,
      tessellation: 10,
    }, this.scene);
    pulse.parent = this.realms.getRealmRoot(realm);
    pulse.position.set(this.site.x, this.site.y + this.site.trunkHeight * .47, this.site.z);
    pulse.isPickable = false;
    const material = new StandardMaterial(`${realm}-${this.id}-cleansing-pulse-material`, this.scene);
    material.diffuseColor = MINT.scale(.1);
    material.emissiveColor = MINT.scale(.7);
    material.alpha = .3;
    pulse.material = material;
    pulse.setEnabled(false);
    return pulse;
  }
}

function makePattern(crystalCount: number) {
  const indices = Array.from({ length: crystalCount }, (_, index) => index + 1);
  if (indices.length < 2) return indices;
  const count = Math.min(indices.length, 2 + Math.floor(Math.random() * 4));
  for (let index = indices.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [indices[index], indices[swap]] = [indices[swap], indices[index]];
  }
  return indices.slice(0, count).sort((a, b) => a - b);
}
