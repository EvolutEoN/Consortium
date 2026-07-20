import { Color3, PBRMaterial, Texture } from "@babylonjs/core";
import type { AbstractMesh, Material, Scene } from "@babylonjs/core";
import type { RealmName } from "./ForestMap";
import { runtimeAssetUrl } from "./runtimeAssetUrl";

export type LevelMaterialRole =
  | "ground"
  | "path"
  | "pit"
  | "splitPlate"
  | "spawnPlate"
  | "exitPlate"
  | "smallTreeBark"
  | "smallTreeCanopy";

type RealmMaterials = Record<LevelMaterialRole, PBRMaterial>;

const CYAN = Color3.FromHexString("#34D8FF");

const PLATE_TEXTURE_ROOT = runtimeAssetUrl("assets/textures/realm-plates");
const SPAWN_PLATE_TEXTURE_ROOT = runtimeAssetUrl("assets/textures/spawn-plate");
const EXIT_PLATE_TEXTURE_ROOT = runtimeAssetUrl("assets/textures/exit-plate");
const CLEANSED_TREE_BASE_URL = `${runtimeAssetUrl("assets/textures/ancient-tree/rune-tree-cleansed-base.png")}?revision=2026-07-19-rune-clean-v2`;

/**
 * Ancient Trees retain embedded GLB materials, whose UV layouts are authored
 * with the replacement geometry. Corruption clones that source once; cleansing
 * restores the unmodified authored material.
 */
export class LevelMaterialManager {
  private readonly realmMaterials: Record<RealmName, RealmMaterials>;
  private readonly ancientTreeMeshes = new Map<string, AbstractMesh[]>();
  private readonly ancientTreeSourceMaterials = new Map<AbstractMesh, Material | null>();
  private readonly corruptedTreeMaterials = new Map<Material, Material>();
  private readonly cleansedTreeMaterials = new Map<Material, Material>();
  private readonly ownedTreeStateMaterials = new Set<Material>();
  private readonly ownedTextures = new Set<Texture>();
  private readonly textureCache = new Map<string, Texture>();
  private exitActive = false;

  constructor(private readonly scene: Scene) {
    this.realmMaterials = {
      MAIN: this.createRealmMaterials("MAIN"),
      TORN: this.createRealmMaterials("TORN"),
    };
  }

  get(realm: RealmName, role: LevelMaterialRole) {
    return this.realmMaterials[realm][role];
  }

  /** Register imported source meshes once; no tree-specific material clones. */
  registerAncientTree(treeName: string, meshes: AbstractMesh[]) {
    this.ancientTreeMeshes.set(treeName, meshes);
    for (const mesh of meshes) this.ancientTreeSourceMaterials.set(mesh, mesh.material);
    this.applyAncientTreeState(treeName, "corrupted");
  }

  setTreeCleansed(treeName: string) {
    this.applyAncientTreeState(treeName, "cleansed");
    console.info("Ancient Tree cleansed material applied", {
      treeName,
      meshes: (this.ancientTreeMeshes.get(treeName) ?? []).map((mesh) => ({
        mesh: mesh.name,
        material: mesh.material?.name ?? null,
        baseColor: mesh.material instanceof PBRMaterial ? mesh.material.albedoTexture?.name ?? null : null,
      })),
    });
  }

  activateExit() {
    this.exitActive = true;
    for (const realm of ["MAIN", "TORN"] as const) {
      const exit = this.realmMaterials[realm].exitPlate;
      exit.albedoTexture = this.texture(`${EXIT_PLATE_TEXTURE_ROOT}/active-base-color.png?revision=2026-07-19-r1`);
      exit.albedoColor = Color3.White();
      exit.emissiveColor = Color3.White().scale(realm === "MAIN" ? .92 : .58);
    }
  }

  update(now: number) {
    // Spawn Plate is permanently active and intentionally keeps its one
    // authored texture. Exit Plate starts on its disabled map, then swaps once
    // when all five Ancient Trees have been cleansed.
    const exitPulse = this.exitActive
      ? .76 + Math.sin(now * .0042) * .2
      : .22 + Math.sin(now * .0018) * .035;
    for (const realm of ["MAIN", "TORN"] as const) {
      const materials = this.realmMaterials[realm];
      materials.exitPlate.emissiveColor = Color3.White().scale(
        realm === "MAIN" ? exitPulse : exitPulse * .7,
      );
    }
  }

