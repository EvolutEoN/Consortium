import { Ray, Vector3, VertexBuffer } from "@babylonjs/core";
import type { AbstractMesh, Camera, Scene } from "@babylonjs/core";
import type {
  AncientTreeOccluder,
  LevelOcclusionRegistry,
  SmallTreeOcclusionBatch,
  SmallTreeOcclusionProxy,
} from "./Level1Loader";
import type { RealmName } from "./RealmManager";

const SCAN_INTERVAL_SECONDS = .1;
const FADED_VISIBILITY = .15;
const RESTORE_DELAY_MS = 210;
const FADE_SPEED = 16;
const RESTORE_SPEED = 6;

type ThinOcclusionState = {
  kind: "thin";
  key: string;
  batch: SmallTreeOcclusionBatch;
  index: number;
  current: number;
  lastSeenAt: number;
};

type MeshOcclusionState = {
  kind: "mesh";
  key: string;
  meshes: AbstractMesh[];
  baseVisibility: Map<AbstractMesh, number>;
  lastAppliedVisibility: Map<AbstractMesh, number>;
  current: number;
  lastSeenAt: number;
};

type OcclusionState = ThinOcclusionState | MeshOcclusionState;
type OcclusionMetadata = {
  realm?: RealmName;
  cameraOccluder?: boolean;
  occlusionKind?: "small-tree" | "ancient-tree" | "prop";
  occlusionId?: string;
};

