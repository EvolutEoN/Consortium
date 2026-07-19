import {
  Color3,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  TransformNode,
  Vector3,
} from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";

export type ChibiWeaponType = "sword" | "staff";
export type ChibiAttackAnimation = "basic" | "arc";

export type ChibiCharacterVisualOptions = {
  parent: TransformNode;
  namePrefix: string;
  bodyColor: Color3;
  accentColor?: Color3;
  weaponColor?: Color3;
  weaponType: ChibiWeaponType;
  scale?: number;
  renderingGroupId?: number;
  headDiameter?: number;
  bobMultiplier?: number;
  weaponRestRotation?: Vector3;
};

type MaterialBase = {
  diffuse: Color3;
  emissive: Color3;
};

const HIT_TINT = new Color3(1, .22, .18);

/**
 * Shared procedural mascot body for the player and enemies. It deliberately
 * exposes focused pose/tint methods rather than gameplay state.
 */
export class ChibiCharacterVisual {
  readonly root: TransformNode;
  private readonly upperBody: TransformNode;
  private readonly torso: Mesh;
  private readonly leftArm: TransformNode;
  private readonly rightArm: TransformNode;
  private readonly leftLeg: TransformNode;
  private readonly rightLeg: TransformNode;
  private readonly weapon: TransformNode;
  private readonly baseScale: number;
  private readonly bobMultiplier: number;
  private readonly weaponRestRotation: Vector3;
  private readonly visualMeshes: Mesh[] = [];
  private readonly ownedMaterials = new Set<StandardMaterial>();
  private readonly materialBases = new Map<StandardMaterial, MaterialBase>();
  private walkBlend = 0;
  private attackKind: ChibiAttackAnimation | null = null;
  private attackStartsAt = 0;
  private attackEndsAt = 0;
  private hitVisualEndsAt = 0;
  private tint: Color3 | null = null;
  private tintAmount = 0;
  private tintAlpha = 1;
  private abilityLean = 0;
  private disposed = false;

  constructor(scene: Scene, options: ChibiCharacterVisualOptions) {
    const prefix = options.namePrefix;
    const renderingGroupId = options.renderingGroupId ?? 2;
    const accent = options.accentColor?.clone() ?? options.bodyColor.scale(.62);
    const weaponColour = options.weaponColor?.clone() ?? Color3.Lerp(options.bodyColor, Color3.White(), .66);

    this.baseScale = options.scale ?? 1;
    this.bobMultiplier = options.bobMultiplier ?? 1;
    this.weaponRestRotation = options.weaponRestRotation?.clone() ?? new Vector3(0, 0, -.18);
    this.root = new TransformNode(`${prefix}-visual-root`, scene);
    this.root.parent = options.parent;
    this.root.scaling.setAll(this.baseScale);

    this.upperBody = new TransformNode(`${prefix}-upper-body`, scene);
    this.upperBody.parent = this.root;

    const bodyMaterial = this.createMaterial(scene, `${prefix}-body-material`, options.bodyColor, options.bodyColor.scale(.22));
    const accentMaterial = this.createMaterial(scene, `${prefix}-accent-material`, accent, accent.scale(.25));
    const weaponMaterial = this.createMaterial(scene, `${prefix}-weapon-material`, weaponColour, weaponColour.scale(.35));

    const head = MeshBuilder.CreateSphere(`${prefix}-head`, {
      diameter: options.headDiameter ?? .76,
      segments: 16,
    }, scene);
    head.parent = this.upperBody;
    head.position.y = .53;
    head.material = bodyMaterial;
    this.configureMesh(head, renderingGroupId);

    this.torso = MeshBuilder.CreateCapsule(`${prefix}-torso`, {
      height: .62,
      radius: .24,
      tessellation: 12,
      capSubdivisions: 4,
    }, scene);
    this.torso.parent = this.upperBody;
    this.torso.position.y = -.05;
    this.torso.scaling.z = .82;
    this.torso.material = accentMaterial;
    this.configureMesh(this.torso, renderingGroupId);

    this.leftArm = this.createPivot(scene, `${prefix}-left-arm`, this.upperBody, new Vector3(-.32, .12, 0));
    this.rightArm = this.createPivot(scene, `${prefix}-right-arm`, this.upperBody, new Vector3(.32, .12, 0));
    this.createArm(scene, `${prefix}-left`, this.leftArm, bodyMaterial, renderingGroupId);
    this.createArm(scene, `${prefix}-right`, this.rightArm, bodyMaterial, renderingGroupId);

    this.leftLeg = this.createPivot(scene, `${prefix}-left-leg`, this.root, new Vector3(-.15, -.34, 0));
    this.rightLeg = this.createPivot(scene, `${prefix}-right-leg`, this.root, new Vector3(.15, -.34, 0));
    this.createLeg(scene, `${prefix}-left`, this.leftLeg, accentMaterial, bodyMaterial, renderingGroupId);
    this.createLeg(scene, `${prefix}-right`, this.rightLeg, accentMaterial, bodyMaterial, renderingGroupId);

    this.weapon = new TransformNode(`${prefix}-${options.weaponType}-root`, scene);
    this.weapon.parent = this.rightArm;
    this.weapon.position.set(0, -.43, .015);
    this.weapon.rotation.copyFrom(this.weaponRestRotation);
    if (options.weaponType === "staff") {
      this.createStaff(scene, prefix, this.weapon, accentMaterial, weaponMaterial, renderingGroupId);
    } else {
      this.createSword(scene, prefix, this.weapon, accentMaterial, bodyMaterial, weaponMaterial, renderingGroupId);
    }
  }

