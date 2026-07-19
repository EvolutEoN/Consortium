import {
  Constants,
  Mesh,
  MeshBuilder,
  RawTexture,
  ShaderMaterial,
  Texture,
  Vector3,
} from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { RealmName } from "./ForestMap";
import {
  FOG_EXPLORED_OPACITY,
  FOG_MASK_RESOLUTION,
  FOG_SOFT_EDGE_RADIUS,
  FOG_UNEXPLORED_OPACITY,
  FOG_UPDATE_INTERVAL_MS,
  FOG_VISIBLE_OPACITY,
  FOG_VISION_RADIUS,
} from "./FogOfWarConfig";
import type { Level1Registry, WorldBounds } from "./Level1Loader";

export type FogMaskView = {
  resolution: number;
  explored: Uint8Array;
  current: Uint8Array;
  bounds: WorldBounds;
};

type RealmFogState = FogMaskView & {
  realm: RealmName;
  texture: RawTexture;
  material: ShaderMaterial;
  overlay: Mesh;
  rgba: Uint8Array;
  updates: number;
  exploredPercent: number;
  visiblePercent: number;
};

const REALM_FOG_COLOURS: Record<RealmName, [number, number, number]> = {
  MAIN: [5, 14, 11],
  TORN: [15, 5, 24],
};

export class FogOfWarController {
  private readonly states: Record<RealmName, RealmFogState>;
  private activeRealm: RealmName = "MAIN";
  private lastUpdateAt = Number.NEGATIVE_INFINITY;
  private lastPaintMs = 0;
  private lastComposeMs = 0;
  private lastUploadMs = 0;

  constructor(private readonly scene: Scene, level: Level1Registry) {
    this.states = {
      MAIN: this.createRealmState("MAIN", level),
      TORN: this.createRealmState("TORN", level),
    };
    this.scene.setRenderingAutoClearDepthStencil(1, true, true, true);
    this.scene.setRenderingAutoClearDepthStencil(2, true, true, true);
    this.composeAndUpload(this.states.MAIN);
    this.composeAndUpload(this.states.TORN);
  }

  update(now: number, realm: RealmName, playerPosition: Vector3) {
    if (realm !== this.activeRealm) {
      const previous = this.states[this.activeRealm];
      previous.current.fill(0);
      this.composeAndUpload(previous);
      this.activeRealm = realm;
      this.lastUpdateAt = Number.NEGATIVE_INFINITY;
    }
    if (now - this.lastUpdateAt < FOG_UPDATE_INTERVAL_MS) return;
    this.lastUpdateAt = now;
    const state = this.states[realm];
    const paintStartsAt = performance.now();
    this.paintPlayerVision(state, playerPosition);
    this.lastPaintMs = performance.now() - paintStartsAt;
    const composeStartsAt = performance.now();
    this.composeAndUpload(state);
    this.lastComposeMs = performance.now() - composeStartsAt;
    state.updates += 1;
  }

  isWorldPositionVisible(position: Vector3, realm: RealmName = this.activeRealm) {
    const sample = this.sampleMask(this.states[realm], position);
    return sample !== null && this.states[realm].current[sample] >= 128;
  }

  isWorldPositionExplored(position: Vector3, realm: RealmName = this.activeRealm) {
    const sample = this.sampleMask(this.states[realm], position);
    return sample !== null && this.states[realm].explored[sample] >= 32;
  }

  revealImmediately(now: number, realm: RealmName, playerPosition: Vector3) {
    this.lastUpdateAt = Number.NEGATIVE_INFINITY;
    this.update(now, realm, playerPosition);
  }

  getMask(realm: RealmName): FogMaskView {
    const state = this.states[realm];
    return {
      resolution: state.resolution,
      explored: state.explored,
      current: state.current,
      bounds: state.bounds,
    };
  }