  dispose() {
    const unique = new Set<PBRMaterial>();
    for (const realm of ["MAIN", "TORN"] as const) {
      for (const material of Object.values(this.realmMaterials[realm])) unique.add(material);
    }
    for (const material of unique) material.dispose(true, false);
    for (const material of this.ownedTreeStateMaterials) material.dispose(true, false);
    this.ownedTreeStateMaterials.clear();
    this.corruptedTreeMaterials.clear();
    this.cleansedTreeMaterials.clear();
    this.ancientTreeSourceMaterials.clear();
    for (const texture of this.ownedTextures) texture.dispose();
    this.ownedTextures.clear();
    this.textureCache.clear();
    this.ancientTreeMeshes.clear();
  }

  private applyAncientTreeState(treeName: string, state: "corrupted" | "cleansed") {
    for (const mesh of this.ancientTreeMeshes.get(treeName) ?? []) {
      const source = this.ancientTreeSourceMaterials.get(mesh) ?? null;
      mesh.material = state === "cleansed" ? this.cleansedTreeMaterial(source) : this.corruptedTreeMaterial(source);
    }
  }

  private cleansedTreeMaterial(source: Material | null) {
    if (!source) return null;
    const cached = this.cleansedTreeMaterials.get(source);
    if (cached) return cached;
    const material = new PBRMaterial(`${source.name}-rune-cleansed`, this.scene);
    const baseColor = this.texture(CLEANSED_TREE_BASE_URL);
    baseColor.hasAlpha = true;
    material.albedoTexture = baseColor;
    material.albedoColor = Color3.White();
    material.useAlphaFromAlbedoTexture = true;
    material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATESTANDBLEND;
    material.alphaCutOff = .35;
    material.forceDepthWrite = true;
    material.metallic = 0;
    material.roughness = .68;
    material.emissiveTexture = null;
    material.emissiveColor = Color3.Black();
    material.backFaceCulling = source.backFaceCulling;
    this.cleansedTreeMaterials.set(source, material);
    this.ownedTreeStateMaterials.add(material);
    return material;
  }

  private corruptedTreeMaterial(source: Material | null) {
    if (!source) return null;
    const cached = this.corruptedTreeMaterials.get(source);
    if (cached) return cached;
    const clone = source.clone(`${source.name}-corrupted`) ?? source;
    if (clone === source) {
      this.configureVisibilityDrivenMaterial(source);
      return source;
    }
    if (clone instanceof PBRMaterial) {
      // Retain the GLB texture and its authored UV layout; only its corrupted
      // presentation is darkened. Cleansing restores the unmodified GLB PBR.
      clone.albedoColor = new Color3(.52, .32, .36);
      clone.emissiveColor = new Color3(.22, .015, .035);
    }
    this.configureVisibilityDrivenMaterial(clone);
    this.corruptedTreeMaterials.set(source, clone);
    this.ownedTreeStateMaterials.add(clone);
    return clone;
  }

  private configureVisibilityDrivenMaterial(material: Material) {
    if (!(material instanceof PBRMaterial)) return;
    // Imported Ancient Tree materials are authored OPAQUE, which makes Babylon
    // ignore mesh.visibility for alpha blending. Leaving the mode automatic
    // keeps the textured tree opaque at visibility 1 and lets camera occlusion
    // fade it without creating or swapping materials during gameplay.
    material.transparencyMode = null;
    material.forceDepthWrite = true;
  }

  private createRealmMaterials(realm: RealmName): RealmMaterials {
    const torn = realm === "TORN";
    const materials = {
      ground: this.make(`${realm}-ground`, torn ? "#17101F" : "#2E3923", torn ? "#160925" : "#0D130B", 1),
      path: this.make(`${realm}-path`, torn ? "#5E566B" : "#696250", torn ? "#21172D" : "#161511", .98),
      pit: this.make(`${realm}-pit`, "#050508", torn ? "#32164D" : "#392445", 1),
      splitPlate: this.createRealmPlateMaterial(realm),
      spawnPlate: this.createSpawnPlateMaterial(realm),
      exitPlate: this.createExitPlateMaterial(realm),
      smallTreeBark: this.make(`${realm}-small-tree-bark`, torn ? "#210F24" : "#332013", torn ? "#2D123D" : "#0E0905", 1),
      smallTreeCanopy: this.make(`${realm}-small-tree-canopy`, torn ? "#1D0C34" : "#14371B", torn ? "#35134D" : "#08190C", .98),
    };
    for (const material of [materials.smallTreeBark, materials.smallTreeCanopy]) {
      material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
      material.forceDepthWrite = true;
    }
    return materials;
  }

