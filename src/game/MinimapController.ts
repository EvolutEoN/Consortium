import { Vector3, VertexBuffer } from "@babylonjs/core";
import type { AbstractMesh } from "@babylonjs/core";
import type { FogOfWarController } from "./FogOfWarController";
import type { RealmName } from "./ForestMap";
import type { Level1Registry, WorldBounds } from "./Level1Loader";
import {
  MINIMAP_BASE_WIDTH,
  MINIMAP_EXPLORED_OPACITY,
  MINIMAP_UNEXPLORED_OPACITY,
  MINIMAP_UPDATE_INTERVAL_MS,
} from "./MinimapConfig";
import type { RealmManager } from "./RealmManager";
import type { TreeCrystalPuzzle } from "./TreeCrystalPuzzle";

type Projection = {
  minEast: number;
  maxEast: number;
  minNorth: number;
  maxNorth: number;
  width: number;
  height: number;
};

type RealmMinimapState = {
  realm: RealmName;
  projection: Projection;
  base: HTMLCanvasElement;
  fog: HTMLCanvasElement;
  fogContext: CanvasRenderingContext2D;
  fogImage: ImageData;
  fogSampleIndices: Int32Array;
  discovered: Set<string>;
  baseRenders: number;
};

// Keep the authored map axis-aligned in the HUD. LEVEL_NORTH_VECTOR is useful
// for world-facing defaults, but applying its slight route angle here rotated
// the entire ground outline and made the minimap look tilted.
const MINIMAP_NORTH_VECTOR = new Vector3(0, 0, -1);
const EAST_VECTOR = new Vector3(1, 0, 0);

