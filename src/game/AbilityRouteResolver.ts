import { Vector3 } from "@babylonjs/core";
import { PLAYER_GROUND_OFFSET } from "./CombatConfig";
import type { RealmManager } from "./RealmManager";

export type AbilityRouteResult = {
  point: Vector3 | null;
  reachedDestination: boolean;
  clampedToRange: boolean;
};

/** Resolves both traversal-safe routes and endpoint-safe teleports. */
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
    minimumDistance = .75,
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
    if (safeDistance < Math.max(0, minimumDistance)) {
      return { point: null, reachedDestination: false, clampedToRange };
    }
    return {
      point: lastSafe,
      reachedDestination: safeDistance >= distance - .14,
      clampedToRange,
    };
  }

  resolveTeleportEndpoint(
    start: Vector3,
    requested: Vector3,
    maximumDistance: number,
    minimumDistance = .75,
  ): AbilityRouteResult {
    const direction = new Vector3(requested.x - start.x, 0, requested.z - start.z);
    const requestedDistance = direction.length();
    if (maximumDistance <= 0) {
      return { point: null, reachedDestination: false, clampedToRange: false };
    }
    if (requestedDistance < .0001) return this.stationaryTeleportResult(start, false);
    direction.scaleInPlace(1 / requestedDistance);
    const distance = Math.min(requestedDistance, maximumDistance);
    const clampedToRange = requestedDistance > maximumDistance;
    const steps = Math.max(1, Math.ceil(distance / .25));

    // Blink teleports over intermediate geometry. Search backward from the
    // farthest clamped endpoint and accept the first safe final landing.
    for (let index = steps; index >= 1; index -= 1) {
      const travelled = distance * index / steps;
      if (travelled < Math.max(0, minimumDistance)) break;
      const probe = new Vector3(
        start.x + direction.x * travelled,
        start.y,
        start.z + direction.z * travelled,
      );
      const landing = this.realms.resolveAbilityLanding(probe);
      if (!landing || this.isBlockedByEnemy(landing.playerPosition)) continue;
      return {
        point: landing.point,
        reachedDestination: travelled >= distance - .14,
        clampedToRange,
      };
    }
    return this.stationaryTeleportResult(start, clampedToRange);
  }

  private stationaryTeleportResult(start: Vector3, clampedToRange: boolean): AbilityRouteResult {
    return {
      point: new Vector3(start.x, start.y - PLAYER_GROUND_OFFSET, start.z),
      reachedDestination: false,
      clampedToRange,
    };
  }
}

function planarDistance(a: Vector3, b: Vector3) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