  get materialHandles(): readonly StandardMaterial[] { return [...this.ownedMaterials]; }
  get weaponRoot(): TransformNode { return this.weapon; }

  update(now: number, deltaSeconds: number, moving: boolean) {
    if (this.disposed) return;
    const blend = 1 - Math.exp(-Math.max(0, deltaSeconds) * 12);
    this.walkBlend += ((moving ? 1 : 0) - this.walkBlend) * blend;
    if (this.walkBlend < .001) this.walkBlend = 0;

    const gait = Math.sin(now * .012) * .58 * this.walkBlend;
    const idleWeight = 1 - this.walkBlend;
    const breath = Math.sin(now * .0032);
    this.root.position.y = (
      breath * .018 * idleWeight
      + Math.abs(Math.sin(now * .012)) * .025 * this.walkBlend
    ) * this.bobMultiplier;
    this.torso.scaling.y = 1 + breath * .018 * idleWeight;
    this.leftLeg.rotation.x = gait;
    this.rightLeg.rotation.x = -gait;
    this.leftArm.rotation.x = -gait * .7;
    this.rightArm.rotation.x = gait * .7;
    this.leftArm.rotation.z = .04;
    this.rightArm.rotation.z = -.04;
    this.upperBody.rotation.y = 0;
    this.upperBody.rotation.z = Math.sin(now * .024) * .014 * this.walkBlend + this.abilityLean;
    this.weapon.rotation.copyFrom(this.weaponRestRotation);

    if (this.attackKind && now < this.attackEndsAt) {
      const duration = Math.max(1, this.attackEndsAt - this.attackStartsAt);
      const progress = Math.max(0, Math.min(1, (now - this.attackStartsAt) / duration));
      const envelope = Math.sin(progress * Math.PI);
      const crossSweep = envelope * Math.sin((progress - .5) * Math.PI);
      const strength = this.attackKind === "arc" ? 1.48 : 1;
      this.rightArm.rotation.x -= envelope * 1.16 * strength;
      this.rightArm.rotation.z -= envelope * .98 * strength;
      this.upperBody.rotation.y = crossSweep * .62 * strength;
      this.weapon.rotation.x = this.weaponRestRotation.x + envelope * .3 * strength;
      this.weapon.rotation.y = this.weaponRestRotation.y;
      this.weapon.rotation.z = this.weaponRestRotation.z - envelope * .36 * strength;
    } else if (this.attackKind) {
      this.attackKind = null;
      this.attackStartsAt = 0;
      this.attackEndsAt = 0;
    }

    if (now < this.hitVisualEndsAt) {
      const remaining = Math.max(0, (this.hitVisualEndsAt - now) / 220);
      this.upperBody.rotation.z += Math.sin((1 - remaining) * Math.PI * 3) * .1 * remaining;
      this.root.position.y += Math.sin((1 - remaining) * Math.PI) * .045;
    }
    this.applyTint(now);
  }

