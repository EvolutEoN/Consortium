import { Vector3 } from "@babylonjs/core";
import { PLAYER_GROUND_OFFSET } from "./CombatConfig";
import type { RealmManager } from "./RealmManager";

export type AbilityRouteResult = {
  point: Vector3 | null;
  reachedDestination: boolean;
  clampedToRange: boolean;
};

export type ChainExecutionLandingResult = {
  point: Vector3 | null;
  probes: number;
};

const CHAIN_EXECUTION_SAMPLE_RADII = [1.1, 1.45] as const;
const CHAIN_EXECUTION_SAMPLE_DIRECTIONS = [
  [1, 0],
  [Math.SQRT1_2, Math.SQRT1_2],
  [0, 1],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-1, 0],
  [-Math.SQRT1_2, -Math.SQRT1_2],
  [0, -1],
  [Math.SQRT1_2, -Math.SQRT1_2],
] as const;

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

  /** Resolves a teleport by validating only deterministic endpoint samples. */
  resolveNearestTeleportLanding(
    start: Vector3,
    requested: Vector3,
    maximumDistance: number,
    ignoredEnemyId?: string,
    minimumDistance = .75,
  ): AbilityRouteResult {
    const planar = new Vector3(requested.x - start.x, 0, requested.z - start.z);
    const requestedDistance = planar.length();
    if (maximumDistance <= 0 || requestedDistance < .0001) {
      return { point: null, reachedDestination: false, clampedToRange: false };
    }
    const clampedToRange = requestedDistance > maximumDistance;
    if (clampedToRange) planar.scaleInPlace(maximumDistance / requestedDistance);
    const intended = new Vector3(start.x + planar.x, requested.y, start.z + planar.z);
    const back = new Vector3(start.x - intended.x, 0, start.z - intended.z);
    if (back.lengthSquared() > .000001) back.normalize();
    else back.set(0, 0, -1);
    const side = new Vector3(-back.z, 0, back.x);
    const samples: Vector3[] = [intended];
    for (let radius = .225; radius <= 2.5001; radius += .225) {
      // Back toward the player is deliberately first, then stable clockwise samples.
      for (let index = 0; index < 16; index += 1) {
        const angle = index * Math.PI * 2 / 16;
        samples.push(intended.add(back.scale(Math.cos(angle) * radius)).add(side.scale(Math.sin(angle) * radius)));
      }
    }

    const candidates = samples.map((probe, order) => {
      const fromStart = new Vector3(probe.x - start.x, 0, probe.z - start.z);
      const distance = fromStart.length();
      if (distance > maximumDistance + .12) {
        fromStart.scaleInPlace(maximumDistance / distance);
        probe = new Vector3(start.x + fromStart.x, probe.y, start.z + fromStart.z);
      }
      const landing = this.realms.resolveAbilityLanding(probe);
      if (!landing || this.isBlockedByEnemy(landing.playerPosition, ignoredEnemyId)) return null;
      const actualDistance = planarDistance(start, landing.point);
      if (actualDistance < Math.max(0, minimumDistance) || actualDistance > maximumDistance + .001) return null;
      return {
        point: landing.point,
        correction: planarDistance(intended, landing.point),
        surfacePriority: landing.kind === "path" ? 0 : landing.kind === "ground" ? 1 : 2,
        actualDistance,
        order,
      };
    }).filter((candidate): candidate is NonNullable<typeof candidate> => candidate !== null);
    candidates.sort((left, right) => {
      const correction = left.correction - right.correction;
      if (Math.abs(correction) > .03) return correction;
      return left.surfacePriority - right.surfacePriority
        || left.actualDistance - right.actualDistance
        || left.order - right.order;
    });
    const best = candidates[0];
    return {
      point: best?.point ?? null,
      reachedDestination: !!best && best.correction <= .14,
      clampedToRange,
    };
  }

  /**
   * Finds a safe Chain Execution endpoint with at most 16 direct probes.
   * Intermediate collision is deliberately ignored; only the final landing
   * and enemy-body exclusion determine whether the supernatural jump is safe.
   */
  resolveChainExecutionLanding(
    start: Vector3,
    enemyPosition: Vector3,
    maximumDistance: number,
    ignoredEnemyId: string,
  ): ChainExecutionLandingResult {
    if (maximumDistance <= 0 || planarDistance(start, enemyPosition) > maximumDistance + .001) {
      return { point: null, probes: 0 };
    }
    const towardPlayer = new Vector3(start.x - enemyPosition.x, 0, start.z - enemyPosition.z);
    if (towardPlayer.lengthSquared() > .000001) towardPlayer.normalize();
    else towardPlayer.set(0, 0, -1);
    const side = new Vector3(-towardPlayer.z, 0, towardPlayer.x);
    let probes = 0;

    for (const radius of CHAIN_EXECUTION_SAMPLE_RADII) {
      for (const [forwardScale, sideScale] of CHAIN_EXECUTION_SAMPLE_DIRECTIONS) {
        const probe = new Vector3(
          enemyPosition.x + (towardPlayer.x * forwardScale + side.x * sideScale) * radius,
          enemyPosition.y,
          enemyPosition.z + (towardPlayer.z * forwardScale + side.z * sideScale) * radius,
        );
        if (planarDistance(start, probe) > maximumDistance + .001) continue;
        probes += 1;
        const landing = this.realms.resolveAbilityLanding(probe);
        if (!landing || this.isBlockedByEnemy(landing.playerPosition, ignoredEnemyId)) continue;
        if (planarDistance(start, landing.point) > maximumDistance + .001) continue;
        return { point: landing.point, probes };
      }
    }
    return { point: null, probes };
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
