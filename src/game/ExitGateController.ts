import { Color3, Constants, Mesh, MeshBuilder, StandardMaterial, TransformNode, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

const KNOCKBACK_DISTANCE = 2.5;
const MESSAGE_INTERVAL_MS = 1_250;

/** Procedural visuals plus the authoritative locked-exit player barrier. */
export class ExitGateController {
  private readonly root: TransformNode;
  private readonly lockRoot: TransformNode;
  private readonly ownedMaterials: Array<{ material: StandardMaterial; baseAlpha: number }> = [];
  private lastSafeOutside: Vector3 | null = null;
  private lastMessageAt = Number.NEGATIVE_INFINITY;
  private disposed = false;

  constructor(
    scene: Scene,
    private readonly player: PlayerController,
    private readonly realms: RealmManager,
    private readonly ui: UIManager,
    private readonly cancelHeldMovement: () => void,
  ) {
    this.root = new TransformNode("exit-gate-root", scene);
    this.root.parent = realms.getRealmRoot("MAIN");
    this.root.position.copyFrom(realms.exitPosition);

    this.lockRoot = new TransformNode("exit-holographic-lock", scene);
    this.lockRoot.parent = this.root;
    this.lockRoot.position.y = 2.4;
    const lockMaterial = this.material(scene, "exit-lock-hologram", new Color3(.2, .85, 1), .68);
    const body = MeshBuilder.CreateBox("exit-lock-body", { width: 1.15, height: .82, depth: .3 }, scene);
    body.parent = this.lockRoot;
    body.material = lockMaterial;
    this.configure(body);
    const shackle = MeshBuilder.CreateTorus("exit-lock-shackle", { diameter: .82, thickness: .16, tessellation: 32 }, scene);
    shackle.parent = this.lockRoot;
    shackle.position.y = .52;
    shackle.rotation.x = Math.PI / 2;
    shackle.scaling.z = .65;
    shackle.material = lockMaterial;
    this.configure(shackle);

    const fieldMaterial = this.material(scene, "exit-force-field-material", new Color3(.22, .62, 1), .22);
    const field = MeshBuilder.CreateCylinder("exit-force-field", {
      diameter: realms.exitBarrierRadius * 2,
      height: 2.65,
      tessellation: 64,
      sideOrientation: Mesh.DOUBLESIDE,
    }, scene);
    field.parent = this.root;
    field.position.y = 1.25;
    field.material = fieldMaterial;
    this.configure(field);
  }

  update(now: number) {
    if (this.disposed) return;
    const locked = !this.realms.isExitActive;
    this.root.setEnabled(locked);
    if (!locked) return;
    this.lockRoot.position.y = 2.4 + Math.sin(now * .0022) * .13;
    this.lockRoot.rotation.y = now * .00045;
    const pulse = .88 + Math.sin(now * .003) * .12;
    for (const owned of this.ownedMaterials) owned.material.alpha = owned.baseAlpha * pulse;

    const exit = this.realms.exitPosition;
    const distance = Math.hypot(this.player.position.x - exit.x, this.player.position.z - exit.z);
    if (distance > this.realms.exitBarrierRadius + .25) this.lastSafeOutside = this.player.position.clone();
    if (!this.realms.isInsideLockedExitBarrier(this.player.position)) return;

    this.player.stop();
    this.cancelHeldMovement();
    if (now - this.lastMessageAt >= MESSAGE_INTERVAL_MS) {
      this.lastMessageAt = now;
      this.ui.showMessage("EXIT PLATE LOCKED — CLEANSE ALL FIVE ANCIENT TREES", 1_350, 4);
    }
    const outward = this.player.position.subtract(exit);
    outward.y = 0;
    if (outward.lengthSquared() < .0001) outward.set(0, 0, 1);
    outward.normalize();
    const side = new Vector3(-outward.z, 0, outward.x);
    for (const angle of [0, .28, -.28, .56, -.56, .9, -.9]) {
      const direction = outward.scale(Math.cos(angle)).add(side.scale(Math.sin(angle)));
      for (const extra of [KNOCKBACK_DISTANCE, 3, 3.5]) {
        const candidate = exit.add(direction.scale(this.realms.exitBarrierRadius + extra));
        const safe = this.realms.resolveSafePlayerPosition(candidate);
        if (!safe) continue;
        this.player.moveForAbility(safe.add(new Vector3(0, -.97, 0)));
        return;
      }
    }
    if (this.lastSafeOutside) this.player.moveForAbility(this.lastSafeOutside.add(new Vector3(0, -.97, 0)));
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.root.dispose(false, false);
    for (const owned of this.ownedMaterials) owned.material.dispose(false, false);
    this.ownedMaterials.length = 0;
  }

  private material(scene: Scene, name: string, colour: Color3, alpha: number) {
    const material = new StandardMaterial(name, scene);
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.emissiveColor = colour;
    material.diffuseColor = colour.scale(.15);
    material.alpha = alpha;
    material.alphaMode = Constants.ALPHA_ADD;
    this.ownedMaterials.push({ material, baseAlpha: alpha });
    return material;
  }

  private configure(mesh: Mesh) {
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.renderingGroupId = 2;
    mesh.metadata = { exitGateVisual: true, cameraOccluder: false };
  }
}