  playAttack(kind: ChibiAttackAnimation, now = performance.now()) {
    this.attackKind = kind;
    this.attackStartsAt = now;
    this.attackEndsAt = now + (kind === "arc" ? 520 : 330);
  }

  playHit(now = performance.now()) {
    this.hitVisualEndsAt = Math.max(this.hitVisualEndsAt, now + 220);
    this.applyTint(now);
  }

  setTint(tint: Color3 | null, amount = 0, alpha = 1) {
    this.tint = tint;
    this.tintAmount = Math.max(0, Math.min(1, amount));
    this.tintAlpha = Math.max(0, Math.min(1, alpha));
  }

  setAbilityLean(lean: number) {
    this.abilityLean = Math.max(-.28, Math.min(.28, lean));
  }

  setOutline(color: Color3, width: number, active: boolean) {
    for (const mesh of this.visualMeshes) {
      mesh.renderOutline = active;
      mesh.outlineColor.copyFrom(color);
      mesh.outlineWidth = Math.max(0, width);
    }
  }

  setEnabled(enabled: boolean) {
    this.root.setEnabled(enabled);
  }

  resetPose(now = performance.now()) {
    this.walkBlend = 0;
    this.attackKind = null;
    this.attackStartsAt = 0;
    this.attackEndsAt = 0;
    this.hitVisualEndsAt = 0;
    this.tint = null;
    this.tintAmount = 0;
    this.tintAlpha = 1;
    this.abilityLean = 0;
    this.root.position.setAll(0);
    this.root.scaling.setAll(this.baseScale);
    this.upperBody.rotation.setAll(0);
    this.torso.scaling.set(1, 1, .82);
    this.leftArm.rotation.setAll(0);
    this.rightArm.rotation.setAll(0);
    this.leftLeg.rotation.setAll(0);
    this.rightLeg.rotation.setAll(0);
    this.weapon.rotation.copyFrom(this.weaponRestRotation);
    this.applyTint(now);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.root.dispose(false);
    for (const material of this.ownedMaterials) material.dispose(false, false);
    this.ownedMaterials.clear();
    this.materialBases.clear();
    this.visualMeshes.length = 0;
  }

  private createMaterial(scene: Scene, name: string, diffuse: Color3, emissive: Color3) {
    const material = new StandardMaterial(name, scene);
    material.diffuseColor = diffuse.clone();
    material.emissiveColor = emissive.clone();
    material.specularColor = Color3.Black();
    this.ownedMaterials.add(material);
    this.materialBases.set(material, {
      diffuse: material.diffuseColor.clone(),
      emissive: material.emissiveColor.clone(),
    });
    return material;
  }

  private createPivot(scene: Scene, name: string, parent: TransformNode, position: Vector3) {
    const pivot = new TransformNode(`${name}-pivot`, scene);
    pivot.parent = parent;
    pivot.position.copyFrom(position);
    return pivot;
  }

  private createArm(
    scene: Scene,
    prefix: string,
    pivot: TransformNode,
    material: StandardMaterial,
    renderingGroupId: number,
  ) {
    const arm = MeshBuilder.CreateCapsule(`${prefix}-arm`, {
      height: .4,
      radius: .085,
      tessellation: 10,
      capSubdivisions: 3,
    }, scene);
    arm.parent = pivot;
    arm.position.y = -.18;
    arm.material = material;
    this.configureMesh(arm, renderingGroupId);

    const hand = MeshBuilder.CreateSphere(`${prefix}-hand`, { diameter: .22, segments: 10 }, scene);
    hand.parent = pivot;
    hand.position.y = -.4;
    hand.material = material;
    this.configureMesh(hand, renderingGroupId);
  }

