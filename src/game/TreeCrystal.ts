import { Color3, PBRMaterial } from "@babylonjs/core";
import type { AbstractMesh } from "@babylonjs/core";
import type { RealmName } from "./RealmManager";

type CrystalVisual = { meshes: AbstractMesh[] };
type TornScanMaterial = { material: PBRMaterial; baseEmissive: Color3 };

const TORN_SCAN_EMISSION = Color3.FromHexString("#FF163F").scale(4.5);

/**
 * Keeps interaction on the authored source crystals. No replacement primitive
 * or per-crystal material is created, so the GLB PBR material stays shared.
 */
export class TreeCrystal {
  private readonly visuals: Record<RealmName, CrystalVisual>;
  private readonly tornScanMaterials = new Map<AbstractMesh, TornScanMaterial>();
  private state: "available" | "fracturing" | "hidden" = "available";
  private animationEndsAt = 0;

  constructor(
    treeId: string,
    readonly index: number,
    visuals: Record<RealmName, AbstractMesh[]>,
  ) {
    this.visuals = {
      MAIN: this.createVisual("MAIN", treeId, visuals.MAIN),
      TORN: this.createVisual("TORN", treeId, visuals.TORN),
    };
  }

  get isHidden() { return this.state === "hidden"; }
  get isAnimating() { return this.state === "fracturing"; }
  get hasVisual() { return this.visuals.MAIN.meshes.length > 0 || this.visuals.TORN.meshes.length > 0; }

  applyMain(hovered: boolean, focused: boolean) {
    this.apply("MAIN", !this.isHidden, hovered, hovered || focused && this.isAnimating);
  }

  applyTorn(revealed: boolean, _focused: boolean) {
    // Torn scan uses the authored crystal mesh with a strong red emission,
    // rather than an outline that reads as a separate meshy glow.
    this.apply("TORN", !this.isHidden, false, false);
    this.setTornScanEmission(revealed);
  }

  beginFracture(now: number) {
    if (this.state !== "available") return;
    this.state = "fracturing";
    this.animationEndsAt = now + 360;
  }

  dissolve(now: number) {
    if (this.state !== "available") return;
    this.state = "fracturing";
    this.animationEndsAt = now + 520;
  }

  restore() {
    this.state = "available";
    for (const visual of Object.values(this.visuals)) {
      for (const mesh of visual.meshes) {
        mesh.setEnabled(true);
        mesh.visibility = 1;
        mesh.renderOutline = false;
        mesh.isPickable = true;
      }
    }
  }

  update(now: number) {
    if (this.state !== "fracturing") return;
    const remaining = Math.max(0, this.animationEndsAt - now);
    const duration = 360;
    const progress = 1 - Math.min(1, remaining / duration);
    for (const visual of Object.values(this.visuals)) {
      for (const mesh of visual.meshes) mesh.visibility = Math.max(.08, 1 - progress * .82);
    }
    if (now < this.animationEndsAt) return;
    this.state = "hidden";
    for (const visual of Object.values(this.visuals)) {
      for (const mesh of visual.meshes) {
        mesh.renderOutline = false;
        mesh.isPickable = false;
        mesh.setEnabled(false);
      }
    }
  }

  private createVisual(realm: RealmName, treeId: string, meshes: AbstractMesh[]): CrystalVisual {
    for (const mesh of meshes) {
      if (realm === "TORN" && mesh.material instanceof PBRMaterial) {
        const material = mesh.material.clone(`${mesh.name}-torn-scan`) as PBRMaterial | null;
        if (material) {
          this.tornScanMaterials.set(mesh, {
            material,
            baseEmissive: material.emissiveColor.clone(),
          });
          mesh.material = material;
        }
      }
      mesh.metadata = { ...(mesh.metadata ?? {}), crystal: true, treeId, crystalIndex: this.index, realm };
      mesh.isPickable = true;
      mesh.checkCollisions = false;
      // The fog overlay renders in group 1, after these opaque crystal meshes.
      // This lets unexplored fog conceal distant red crystals too.
      mesh.renderingGroupId = 0;
    }
    return { meshes };
  }

  private setTornScanEmission(active: boolean) {
    for (const { material, baseEmissive } of this.tornScanMaterials.values()) {
      material.emissiveColor.copyFrom(active ? TORN_SCAN_EMISSION : baseEmissive);
    }
  }

  private apply(realm: RealmName, visible: boolean, outlined: boolean, xray: boolean) {
    for (const mesh of this.visuals[realm].meshes) {
      mesh.setEnabled(visible);
      mesh.isPickable = visible;
      mesh.renderOutline = outlined;
      mesh.outlineColor = xray ? Color3.FromHexString("#D8B8FF") : Color3.White();
      mesh.outlineWidth = outlined ? .07 : 0;
    }
  }
}