  worldToNormalized(realm: RealmName, position: Vector3) {
    const bounds = this.states[realm].bounds;
    const width = Math.max(.001, bounds.max.x - bounds.min.x);
    const depth = Math.max(.001, bounds.max.z - bounds.min.z);
    return {
      u: (position.x - bounds.min.x) / width,
      v: (bounds.max.z - position.z) / depth,
    };
  }

  debugLine() {
    const main = this.states.MAIN;
    const torn = this.states.TORN;
    const active = this.states[this.activeRealm];
    return `Fog: active ${this.activeRealm} updates ${active.updates} | explored MAIN ${main.exploredPercent.toFixed(1)}% TORN ${torn.exploredPercent.toFixed(1)}% | visible ${active.visiblePercent.toFixed(1)}% | cpu ${this.lastPaintMs.toFixed(1)}/${this.lastComposeMs.toFixed(1)}ms upload ${this.lastUploadMs.toFixed(1)}ms`;
  }

  dispose() {
    for (const state of Object.values(this.states)) {
      state.overlay.dispose(false, false);
      state.material.dispose(false, false);
      state.texture.dispose();
    }
  }

  private createRealmState(realm: RealmName, level: Level1Registry): RealmFogState {
    const importedRealm = level.realms[realm];
    const bounds = {
      min: importedRealm.groundBounds.min.clone(),
      max: importedRealm.groundBounds.max.clone(),
    };
    const rgba = new Uint8Array(FOG_MASK_RESOLUTION * FOG_MASK_RESOLUTION * 4);
    const texture = RawTexture.CreateRGBATexture(
      rgba,
      FOG_MASK_RESOLUTION,
      FOG_MASK_RESOLUTION,
      this.scene,
      false,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
    );
    texture.name = `fog-mask-${realm.toLowerCase()}`;
    texture.hasAlpha = true;
    texture.wrapU = Texture.CLAMP_ADDRESSMODE;
    texture.wrapV = Texture.CLAMP_ADDRESSMODE;

    const material = new ShaderMaterial(
      `fog-overlay-${realm.toLowerCase()}-material`,
      this.scene,
      {
        vertexSource: `
          precision highp float;
          attribute vec3 position;
          attribute vec2 uv;
          uniform mat4 worldViewProjection;
          varying vec2 vUV;
          void main(void) {
            vUV = uv;
            gl_Position = worldViewProjection * vec4(position, 1.0);
          }
        `,
        fragmentSource: `
          precision mediump float;
          varying vec2 vUV;
          uniform sampler2D fogMask;
          void main(void) {
            gl_FragColor = texture2D(fogMask, vec2(vUV.x, 1.0 - vUV.y));
          }
        `,
      },
      {
        attributes: ["position", "uv"],
        uniforms: ["worldViewProjection"],
        samplers: ["fogMask"],
        needAlphaBlending: true,
        needAlphaTesting: false,
      },
    );
    material.setTexture("fogMask", texture);
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alphaMode = Constants.ALPHA_COMBINE;

    const width = Math.max(.001, bounds.max.x - bounds.min.x);
    const depth = Math.max(.001, bounds.max.z - bounds.min.z);
    const overlay = MeshBuilder.CreateGround(`fog-overlay-${realm.toLowerCase()}`, {
      width,
      height: depth,
      subdivisions: 1,
    }, this.scene);
    overlay.position.set(
      (bounds.min.x + bounds.max.x) * .5,
      bounds.max.y + .065,
      (bounds.min.z + bounds.max.z) * .5,
    );
    overlay.material = material;
    overlay.parent = importedRealm.root;
    overlay.isPickable = false;
    overlay.checkCollisions = false;
    overlay.renderingGroupId = 1;
    overlay.alphaIndex = 100;
    overlay.metadata = { realm, fogOverlay: true, cameraOccluder: false };

    const length = FOG_MASK_RESOLUTION * FOG_MASK_RESOLUTION;
    return {
      realm,
      resolution: FOG_MASK_RESOLUTION,
      explored: new Uint8Array(length),
      current: new Uint8Array(length),
      bounds,
      texture,
      material,
      overlay,
      rgba,
      updates: 0,
      exploredPercent: 0,
      visiblePercent: 0,
    };
  }

