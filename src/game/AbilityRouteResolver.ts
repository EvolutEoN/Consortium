import { Vector3 } from "@babylonjs/core";
import type { RealmManager } from "./RealmManager";

export type AbilityRouteResult = {
  point: Vector3 | null;
  reachedDestination: boolean;
  clampedToRange: boolean;
};

/**
 * Samples the full horizontal traversal instead of trusting an endpoint. This
 * keeps teleport-style movement from crossing pits, bounds, trees, blockers,
 * or live enemy bodies that a normal capsule could not cross.
 */
export class AbilityRouteResolver {
  constructor(
    private readonly realms: RealmManager,
    private readonly isBlockedByEnemy: (position: Vector3, ignoredEnemyId?: string) => boolean,
  ) {}

  resolve(
    start: Vector3,
    requested: Vector3,
    maximumDistance: number,
    ignoredEnemyId?: string,
  ): AbilityRouteResult {
    const direction = new Vector3(requested.x - start.x, 0, requested.z - start.z);
    const requestedDistance = direction.length();
    if (requestedDistance < .0001 || maximumDistance <= 0) {
      return { point: null, reachedDestination: false, clampedToRange: false };
    }
    direction.scaleInPlace(1 / requestedDistance);
    const distance = Math.min(requestedDistance, maximumDistance);
    const clampedToRange = requestedDistance > maximumDistance;
    const steps = Math.max(1, Math.ceil(distance / .25));
    let lastSafe: Vector3 | null = null;

    for (let index = 1; index <= steps; index += 1) {
      const travelled = distance * index / steps;
      const probe = new Vector3(
        start.x + direction.x * travelled,
        start.y,
        start.z + direction.z * travelled,
      );
      const landing = this.realms.resolveAbilityLanding(probe);
      if (!landing || this.isBlockedByEnemy(landing.playerPosition, ignoredEnemyId)) break;
      lastSafe = landing.point;
    }

    if (!lastSafe) return { point: null, reachedDestination: false, clampedToRange };
    const safeDistance = planarDistance(start, lastSafe);
    if (safeDistance < .75) return { point: null, reachedDestination: false, clampedToRange };
    return {
      point: lastSafe,
      reachedDestination: safeDistance >= distance - .14,
      clampedToRange,
    };
  }
}

function planarDistance(a: Vector3, b: Vector3) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