export class MinimapController {
  private readonly context: CanvasRenderingContext2D;
  private readonly states: Record<RealmName, RealmMinimapState>;
  private lastDrawAt = Number.NEGATIVE_INFINITY;
  private draws = 0;
  private activeRealm: RealmName = "MAIN";

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly level: Level1Registry,
    private readonly fogOfWar: FogOfWarController,
    private readonly realms: RealmManager,
    private readonly puzzle: TreeCrystalPuzzle,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Minimap canvas 2D context is unavailable.");
    this.context = context;
    this.states = {
      MAIN: this.createRealmState("MAIN"),
      TORN: this.createRealmState("TORN"),
    };
    this.applyRealmCanvas("MAIN");
  }

  update(now: number, realm: RealmName, playerPosition: Vector3, playerYaw: number) {
    if (now - this.lastDrawAt < MINIMAP_UPDATE_INTERVAL_MS && realm === this.activeRealm) return;
    this.lastDrawAt = now;
    if (realm !== this.activeRealm) this.applyRealmCanvas(realm);
    const state = this.states[realm];
    this.updateDiscovery(state);
    this.updateFogCanvas(state);
    this.draw(state, playerPosition, playerYaw);
    this.draws += 1;
  }

  debugLine() {
    const state = this.states[this.activeRealm];
    return `Minimap: ${this.activeRealm} north-up (world north → screen up) | bases MAIN ${this.states.MAIN.baseRenders} TORN ${this.states.TORN.baseRenders} | discovered ${state.discovered.size} | draws ${this.draws}`;
  }

  dispose() {
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.canvas.classList.add("hidden");
  }

  private createRealmState(realm: RealmName): RealmMinimapState {
    const projection = projectionForBounds(this.level.realms[realm].groundBounds);
    const width = MINIMAP_BASE_WIDTH;
    const height = Math.max(180, Math.round(width * projection.height / Math.max(.001, projection.width)));
    const base = document.createElement("canvas");
    base.width = width;
    base.height = height;
    const baseContext = base.getContext("2d");
    if (!baseContext) throw new Error(`Minimap ${realm} base canvas is unavailable.`);
    this.renderStaticBase(baseContext, realm, projection, width, height);

    const fog = document.createElement("canvas");
    fog.width = width;
    fog.height = height;
    const fogContext = fog.getContext("2d");
    if (!fogContext) throw new Error(`Minimap ${realm} Fog canvas is unavailable.`);
    const fogImage = fogContext.createImageData(width, height);
    const fogSampleIndices = this.buildFogSampleIndices(realm, projection, width, height);
    return {
      realm,
      projection,
      base,
      fog,
      fogContext,
      fogImage,
      fogSampleIndices,
      discovered: new Set<string>(),
      baseRenders: 1,
    };
  }

  private renderStaticBase(
    context: CanvasRenderingContext2D,
    realm: RealmName,
    projection: Projection,
    width: number,
    height: number,
  ) {
    context.clearRect(0, 0, width, height);
    context.fillStyle = realm === "MAIN" ? "#17231C" : "#160D22";
    context.fillRect(0, 0, width, height);
    const imported = this.level.realms[realm];
    this.drawMeshTriangles(context, imported.groundMeshes, projection, width, height, realm === "MAIN" ? "#46523A" : "#28143B");
    this.drawMeshTriangles(context, imported.pathMeshes, projection, width, height, realm === "MAIN" ? "#B6A987" : "#6A607A");
    this.drawMeshTriangles(context, imported.pitMeshes, projection, width, height, realm === "MAIN" ? "#281D38" : "#100918");
  }

  private drawMeshTriangles(
    context: CanvasRenderingContext2D,
    meshes: AbstractMesh[],
    projection: Projection,
    width: number,
    height: number,
    colour: string,
  ) {
    context.fillStyle = colour;
    for (const mesh of meshes) {
      const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
      const indices = mesh.getIndices();
      if (!positions || !indices) continue;
      mesh.computeWorldMatrix(true);
      const world = mesh.getWorldMatrix();
      const point = new Vector3();
      for (let offset = 0; offset + 2 < indices.length; offset += 3) {
        context.beginPath();
        for (let corner = 0; corner < 3; corner += 1) {
          const vertex = indices[offset + corner] * 3;
          Vector3.TransformCoordinatesFromFloatsToRef(
            positions[vertex],
            positions[vertex + 1],
            positions[vertex + 2],
            world,
            point,
          );
          const projected = projectWorld(point, projection, width, height);
          if (corner === 0) context.moveTo(projected.x, projected.y);
          else context.lineTo(projected.x, projected.y);
        }
        context.closePath();
        context.fill();
      }
    }
  }

  private buildFogSampleIndices(
    realm: RealmName,
    projection: Projection,
    width: number,
    height: number,
  ) {
    const mask = this.fogOfWar.getMask(realm);
    const samples = new Int32Array(width * height);
    samples.fill(-1);
    const world = new Vector3();
    for (let y = 0; y < height; y += 1) {
      const north = projection.maxNorth - (y + .5) / height * projection.height;
      for (let x = 0; x < width; x += 1) {
        // The display projection intentionally mirrors east-west. Sample fog
        // with the inverse mapping so it stays aligned with the base and
        // every projected gameplay marker.
        const east = projection.maxEast - (x + .5) / width * projection.width;
        world.set(
          EAST_VECTOR.x * east + MINIMAP_NORTH_VECTOR.x * north,
          0,
          EAST_VECTOR.z * east + MINIMAP_NORTH_VECTOR.z * north,
        );
        const normalized = this.fogOfWar.worldToNormalized(realm, world);
        if (normalized.u < 0 || normalized.u > 1 || normalized.v < 0 || normalized.v > 1) continue;
        const maskX = Math.max(0, Math.min(mask.resolution - 1, Math.round(normalized.u * (mask.resolution - 1))));
        const maskY = Math.max(0, Math.min(mask.resolution - 1, Math.round(normalized.v * (mask.resolution - 1))));
        samples[y * width + x] = maskY * mask.resolution + maskX;
      }
    }
    return samples;
  }

  private updateFogCanvas(state: RealmMinimapState) {
    const mask = this.fogOfWar.getMask(state.realm);
    const pixels = state.fogImage.data;
    const colour = state.realm === "MAIN" ? [2, 8, 6] : [8, 2, 13];
    for (let pixelIndex = 0; pixelIndex < state.fogSampleIndices.length; pixelIndex += 1) {
      const maskIndex = state.fogSampleIndices[pixelIndex];
      const explored = maskIndex >= 0 ? mask.explored[maskIndex] / 255 : 0;
      const visible = maskIndex >= 0 ? mask.current[maskIndex] / 255 : 0;
      const exploredOpacity = MINIMAP_UNEXPLORED_OPACITY
        + (MINIMAP_EXPLORED_OPACITY - MINIMAP_UNEXPLORED_OPACITY) * explored;
      const opacity = exploredOpacity * (1 - visible);
      const offset = pixelIndex * 4;
      pixels[offset] = colour[0];
      pixels[offset + 1] = colour[1];
      pixels[offset + 2] = colour[2];
      pixels[offset + 3] = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
    }
    state.fogContext.putImageData(state.fogImage, 0, 0);
  }

  private updateDiscovery(state: RealmMinimapState) {
    const imported = this.level.realms[state.realm];
    imported.splitPlates.forEach((plate, index) => {
      if (this.fogOfWar.isWorldPositionExplored(plate.position, state.realm)) state.discovered.add(`split:${index}`);
    });
    this.level.treeSites.forEach((tree, index) => {
      const position = new Vector3(tree.x, tree.y, tree.z);
      if (this.fogOfWar.isWorldPositionExplored(position, state.realm)) state.discovered.add(`tree:${index}`);
    });
    if (imported.spawnPlate && this.fogOfWar.isWorldPositionExplored(imported.spawnPlate.position, state.realm)) {
      state.discovered.add("spawn");
    }
    if (imported.exitPlate && this.fogOfWar.isWorldPositionExplored(imported.exitPlate.position, state.realm)) {
      state.discovered.add("exit");
    }
  }

  private draw(state: RealmMinimapState, playerPosition: Vector3, playerYaw: number) {
    const width = state.base.width;
    const height = state.base.height;
    this.context.clearRect(0, 0, width, height);
    this.context.drawImage(state.base, 0, 0);
    this.context.drawImage(state.fog, 0, 0);
    this.drawDiscoveredMarkers(state);
    this.drawPlayer(state, playerPosition, playerYaw);
    this.drawNorthIndicator(width);
    this.context.strokeStyle = "#A9C8DCAA";
    this.context.lineWidth = 2;
    this.context.strokeRect(1, 1, width - 2, height - 2);
  }

  private drawDiscoveredMarkers(state: RealmMinimapState) {
    const width = state.base.width;
    const height = state.base.height;
    const imported = this.level.realms[state.realm];
    imported.splitPlates.forEach((plate, index) => {
      if (!state.discovered.has(`split:${index}`)) return;
      const point = projectWorld(plate.position, state.projection, width, height);
      this.context.fillStyle = "#67D9F4";
      this.context.save();
      this.context.translate(point.x, point.y);
      this.context.rotate(Math.PI / 4);
      this.context.fillRect(-2.7, -2.7, 5.4, 5.4);
      this.context.restore();
    });
    this.level.treeSites.forEach((tree, index) => {
      if (!state.discovered.has(`tree:${index}`)) return;
      const point = projectWorld(new Vector3(tree.x, tree.y, tree.z), state.projection, width, height);
      const cleansed = this.puzzle.getTree(tree.name)?.isCleansed ?? false;
      this.context.beginPath();
      this.context.arc(point.x, point.y, 4, 0, Math.PI * 2);
      this.context.fillStyle = cleansed ? "#79F4BE" : "#E3B66B";
      this.context.fill();
      this.context.strokeStyle = "#10151C";
      this.context.lineWidth = 1.2;
      this.context.stroke();
    });
    if (imported.spawnPlate && state.discovered.has("spawn")) {
      this.drawPlateMarker(imported.spawnPlate.position, state, "#F1D777", false);
    }
    if (imported.exitPlate && state.discovered.has("exit")) {
      this.drawPlateMarker(imported.exitPlate.position, state, this.realms.isExitActive ? "#7CFFD3" : "#E66B73", this.realms.isExitActive);
    }
  }

  private drawPlateMarker(position: Vector3, state: RealmMinimapState, colour: string, highlighted: boolean) {
    const point = projectWorld(position, state.projection, state.base.width, state.base.height);
    this.context.beginPath();
    this.context.arc(point.x, point.y, highlighted ? 6 : 4.5, 0, Math.PI * 2);
    this.context.fillStyle = colour;
    this.context.fill();
    if (highlighted) {
      this.context.strokeStyle = "#DFFFF5";
      this.context.lineWidth = 2;
      this.context.stroke();
    }
  }

  private drawPlayer(state: RealmMinimapState, position: Vector3, yaw: number) {
    const point = projectWorld(position, state.projection, state.base.width, state.base.height);
    const forward = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    // Match the single east-west flip in projectWorld.
    let directionX = -Vector3.Dot(forward, EAST_VECTOR);
    let directionY = -Vector3.Dot(forward, MINIMAP_NORTH_VECTOR);
    const length = Math.max(.001, Math.hypot(directionX, directionY));
    directionX /= length;
    directionY /= length;
    const perpendicularX = -directionY;
    const perpendicularY = directionX;
    this.context.beginPath();
    this.context.moveTo(point.x + directionX * 8, point.y + directionY * 8);
    this.context.lineTo(point.x - directionX * 5 + perpendicularX * 4.5, point.y - directionY * 5 + perpendicularY * 4.5);
    this.context.lineTo(point.x - directionX * 5 - perpendicularX * 4.5, point.y - directionY * 5 - perpendicularY * 4.5);
    this.context.closePath();
    this.context.fillStyle = "#FFFFFF";
    this.context.fill();
    this.context.strokeStyle = "#228FD4";
    this.context.lineWidth = 2;
    this.context.stroke();
  }

  private drawNorthIndicator(width: number) {
    this.context.fillStyle = "#F3F7FF";
    this.context.font = "700 12px ui-monospace, monospace";
    this.context.textAlign = "center";
    this.context.textBaseline = "top";
    this.context.fillText("N", width / 2, 7);
    this.context.strokeStyle = "#F3F7FF";
    this.context.lineWidth = 1.5;
    this.context.beginPath();
    this.context.moveTo(width / 2, 23);
    this.context.lineTo(width / 2, 32);
    this.context.stroke();
  }

  private applyRealmCanvas(realm: RealmName) {
    this.activeRealm = realm;
    const state = this.states[realm];
    this.canvas.width = state.base.width;
    this.canvas.height = state.base.height;
    this.canvas.dataset.realm = realm;
    this.canvas.setAttribute("aria-label", `Level minimap, ${realm} Realm, north up`);
    this.canvas.classList.remove("hidden");
  }
}