  private paintPlayerVision(state: RealmFogState, position: Vector3) {
    const resolution = state.resolution;
    const width = Math.max(.001, state.bounds.max.x - state.bounds.min.x);
    const depth = Math.max(.001, state.bounds.max.z - state.bounds.min.z);
    const centre = this.worldToNormalized(state.realm, position);
    const centreX = centre.u * (resolution - 1);
    const centreY = centre.v * (resolution - 1);
    const pixelRadiusX = FOG_VISION_RADIUS / width * resolution;
    const pixelRadiusY = FOG_VISION_RADIUS / depth * resolution;
    const minX = Math.max(0, Math.floor(centreX - pixelRadiusX - 1));
    const maxX = Math.min(resolution - 1, Math.ceil(centreX + pixelRadiusX + 1));
    const minY = Math.max(0, Math.floor(centreY - pixelRadiusY - 1));
    const maxY = Math.min(resolution - 1, Math.ceil(centreY + pixelRadiusY + 1));
    const innerRadius = Math.max(0, FOG_VISION_RADIUS - FOG_SOFT_EDGE_RADIUS);

    state.current.fill(0);
    for (let y = minY; y <= maxY; y += 1) {
      const dz = (y - centreY) / resolution * depth;
      for (let x = minX; x <= maxX; x += 1) {
        const dx = (x - centreX) / resolution * width;
        const distance = Math.hypot(dx, dz);
        if (distance > FOG_VISION_RADIUS) continue;
        const visibility = distance <= innerRadius
          ? 1
          : 1 - (distance - innerRadius) / Math.max(.001, FOG_SOFT_EDGE_RADIUS);
        const index = y * resolution + x;
        const value = Math.round(Math.max(0, Math.min(1, visibility)) * 255);
        state.current[index] = Math.max(state.current[index], value);
        state.explored[index] = Math.max(state.explored[index], value);
      }
    }
  }

  private composeAndUpload(state: RealmFogState) {
    const pixels = state.rgba;
    const [red, green, blue] = REALM_FOG_COLOURS[state.realm];
    let exploredPixels = 0;
    let visiblePixels = 0;
    for (let index = 0; index < state.explored.length; index += 1) {
      const explored = state.explored[index] / 255;
      const visible = state.current[index] / 255;
      const exploredOpacity = FOG_UNEXPLORED_OPACITY
        + (FOG_EXPLORED_OPACITY - FOG_UNEXPLORED_OPACITY) * explored;
      const opacity = exploredOpacity + (FOG_VISIBLE_OPACITY - exploredOpacity) * visible;
      const pixel = index * 4;
      pixels[pixel] = red;
      pixels[pixel + 1] = green;
      pixels[pixel + 2] = blue;
      pixels[pixel + 3] = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
      if (state.explored[index] >= 32) exploredPixels += 1;
      if (state.current[index] >= 128) visiblePixels += 1;
    }
    state.exploredPercent = exploredPixels / state.explored.length * 100;
    state.visiblePercent = visiblePixels / state.current.length * 100;
    const uploadStartsAt = performance.now();
    state.texture.update(state.rgba);
    this.lastUploadMs = performance.now() - uploadStartsAt;
  }

  private sampleMask(state: RealmFogState, position: Vector3) {
    const normalized = this.worldToNormalized(state.realm, position);
    if (normalized.u < 0 || normalized.u > 1 || normalized.v < 0 || normalized.v > 1) return null;
    const x = Math.max(0, Math.min(state.resolution - 1, Math.round(normalized.u * (state.resolution - 1))));
    const y = Math.max(0, Math.min(state.resolution - 1, Math.round(normalized.v * (state.resolution - 1))));
    return y * state.resolution + x;
  }
}
