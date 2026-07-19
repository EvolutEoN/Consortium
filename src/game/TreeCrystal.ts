import {
  Color3,
  Material,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  StandardMaterial,
  TransformNode,
  Vector3,
} from "@babylonjs/core";
import type { AbstractMesh, Scene } from "@babylonjs/core";
import type { RealmName } from "./RealmManager";

type CrystalVisual = { meshes: AbstractMesh[] };
type TornScanMaterial = { material: PBRMaterial; baseEmissive: Color3 };
type CrystalShard = { mesh: Mesh; velocity: Vector3; spin: Vector3 };
type CrystalBreakEffect = {
  root: TransformNode;
  flash: Mesh;
  ring: Mesh;
  shards: CrystalShard[];
  flashMaterial: StandardMaterial;
  shardMaterial: StandardMaterial;
  startsAt: number;
  endsAt: number;
  lastUpdatedAt: number;
};

const TORN_SCAN_EMISSION = Color3.FromHexString("#FF163F").scale(4.5);
const BREAK_EFFECT_DURATION_MS = 440;
const BREAK_SHARD_COUNT = 6;

/**
 * Keeps interaction on the authored source crystals. No replacement primitive
 * or per-crystal material is created, so the GLB PBR material stays shared.
 */
export class TreeCrystal {
  private readonly visuals: Record<RealmName, CrystalVisual>;
  private readonly tornScanMaterials = new Map<AbstractMesh, TornScanMaterial>();
  private state: "available" | "fracturing" | "hidden" = "available";
  private animationStartsAt = 0;
  private animationEndsAt = 0;
  private animationDurationMs = 0;
  private breakEffect: CrystalBreakEffect | null = null;