function projectionForBounds(bounds: WorldBounds): Projection {
  const corners = [
    new Vector3(bounds.min.x, 0, bounds.min.z),
    new Vector3(bounds.min.x, 0, bounds.max.z),
    new Vector3(bounds.max.x, 0, bounds.min.z),
    new Vector3(bounds.max.x, 0, bounds.max.z),
  ];
  const eastValues = corners.map((corner) => Vector3.Dot(corner, EAST_VECTOR));
  const northValues = corners.map((corner) => Vector3.Dot(corner, MINIMAP_NORTH_VECTOR));
  const minEast = Math.min(...eastValues);
  const maxEast = Math.max(...eastValues);
  const minNorth = Math.min(...northValues);
  const maxNorth = Math.max(...northValues);
  return {
    minEast,
    maxEast,
    minNorth,
    maxNorth,
    width: maxEast - minEast,
    height: maxNorth - minNorth,
  };
}

function projectWorld(position: Vector3, projection: Projection, width: number, height: number) {
  const east = Vector3.Dot(position, EAST_VECTOR);
  const north = Vector3.Dot(position, MINIMAP_NORTH_VECTOR);
  return {
    // Horizontal flip only: north-up remains unchanged.
    x: (projection.maxEast - east) / Math.max(.001, projection.width) * width,
    y: (projection.maxNorth - north) / Math.max(.001, projection.height) * height,
  };
}