export class CameraOcclusionController {
  private readonly states = new Map<string, OcclusionState>();
  private readonly meshGroups = new Map<string, AncientTreeOccluder>();
  private scanElapsed = SCAN_INTERVAL_SECONDS;
  private detectedLastScan = 0;
  private detectedSmallLastScan = 0;
  private detectedMeshLastScan = 0;
  private scans = 0;
  private fadesTriggered = 0;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    private readonly registry: LevelOcclusionRegistry,
  ) {
    for (const group of registry.ancientTrees) {
      const meshes = [...new Set(group.meshes)].filter((mesh) => !mesh.isDisposed());
      for (const mesh of meshes) refreshImportedWorldBounds(mesh);
      this.meshGroups.set(group.id, { ...group, meshes });
    }
  }

  get activeFadeCount() {
    let count = 0;
    for (const state of this.states.values()) if (state.current < .98) count += 1;
    return count;
  }

  get minimumVisibility() {
    let minimum = 1;
    for (const state of this.states.values()) minimum = Math.min(minimum, state.current);
    return minimum;
  }

  debugLine() {
    return `Occlusion: ${this.activeFadeCount} faded, ${this.detectedLastScan} hit (${this.detectedSmallLastScan} small / ${this.detectedMeshLastScan} mesh), min ${this.minimumVisibility.toFixed(2)}, states ${this.states.size}, scans ${this.scans}, events ${this.fadesTriggered}`;
  }

  update(deltaSeconds: number, playerPosition: Vector3, realm: RealmName) {
    const now = performance.now();
    this.scanElapsed += deltaSeconds;
    if (this.scanElapsed >= SCAN_INTERVAL_SECONDS) {
      this.scanElapsed %= SCAN_INTERVAL_SECONDS;
      this.detect(playerPosition, realm, now);
    }

    const dirtyBatches = new Set<SmallTreeOcclusionBatch>();
    const removable: string[] = [];
    for (const state of this.states.values()) {
      const stillObstructing = now - state.lastSeenAt <= RESTORE_DELAY_MS;
      const target = stillObstructing ? FADED_VISIBILITY : 1;
      const speed = target < state.current ? FADE_SPEED : RESTORE_SPEED;
      const next = state.current + (target - state.current) * (1 - Math.exp(-speed * deltaSeconds));
      const settled = Math.abs(next - target) < .0015 ? target : next;
      const visibilityChanged = Math.abs(settled - state.current) > .0001;
      state.current = settled;
      if (state.kind === "thin") {
        if (visibilityChanged) {
          state.batch.colourData[state.index * 4 + 3] = settled;
          dirtyBatches.add(state.batch);
        }
      } else {
        // Crystal fracture/restore also changes mesh.visibility. Treat any
        // external write as the new visual baseline, then apply the camera
        // fade as a multiplier so the two presentation systems do not fight.
        this.applyMeshVisibility(state);
      }
      if (!stillObstructing && state.current === 1) removable.push(state.key);
    }

    for (const batch of dirtyBatches) {
      for (const mesh of batch.meshes) mesh.thinInstanceBufferUpdated(VertexBuffer.ColorKind);
    }
    for (const key of removable) this.states.delete(key);
  }

  dispose() {
    const dirtyBatches = new Set<SmallTreeOcclusionBatch>();
    for (const state of this.states.values()) {
      if (state.kind === "thin") {
        state.batch.colourData[state.index * 4 + 3] = 1;
        dirtyBatches.add(state.batch);
      } else {
        for (const mesh of state.meshes) {
          if (mesh.isDisposed()) continue;
          mesh.visibility = state.baseVisibility.get(mesh) ?? mesh.visibility;
        }
      }
    }
    for (const batch of dirtyBatches) {
      for (const mesh of batch.meshes) mesh.thinInstanceBufferUpdated(VertexBuffer.ColorKind);
    }
    this.states.clear();
  }

  private detect(playerPosition: Vector3, realm: RealmName, now: number) {
    const rays = this.makePlayerRays(playerPosition);
    const detected = new Set<string>();
    const batch = this.registry.smallTrees[realm];

    for (let index = 0; index < batch.proxies.length; index += 1) {
      const proxy = batch.proxies[index];
      if (!rays.some(({ origin, end }) => intersectsTreeProxy(origin, end, proxy))) continue;
      const key = `small-tree:${realm}:${index}`;
      detected.add(key);
      this.touchThinState(key, batch, index, now);
    }

    // Ancient Trees use their imported visual bounds directly. This does not
    // depend on generic scene pickability, so full body-and-crystal groups
    // reliably fade whenever they lie between the camera and player.
    for (const group of this.meshGroups.values()) {
      if (group.realm !== realm) continue;
      const obstructs = rays.some(({ origin, end }) => group.meshes.some((mesh) => {
        if (mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible) return false;
        mesh.computeWorldMatrix(true);
        const bounds = mesh.getBoundingInfo().boundingBox;
        return segmentIntersectsBox(origin, end, bounds.minimumWorld, bounds.maximumWorld);
      }));
      if (!obstructs) continue;
      detected.add(group.id);
      this.touchMeshState(group.id, group.meshes[0], now);
    }

    for (const { ray } of rays) {
      const hits = this.scene.multiPickWithRay(ray, (mesh) => {
        const metadata = mesh.metadata as OcclusionMetadata | undefined;
        return mesh.isEnabled()
          && mesh.isVisible
          && metadata?.cameraOccluder === true
          && metadata.realm === realm
          && metadata.occlusionKind !== "small-tree";
      });
      for (const hit of hits ?? []) {
        if (!hit.hit || !hit.pickedMesh) continue;
        const metadata = hit.pickedMesh.metadata as OcclusionMetadata | undefined;
        const key = metadata?.occlusionId ?? `camera-prop:${hit.pickedMesh.uniqueId}`;
        detected.add(key);
        this.touchMeshState(key, hit.pickedMesh, now);
      }
    }

    this.detectedLastScan = detected.size;
    this.detectedSmallLastScan = [...detected].filter((key) => key.startsWith("small-tree:")).length;
    this.detectedMeshLastScan = this.detectedLastScan - this.detectedSmallLastScan;
    this.scans += 1;
  }

  private touchThinState(key: string, batch: SmallTreeOcclusionBatch, index: number, now: number) {
    let state = this.states.get(key) as ThinOcclusionState | undefined;
    if (!state) {
      state = { kind: "thin", key, batch, index, current: 1, lastSeenAt: now };
      this.states.set(key, state);
      this.fadesTriggered += 1;
    }
    state.lastSeenAt = now;
  }

  private touchMeshState(key: string, hitMesh: AbstractMesh, now: number) {
    let state = this.states.get(key) as MeshOcclusionState | undefined;
    if (!state) {
      const registered = this.meshGroups.get(key);
      state = {
        kind: "mesh",
        key,
        meshes: registered?.meshes ?? [hitMesh],
        baseVisibility: new Map(),
        lastAppliedVisibility: new Map(),
        current: 1,
        lastSeenAt: now,
      };
      for (const mesh of state.meshes) state.baseVisibility.set(mesh, mesh.visibility);
      this.states.set(key, state);
      this.fadesTriggered += 1;
    } else if (!state.meshes.includes(hitMesh) && !this.meshGroups.has(key)) {
      state.meshes.push(hitMesh);
      state.baseVisibility.set(hitMesh, hitMesh.visibility);
    }
    state.lastSeenAt = now;
  }

  private applyMeshVisibility(state: MeshOcclusionState) {
    for (const mesh of state.meshes) {
      if (mesh.isDisposed()) continue;
      const lastApplied = state.lastAppliedVisibility.get(mesh);
      if (lastApplied === undefined || Math.abs(mesh.visibility - lastApplied) > .001) {
        state.baseVisibility.set(mesh, Math.max(0, Math.min(1, mesh.visibility)));
      }
      const faded = (state.baseVisibility.get(mesh) ?? 1) * state.current;
      mesh.visibility = faded;
      state.lastAppliedVisibility.set(mesh, faded);
    }
  }

  private makePlayerRays(playerPosition: Vector3) {
    const centre = playerPosition.add(new Vector3(0, .12, 0));
    const upper = playerPosition.add(new Vector3(0, .88, 0));
    const forward = centre.subtract(this.camera.position);
    forward.y = 0;
    if (forward.lengthSquared() < .0001) forward.set(0, 0, 1);
    else forward.normalize();
    const right = new Vector3(forward.z, 0, -forward.x).scale(.34);
    const targets = [centre, upper, centre.add(right), centre.subtract(right)];
    return targets.map((target) => {
      const origin = this.camera.position.clone();
      const offset = target.subtract(origin);
      const length = Math.max(.01, offset.length() - .28);
      const direction = offset.normalize();
      return {
        origin,
        end: origin.add(direction.scale(length)),
        ray: new Ray(origin, direction, length),
      };
    });
  }
}

