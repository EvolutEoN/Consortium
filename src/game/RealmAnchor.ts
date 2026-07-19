import { Vector3 } from "@babylonjs/core";

export class RealmAnchor {
  readonly position: Vector3;

  constructor(position: Vector3, readonly displayName: string, readonly radius: number) {
    this.position = position.clone();
  }

  contains(point: Vector3) {
    const dx = point.x - this.position.x;
    const dz = point.z - this.position.z;
    return dx * dx + dz * dz <= this.radius * this.radius;
  }
}