  constructor(
    private readonly treeId: string,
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

  beginFracture(now: number, realm: RealmName) {
    if (this.state !== "available") return;
    this.state = "fracturing";
    this.animationStartsAt = now;
    this.animationDurationMs = 360;
    this.animationEndsAt = now + this.animationDurationMs;
    this.createBreakEffect(realm, now);
  }

  dissolve(now: number) {
    if (this.state !== "available") return;
    this.state = "fracturing";
    this.animationStartsAt = now;
    this.animationDurationMs = 520;
    this.animationEndsAt = now + this.animationDurationMs;
  }

  restore() {
    this.disposeBreakEffect();
    this.state = "available";
    this.animationStartsAt = 0;
    this.animationEndsAt = 0;
    this.animationDurationMs = 0;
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
    this.updateBreakEffect(now);
    if (this.state !== "fracturing") return;
    const progress = this.animationDurationMs > 0
      ? Math.max(0, Math.min(1, (now - this.animationStartsAt) / this.animationDurationMs))
      : 1;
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
      if (mesh.material instanceof PBRMaterial) {
        // Automatic transparency lets the shared camera-occlusion visibility
        // fade affect these imported OPAQUE crystals while retaining their
        // authored texture and scan emission at full visibility.
        mesh.material.transparencyMode = null;
        mesh.material.forceDepthWrite = true;
      }
      mesh.metadata = { ...(mesh.metadata ?? {}), crystal: true, treeId, crystalIndex: this.index, realm };
      mesh.isPickable = true;
      mesh.checkCollisions = false;
      // The fog overlay renders in group 1, after these crystal meshes.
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

  private createBreakEffect(realm: RealmName, now: number) {
    this.disposeBreakEffect();
    const meshes = this.visuals[realm].meshes.filter((mesh) => !mesh.isDisposed());
    const source = meshes[0];
    if (!source) return;

    const minimum = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    const maximum = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
    for (const mesh of meshes) {
      mesh.refreshBoundingInfo(false, false);
      mesh.computeWorldMatrix(true);
      const bounds = mesh.getBoundingInfo().boundingBox;
      minimum.x = Math.min(minimum.x, bounds.minimumWorld.x);
      minimum.y = Math.min(minimum.y, bounds.minimumWorld.y);
      minimum.z = Math.min(minimum.z, bounds.minimumWorld.z);
      maximum.x = Math.max(maximum.x, bounds.maximumWorld.x);
      maximum.y = Math.max(maximum.y, bounds.maximumWorld.y);
      maximum.z = Math.max(maximum.z, bounds.maximumWorld.z);
    }
    const centre = minimum.add(maximum).scale(.5);
    const scene = source.getScene();
    const effectName = `${realm.toLowerCase()}-${this.treeId.replace(/\s+/g, "-").toLowerCase()}-crystal-${this.index}-break-${Math.floor(now)}`;
    const root = new TransformNode(`${effectName}-root`, scene);
    const parent = source.parent as TransformNode | null;
    if (parent) {
      parent.computeWorldMatrix(true);
      const inverseParent = parent.getWorldMatrix().clone();
      inverseParent.invert();
      root.parent = parent;
      root.position.copyFrom(Vector3.TransformCoordinates(centre, inverseParent));
    } else {
      root.position.copyFrom(centre);
    }

    const flashMaterial = this.createEffectMaterial(scene, `${effectName}-flash-material`, Color3.White());
    const shardMaterial = this.createEffectMaterial(
      scene,
      `${effectName}-shard-material`,
      realm === "TORN" ? Color3.FromHexString("#FF3155") : Color3.FromHexString("#72F5E7"),
    );
    const flash = MeshBuilder.CreateSphere(`${effectName}-flash`, { diameter: .32, segments: 10 }, scene);
    flash.parent = root;
    flash.material = flashMaterial;
    this.configureEffectMesh(flash);

    const ring = MeshBuilder.CreateTorus(`${effectName}-ring`, {
      diameter: .42,
      thickness: .045,
      tessellation: 18,
      sideOrientation: Mesh.DOUBLESIDE,
    }, scene);
    ring.parent = root;
    ring.material = shardMaterial;
    this.configureEffectMesh(ring);

    const shards: CrystalShard[] = [];
    for (let index = 0; index < BREAK_SHARD_COUNT; index += 1) {
      const phase = index / BREAK_SHARD_COUNT;
      const angle = phase * Math.PI * 2 + this.index * .37;
      const speed = .72 + (index % 3) * .12;
      const shard = MeshBuilder.CreatePolyhedron(`${effectName}-shard-${index}`, {
        type: 1,
        size: .065 + (index % 2) * .015,
      }, scene);
      shard.parent = root;
      shard.position.set(Math.cos(angle) * .035, (index % 2) * .025, Math.sin(angle) * .035);
      shard.scaling.set(.65, 1.45 + (index % 3) * .16, .65);
      shard.rotation.set(angle * .31, angle, -angle * .22);
      shard.material = shardMaterial;
      this.configureEffectMesh(shard);
      shards.push({
        mesh: shard,
        velocity: new Vector3(Math.cos(angle) * speed, .48 + (index % 3) * .13, Math.sin(angle) * speed),
        spin: new Vector3(3.2 + index * .19, 4.5 - index * .21, 2.8 + index * .16),
      });
    }

    this.breakEffect = {
      root,
      flash,
      ring,
      shards,
      flashMaterial,
      shardMaterial,
      startsAt: now,
      endsAt: now + BREAK_EFFECT_DURATION_MS,
      lastUpdatedAt: now,
    };
  }

  private updateBreakEffect(now: number) {
    const effect = this.breakEffect;
    if (!effect) return;
    if (now >= effect.endsAt) {
      this.disposeBreakEffect();
      return;
    }

    const progress = Math.max(0, Math.min(1, (now - effect.startsAt) / BREAK_EFFECT_DURATION_MS));
    const deltaSeconds = Math.max(0, Math.min(.05, (now - effect.lastUpdatedAt) / 1000));
    effect.lastUpdatedAt = now;
    effect.flash.scaling.setAll(.72 + progress * 1.5);
    effect.ring.scaling.setAll(.55 + progress * 2.25);
    effect.flashMaterial.alpha = Math.max(0, 1 - progress * 1.35);
    effect.shardMaterial.alpha = Math.max(0, 1 - progress);
    for (const shard of effect.shards) {
      shard.mesh.position.addInPlace(shard.velocity.scale(deltaSeconds));
      shard.velocity.y -= 1.8 * deltaSeconds;
      shard.mesh.rotation.x += shard.spin.x * deltaSeconds;
      shard.mesh.rotation.y += shard.spin.y * deltaSeconds;
      shard.mesh.rotation.z += shard.spin.z * deltaSeconds;
    }
  }

  private disposeBreakEffect() {
    const effect = this.breakEffect;
    if (!effect) return;
    effect.flash.dispose(false, false);
    effect.ring.dispose(false, false);
    for (const shard of effect.shards) shard.mesh.dispose(false, false);
    effect.root.dispose(false, false);
    effect.flashMaterial.dispose(false, false);
    effect.shardMaterial.dispose(false, false);
    this.breakEffect = null;
  }

  private createEffectMaterial(scene: Scene, name: string, colour: Color3) {
    const material = new StandardMaterial(name, scene);
    material.diffuseColor = colour.scale(.16);
    material.emissiveColor = colour.scale(1.35);
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.backFaceCulling = false;
    material.transparencyMode = Material.MATERIAL_ALPHABLEND;
    return material;
  }

  private configureEffectMesh(mesh: Mesh) {
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.renderingGroupId = 2;
    mesh.metadata = { crystalBreakEffect: true, cameraOccluder: false };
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