  private createRealmPlateMaterial(realm: RealmName) {
    const material = new PBRMaterial(`${realm}-realm-plate`, this.scene);
    material.albedoTexture = this.texture(`${PLATE_TEXTURE_ROOT}/${realm === "MAIN" ? "main-base" : "torn-base"}.png`);
    material.emissiveTexture = this.texture(`${PLATE_TEXTURE_ROOT}/emission.png`);
    material.metallicTexture = this.texture(`${PLATE_TEXTURE_ROOT}/metallic-roughness.png`);
    material.useRoughnessFromMetallicTextureGreen = true;
    material.useMetallnessFromMetallicTextureBlue = true;
    material.albedoColor = Color3.White();
    material.emissiveColor = realm === "MAIN" ? CYAN.scale(.18) : new Color3(.3, .12, .48);
    material.metallic = 1;
    material.roughness = 1;
    material.backFaceCulling = true;
    return material;
  }

  private createSpawnPlateMaterial(realm: RealmName) {
    const material = this.createAuthoredPlateMaterial(
      `${realm}-spawn-plate`,
      `${SPAWN_PLATE_TEXTURE_ROOT}/base-color.png?revision=2026-07-19-r1`,
      `${SPAWN_PLATE_TEXTURE_ROOT}/emissive.png?revision=2026-07-19-r1`,
      `${SPAWN_PLATE_TEXTURE_ROOT}/metallic-roughness.png?revision=2026-07-19-r1`,
    );
    material.emissiveColor = Color3.White().scale(realm === "MAIN" ? 1 : .58);
    return material;
  }

  private createExitPlateMaterial(realm: RealmName) {
    const material = this.createAuthoredPlateMaterial(
      `${realm}-exit-plate`,
      `${EXIT_PLATE_TEXTURE_ROOT}/locked-base-color.png?revision=2026-07-19-r1`,
      `${EXIT_PLATE_TEXTURE_ROOT}/emissive.png?revision=2026-07-19-r1`,
      `${EXIT_PLATE_TEXTURE_ROOT}/metallic-roughness.png?revision=2026-07-19-r1`,
    );
    material.emissiveColor = Color3.White().scale(realm === "MAIN" ? .22 : .15);
    return material;
  }

  private createAuthoredPlateMaterial(name: string, baseColorUrl: string, emissiveUrl: string, metallicRoughnessUrl: string) {
    const material = new PBRMaterial(name, this.scene);
    material.albedoTexture = this.texture(baseColorUrl);
    material.emissiveTexture = this.texture(emissiveUrl);
    material.metallicTexture = this.texture(metallicRoughnessUrl);
    material.useRoughnessFromMetallicTextureGreen = true;
    material.useMetallnessFromMetallicTextureBlue = true;
    material.albedoColor = Color3.White();
    material.metallic = 1;
    material.roughness = 1;
    material.backFaceCulling = true;
    return material;
  }

  private make(name: string, albedoHex: string, emissiveHex: string, roughness: number) {
    const material = new PBRMaterial(name, this.scene);
    material.albedoColor = Color3.FromHexString(albedoHex);
    material.emissiveColor = Color3.FromHexString(emissiveHex).scale(.16);
    material.metallic = 0;
    material.roughness = roughness;
    material.backFaceCulling = true;
    return material;
  }

  private texture(url: string) {
    const cached = this.textureCache.get(url);
    if (cached) return cached;
    const texture = new Texture(url, this.scene, true, false);
    texture.anisotropicFilteringLevel = 4;
    this.ownedTextures.add(texture);
    this.textureCache.set(url, texture);
    return texture;
  }
}