  private createLeg(
    scene: Scene,
    prefix: string,
    pivot: TransformNode,
    legMaterial: StandardMaterial,
    footMaterial: StandardMaterial,
    renderingGroupId: number,
  ) {
    const leg = MeshBuilder.CreateCapsule(`${prefix}-leg`, {
      height: .4,
      radius: .105,
      tessellation: 10,
      capSubdivisions: 3,
    }, scene);
    leg.parent = pivot;
    leg.position.y = -.18;
    leg.material = legMaterial;
    this.configureMesh(leg, renderingGroupId);

    const foot = MeshBuilder.CreateSphere(`${prefix}-foot`, { diameter: .28, segments: 10 }, scene);
    foot.parent = pivot;
    foot.position.set(0, -.42, .07);
    foot.scaling.set(1.18, .72, 1.42);
    foot.material = footMaterial;
    this.configureMesh(foot, renderingGroupId);
  }

  private createSword(
    scene: Scene,
    prefix: string,
    parent: TransformNode,
    gripMaterial: StandardMaterial,
    guardMaterial: StandardMaterial,
    bladeMaterial: StandardMaterial,
    renderingGroupId: number,
  ) {
    const grip = MeshBuilder.CreateCylinder(`${prefix}-sword-grip`, {
      height: .16,
      diameter: .07,
      tessellation: 8,
    }, scene);
    grip.parent = parent;
    grip.position.y = -.04;
    grip.material = gripMaterial;
    this.configureMesh(grip, renderingGroupId);

    const guard = MeshBuilder.CreateCapsule(`${prefix}-sword-guard`, {
      height: .24,
      radius: .035,
      tessellation: 8,
      capSubdivisions: 3,
    }, scene);
    guard.parent = parent;
    guard.position.y = -.14;
    guard.rotation.z = Math.PI / 2;
    guard.material = guardMaterial;
    this.configureMesh(guard, renderingGroupId);

    const blade = MeshBuilder.CreateCapsule(`${prefix}-sword-blade`, {
      height: .56,
      radius: .045,
      tessellation: 8,
      capSubdivisions: 3,
    }, scene);
    blade.parent = parent;
    blade.position.y = -.46;
    blade.material = bladeMaterial;
    this.configureMesh(blade, renderingGroupId);
  }

  private createStaff(
    scene: Scene,
    prefix: string,
    parent: TransformNode,
    shaftMaterial: StandardMaterial,
    focusMaterial: StandardMaterial,
    renderingGroupId: number,
  ) {
    const shaft = MeshBuilder.CreateCapsule(`${prefix}-staff-shaft`, {
      height: .76,
      radius: .035,
      tessellation: 8,
      capSubdivisions: 3,
    }, scene);
    shaft.parent = parent;
    shaft.position.y = -.32;
    shaft.material = shaftMaterial;
    this.configureMesh(shaft, renderingGroupId);

    const focus = MeshBuilder.CreateSphere(`${prefix}-staff-focus`, { diameter: .16, segments: 10 }, scene);
    focus.parent = parent;
    focus.position.y = -.72;
    focus.material = focusMaterial;
    this.configureMesh(focus, renderingGroupId);
  }

  private configureMesh(mesh: Mesh, renderingGroupId: number) {
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.renderingGroupId = renderingGroupId;
    mesh.metadata = { chibiVisual: true, cameraOccluder: false };
    this.visualMeshes.push(mesh);
  }

  private applyTint(now: number) {
    const hit = now < this.hitVisualEndsAt;
    const tint = hit ? HIT_TINT : this.tint;
    const amount = hit ? .82 : this.tintAmount;
    const alpha = hit ? 1 : this.tintAlpha;
    for (const [material, base] of this.materialBases) {
      if (tint) {
        material.diffuseColor.copyFrom(Color3.Lerp(base.diffuse, tint, amount * .55));
        material.emissiveColor.copyFrom(Color3.Lerp(base.emissive, tint, amount));
      } else {
        material.diffuseColor.copyFrom(base.diffuse);
        material.emissiveColor.copyFrom(base.emissive);
      }
      material.alpha = alpha;
    }
  }
}
