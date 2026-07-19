import { Color3, MeshBuilder, StandardMaterial, Vector3 } from "@babylonjs/core";
import type { Mesh, Scene } from "@babylonjs/core";
import {
  ENEMY_PROJECTILE_HIT_RADIUS,
  ENEMY_PROJECTILE_SPEED,
  ENEMY_PROJECTILE_TIMEOUT_MS,
} from "./EnemyConfig";
import type { RealmName } from "./ForestMap";
import type { RealmManager } from "./RealmManager";
import type { EnemyDamageSource, EnemyProjectileLaunch, PlayerDamageTarget } from "./EnemyController";

export class EnemyProjectile {
  readonly id: string;
  readonly realm: RealmName;
  readonly source: EnemyDamageSource;

  private readonly mesh: Mesh;
  private readonly material: StandardMaterial;
  private readonly velocity: Vector3;
  private readonly expiresAt: number;
  private disposed = false;
  private hit = false;

  constructor(
    private readonly scene: Scene,
    private readonly realms: RealmManager,
    sequence: number,
    launch: EnemyProjectileLaunch,
    now: number,
  ) {
    this.id = `enemy-projectile-${sequence}`;
    this.realm = launch.source.realm;
    this.source = launch.source;
    this.expiresAt = now + ENEMY_PROJECTILE_TIMEOUT_MS;

    const direction = launch.target.subtract(launch.origin);
    if (direction.lengthSquared() < .000001) direction.set(0, 0, 1);
    direction.normalize();
    this.velocity = direction.scale(ENEMY_PROJECTILE_SPEED);

    this.mesh = MeshBuilder.CreateSphere(this.id, {
      diameter: .34,
      segments: 7,
    }, scene);
    this.mesh.parent = realms.getRealmRoot(this.realm);
    this.mesh.position.copyFrom(launch.origin);
    this.mesh.isPickable = false;
    this.mesh.checkCollisions = false;
    this.mesh.metadata = {
      enemyProjectile: true,
      projectileId: this.id,
      enemyId: launch.source.enemyId,
      enemyType: launch.source.enemyType,
      encounterId: launch.source.encounterId,
      guardianTreeId: launch.source.guardianTreeId,
      realm: this.realm,
      cameraOccluder: false,
    };

    const colour = launch.source.guardianTreeId
      ? Color3.FromHexString("#F75C93")
      : Color3.FromHexString("#8C6DFF");
    this.material = new StandardMaterial(`${this.id}-material`, scene);
    this.material.diffuseColor.copyFrom(colour.scale(.2));
    this.material.emissiveColor.copyFrom(colour.scale(1.4));
    this.material.specularColor.setAll(0);
    this.mesh.material = this.material;
    this.damage = launch.damage;
  }

  private readonly damage: number;

  get isDisposed() { return this.disposed; }
  get position() { return this.mesh.getAbsolutePosition().clone(); }

  update(
    deltaSeconds: number,
    now: number,
    activeRealm: RealmName,
    playerPosition: Vector3,
    player: PlayerDamageTarget,
  ) {
    if (this.disposed) return false;
    if (activeRealm !== this.realm || now >= this.expiresAt || player.isDead) {
      this.dispose();
      return false;
    }

    this.mesh.position.addInPlace(this.velocity.scale(deltaSeconds));
    const position = this.position;
    const bounds = this.realms.getGroundBounds(this.realm);
    if (position.x < bounds.min.x || position.x > bounds.max.x
      || position.z < bounds.min.z || position.z > bounds.max.z
      || !this.realms.resolveEnemyLanding(position, this.realm)) {
      this.dispose();
      return false;
    }

    const pulse = 1 + Math.sin(now * .018) * .14;
    this.mesh.scaling.setAll(pulse);
    if (!this.hit && Vector3.DistanceSquared(position, playerPosition) <= ENEMY_PROJECTILE_HIT_RADIUS ** 2) {
      this.hit = true;
      player.applyDamage(this.damage, this.source, now);
      this.dispose();
      return false;
    }
    return true;
  }

  debugLine() {
    return `${this.id} ${this.realm} from ${this.source.enemyId} disposed ${this.disposed}`;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh.dispose(false, false);
    this.material.dispose(false, false);
  }
}