function refreshImportedWorldBounds(mesh: AbstractMesh) {
  mesh.refreshBoundingInfo(false, false);
  mesh.computeWorldMatrix(true);
  mesh.getBoundingInfo().update(mesh.getWorldMatrix());
}

function intersectsTreeProxy(origin: Vector3, end: Vector3, proxy: SmallTreeOcclusionProxy) {
  if (proxy.kind === "dead") {
    const trunkCentre = proxy.position.add(new Vector3(0, proxy.height * .5, 0));
    if (segmentIntersectsEllipsoid(
      origin,
      end,
      trunkCentre,
      new Vector3(
        Math.max(.22, proxy.width * .09),
        Math.max(.5, proxy.height * .5),
        Math.max(.22, proxy.depth * .09),
      ),
      proxy.yaw,
    )) return true;

    const branchesCentre = proxy.position.add(new Vector3(0, proxy.height * .68, 0));
    return segmentIntersectsEllipsoid(
      origin,
      end,
      branchesCentre,
      new Vector3(proxy.width * .48, proxy.height * .3, proxy.depth * .48),
      proxy.yaw,
    );
  }

  const trunkCentre = proxy.position.add(new Vector3(0, 2.25 * proxy.heightFactor, 0));
  if (segmentIntersectsEllipsoid(
    origin,
    end,
    trunkCentre,
    new Vector3(.46 * proxy.widthFactor, 2.25 * proxy.heightFactor, .46 * proxy.depthFactor),
    proxy.yaw,
  )) return true;

  const canopyCentre = proxy.position.add(new Vector3(0, 4.25 * proxy.heightFactor, 0));
  return segmentIntersectsEllipsoid(
    origin,
    end,
    canopyCentre,
    new Vector3(1.8 * proxy.widthFactor, 2.34 * proxy.heightFactor, 1.8 * proxy.depthFactor),
    proxy.yaw,
  );
}

function segmentIntersectsEllipsoid(
  origin: Vector3,
  end: Vector3,
  centre: Vector3,
  radii: Vector3,
  yaw: number,
) {
  const start = scaledLocalPoint(origin, centre, radii, yaw);
  const finish = scaledLocalPoint(end, centre, radii, yaw);
  const segment = finish.subtract(start);
  const lengthSquared = segment.lengthSquared();
  const amount = lengthSquared > .000001
    ? Math.max(0, Math.min(1, -Vector3.Dot(start, segment) / lengthSquared))
    : 0;
  return start.add(segment.scale(amount)).lengthSquared() <= 1;
}

function segmentIntersectsBox(origin: Vector3, end: Vector3, min: Vector3, max: Vector3) {
  const direction = end.subtract(origin);
  let enter = 0;
  let exit = 1;
  for (const axis of ["x", "y", "z"] as const) {
    const distance = direction[axis];
    if (Math.abs(distance) < .000001) {
      if (origin[axis] < min[axis] || origin[axis] > max[axis]) return false;
      continue;
    }
    const first = (min[axis] - origin[axis]) / distance;
    const second = (max[axis] - origin[axis]) / distance;
    enter = Math.max(enter, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
    if (enter > exit) return false;
  }
  return true;
}

function scaledLocalPoint(point: Vector3, centre: Vector3, radii: Vector3, yaw: number) {
  const dx = point.x - centre.x;
  const dz = point.z - centre.z;
  const cosine = Math.cos(yaw);
  const sine = Math.sin(yaw);
  return new Vector3(
    (dx * cosine - dz * sine) / Math.max(.05, radii.x),
    (point.y - centre.y) / Math.max(.05, radii.y),
    (dx * sine + dz * cosine) / Math.max(.05, radii.z),
  );
}
