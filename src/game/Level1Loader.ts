import "@babylonjs/loaders/glTF";
import {
  AbstractMesh,
  ImportMeshAsync,
  InstancedMesh,
  Matrix,
  Mesh,
  MeshBuilder,
  Quaternion,
  TransformNode,
  Vector3,
  VertexBuffer,
} from "@babylonjs/core";
import type { ISceneLoaderAsyncResult, Material, Node, Scene } from "@babylonjs/core";
import type { RealmName, TreeSite } from "./ForestMap";
import { LevelMaterialManager } from "./LevelMaterialManager";
import { PLAYER_MAX_STEP_HEIGHT } from "./MovementConfig";
import { runtimeAssetUrl } from "./runtimeAssetUrl";

export const LEVEL1_MAIN_ASSET_PATH = runtimeAssetUrl("assets/levels/level1/web/main/level1_main_realm.gltf");
export const LEVEL1_TORN_ASSET_PATH = runtimeAssetUrl("assets/levels/level1/web/torn/level1_torn_realm.gltf");
export const LEVEL1_MAIN_ASSET_REVISION = "2026-07-20-partitioned-web-r3";
export const LEVEL1_TORN_ASSET_REVISION = "2026-07-20-partitioned-web-r3";
export const LEVEL1_MAIN_ASSET_URL = `${LEVEL1_MAIN_ASSET_PATH}?revision=${LEVEL1_MAIN_ASSET_REVISION}`;
export const LEVEL1_TORN_ASSET_URL = `${LEVEL1_TORN_ASSET_PATH}?revision=${LEVEL1_TORN_ASSET_REVISION}`;
// Backwards-compatible aggregate diagnostics used by the runtime log.
export const LEVEL1_ASSET_REVISION = `main:${LEVEL1_MAIN_ASSET_REVISION}|torn:${LEVEL1_TORN_ASSET_REVISION}`;
export const LEVEL1_ASSET_URL = `${LEVEL1_MAIN_ASSET_URL} + ${LEVEL1_TORN_ASSET_URL}`;
export const LEVEL1_EXPECTED_PROC_TREE_COUNT = 1565;
export const LEVEL1_EXPECTED_TORN_TREE_COUNT = 590;
export const LEVEL1_ROOT_SCALE = 1;
// Both authored level packages contain the final visual tree heights. Keep those transforms
// intact instead of applying another runtime vertical multiplier.
export const MAIN_REALM_SMALL_TREE_HEIGHT_MULTIPLIER = 1;

const ANCIENT_TREE_BODY_NAME = /^anc(?:ient|eint)[_\s-]*tree[_\s-]*\d+$/i;
const ANCIENT_CRYSTAL_NAME = /anc(?:ient|eint)[_\s-]*tree[_\s-]*(\d+).*crystal[_\s-]*(\d+)/i;
const COMPOSITE_ENEMY_ZONE_NAME = /^spawn_(\d+)_ranged_(\d+)_(?:melee|meele)_(\d+)(?:\.(\d+))?$/i;
const SIMPLE_ENEMY_ZONE_NAME = /^spawn[\s_-]*([1-5])(?:[\s_-]+(\d+)|\.(\d+))?$/i;
const TREE_GUARD_ZONE_NAME = /^spawn[\s_-]*5[\s_-]*tree[\s_-]*guards?[\s_-]*\d+(?:\.\d+)?$/i;
const FOOTPRINT_GRID_SIZE = 4;
export const LEVEL1_REQUIRED_NAMES = [
  "GEO_Main_Ground",
  "NAV_Main_Path",
  "MARK_Main_Realm_Plate_000..006",
  "COL_Main_Realm_Plate_002 (x7)",
  "Anceint_Tree_000..004",
  "MARK_Spawn_Plate + COL_Spawn_Plate",
  "MARK_Exit_Plate + COL_Exit_Plate",
] as const;

export type MovementSurface = "ground" | "path" | "pit" | "plate";

export type LevelLoadingTask =
  | "main-realm"
  | "torn-realm"
  | "collision-nav"
  | "vegetation"
  | "materials";

export type LevelLoadingUpdate = {
  task: LevelLoadingTask;
  message: string;
  progress?: number;
  pending?: boolean;
  loadedBytes?: number;
  totalBytes?: number;
};

export type MarkerPlacement = {
  name: string;
  position: Vector3;
  yaw: number;
  width: number;
  depth: number;
  height: number;
};

export type PlatePlacement = {
  name: string;
  position: Vector3;
  radius: number;
  size: Vector3;
  collisionHeight: number;
};

export type ImportedRealm = {
  root: TransformNode;
  groundMeshes: AbstractMesh[];
  pathMeshes: AbstractMesh[];
  pitMeshes: AbstractMesh[];
  blockerMeshes: AbstractMesh[];
  blockerFootprints: CachedPlanarFootprint[];
  plateCollisionMeshes: AbstractMesh[];
  enemySpawnZones: EnemySpawnZone[];
  splitPlates: PlatePlacement[];
  spawnPlate: PlatePlacement | null;
  exitPlate: PlatePlacement | null;
  groundBounds: WorldBounds;
};

export type WorldBounds = {
  min: Vector3;
  max: Vector3;
};

export type PlanarFootprintTriangle = {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  cx: number;
  cz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

/** Cached transformed geometry with a coarse grid used only as a broad phase. */
export type CachedPlanarFootprint = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cellSize: number;
  triangles: readonly PlanarFootprintTriangle[];
  cells: ReadonlyMap<string, readonly number[]>;
};

export type EnemySpawnZone = {
  /** Unique, stable ID derived from the authored counts, index, and exporter suffix. */
  id: string;
  zoneIndex: string;
  realm: RealmName;
  sourceName: string;
  rangedCount: number;
  meleeCount: number;
  centre: Vector3;
  bounds: WorldBounds;
  worldTransform: Matrix;
  footprint: CachedPlanarFootprint;
};

export type MarkerAlignmentDiagnostic = {
  name: string;
  mainPosition: Vector3;
  tornPosition: Vector3;
  positionalDifference: number;
};

export type Level1Statistics = {
  requiredObjects: string[];
  tornNamingSchema: string;
  rootScale: number;
  procMarkersFound: number;
  procMarkersReplaced: number;
  mainProcMarkersFound: number;
  tornProcMarkersFound: number;
  medianMarkerDimensions: Vector3;
  mainMedianMarkerDimensions: Vector3;
  tornMedianMarkerDimensions: Vector3;
  tornToMainMedianHeightRatio: number;
  minimumTornTreeHeight: number;
  maximumTornTreeHeight: number;
  minimumTreeHeightFactor: number;
  maximumTreeHeightFactor: number;
  minimumTreeHorizontalFactor: number;
  maximumTreeHorizontalFactor: number;
  mapDimensions: Vector3;
  tornMapDimensions: Vector3;
  groundDimensions: Vector3;
  overallDimensions: Vector3;
  pathDimensions: Vector3;
  tornPathDimensions: Vector3;
  blockerDimensions: Vector3;
  realmPlateCollisionHeight: number;
  ancientTreeSourceHeight: number;
  ancientTreeHeightScale: number;
  ancientTreeMeshCount: number;
  ancientCrystalMeshCount: number;
  markerAlignment: MarkerAlignmentDiagnostic[];
};

export type SmallTreeOcclusionBatch = {
  realm: RealmName;
  meshes: Mesh[];
  colourData: Float32Array;
  markerCount: number;
  proxies: SmallTreeOcclusionProxy[];
};

export type SmallTreeOcclusionProxy = {
  kind: "leafy" | "dead";
  position: Vector3;
  yaw: number;
  width: number;
  depth: number;
  height: number;
  widthFactor: number;
  depthFactor: number;
  heightFactor: number;
};

export type AncientTreeOccluder = {
  id: string;
  realm: RealmName;
  meshes: AbstractMesh[];
};

export type AncientTreeVisual = {
  id: string;
  sourceId: number;
  treeMeshes: Record<RealmName, AbstractMesh[]>;
  crystalMeshes: Record<RealmName, Map<number, AbstractMesh[]>>;
};

export type LevelOcclusionRegistry = {
  smallTrees: Record<RealmName, SmallTreeOcclusionBatch>;
  ancientTrees: AncientTreeOccluder[];
};

export type Level1Registry = {
  realms: Record<RealmName, ImportedRealm>;
  materials: LevelMaterialManager;
  treeSites: TreeSite[];
  ancientTreeVisuals: Map<string, AncientTreeVisual>;
  spawnPosition: Vector3;
  exitPosition: Vector3;
  exitRadius: number;
  occlusion: LevelOcclusionRegistry;
  statistics: Level1Statistics;
};

type ClassifiedRealm = ImportedRealm & {
  result: ISceneLoaderAsyncResult;
  exactNodes: Map<string, Node>;
  names: RealmObjectNames;
  procNodes: Node[];
  ancientSources: AncientTreeSource[];
  plateColliderHeight: number;
};

type RealmObjectNames = {
  schema: "main-realm-plate" | "torn-realm-plate";
  ground: string;
  path: string;
  pit: string | null;
  blocker: string | null;
  split: string[];
  plateCollisionPrefix: string;
  spawn: string | null;
  exit: string | null;
  spawnCollision: string | null;
  exitCollision: string | null;
  procPrefixes: string[];
};

type AncientTreeSource = {
  sourceId: number;
  body: AbstractMesh;
  crystals: Map<number, AbstractMesh[]>;
};

type PreparedAncientTree = {
  realm: RealmName;
  treeMeshes: AbstractMesh[];
  crystalMeshes: Map<number, AbstractMesh[]>;
  site: TreeSite;
  sourceHeight: number;
  basePosition: Vector3;
};

type ScaledMarker = MarkerPlacement & {
  widthFactor: number;
  depthFactor: number;
  horizontalFactor: number;
  heightFactor: number;
};

export class Level1Loader {
  private readonly importedRoots: TransformNode[] = [];
  private readonly importedSourceMaterials = new Set<Material>();
  private activeMaterials: LevelMaterialManager | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly reportProgress: (update: LevelLoadingUpdate) => void = () => undefined,
  ) {}

  async load(): Promise<Level1Registry> {
    this.disposeImportedLayout();
    const materials = new LevelMaterialManager(this.scene);
    this.activeMaterials = materials;
    this.reportProgress({ task: "main-realm", progress: 0, message: "Loading Main Realm GLB..." });
    this.reportProgress({ task: "torn-realm", progress: 0, message: "Waiting for Torn Realm GLB..." });
    this.reportProgress({ task: "collision-nav", progress: 0, message: "Waiting to validate collision and navigation..." });
    this.reportProgress({ task: "vegetation", progress: 0, message: "Waiting to build forest visuals..." });
    this.reportProgress({ task: "materials", progress: 0, message: "Waiting to wire level materials..." });
    try {
      const main = await this.importRealm("MAIN", materials);
      this.reportProgress({ task: "main-realm", progress: 1, message: "Main Realm low-poly GLB imported." });
      const torn = await this.importRealm("TORN", materials);
      this.reportProgress({ task: "torn-realm", progress: 1, message: "Torn Realm low-poly GLB imported." });
      const mainScaleDiagnostics = this.validateScale(main);
      const tornScaleDiagnostics = this.validateScale(torn);
      this.reportProgress({ task: "collision-nav", progress: .45, message: "Terrain, path, and realm-plate schema validated..." });

      const mainProc = main.procNodes
        .map((node) => extractMarkerPlacement(node))
        .sort(compareMarkerSpatially);
      const tornProc = torn.procNodes
        .map((node) => extractMarkerPlacement(node))
        .sort(compareMarkerSpatially)
        .map((marker, index) => ({ ...marker, name: `PROC_TornTree_${pad4(index)}` }));

      const mainMedians = new Vector3(
        median(mainProc.map((marker) => marker.width)),
        median(mainProc.map((marker) => marker.height)),
        median(mainProc.map((marker) => marker.depth)),
      );
      const tornMedians = new Vector3(
        median(tornProc.map((marker) => marker.width)),
        median(tornProc.map((marker) => marker.height)),
        median(tornProc.map((marker) => marker.depth)),
      );
      const mainScaled = scaleMarkers(mainProc, mainMedians);
      // Torn factors deliberately use the Main median. This preserves the
      // authored approximately-two-times height instead of normalising it away.
      const tornScaled = scaleMarkers(tornProc, mainMedians);
      const smallTrees = {
        MAIN: this.createSmallTreeInstances("MAIN", main.root, mainScaled, materials),
        TORN: this.createSmallTreeInstances("TORN", torn.root, tornScaled, materials),
      };
      disposeNodes(main.procNodes);
      disposeNodes(torn.procNodes);
      this.reportProgress({
        task: "vegetation",
        progress: .55,
        message: `${mainProc.length} Main (2x tall) and ${tornProc.length} Torn forest placements rebuilt...`,
      });

      const ancient = this.prepareAncientTrees(main, torn, materials);
      pruneEmptyImportedTransforms(main.result, main.root);
      pruneEmptyImportedTransforms(torn.result, torn.root);
      this.reportProgress({ task: "collision-nav", progress: 1, message: "Forest boundary and walkable plate collisions integrated." });
      this.reportProgress({ task: "vegetation", progress: 1, message: "Low-poly Ancient Trees and crystal sources integrated." });
      torn.root.setEnabled(false);
      main.root.setEnabled(true);

      const minimumTreeHeightFactor = Math.min(...mainScaled.map((marker) => marker.heightFactor));
      const maximumTreeHeightFactor = Math.max(...mainScaled.map((marker) => marker.heightFactor));
      const minimumTreeHorizontalFactor = Math.min(...mainScaled.map((marker) => marker.horizontalFactor));
      const maximumTreeHorizontalFactor = Math.max(...mainScaled.map((marker) => marker.horizontalFactor));
      this.reportProgress({ task: "materials", progress: 1, message: "Shared tree and realm materials wired." });

      const mainSpawn = requirePlate(main.spawnPlate, "Main spawn plate");
      const mainExit = requirePlate(main.exitPlate, "Main exit plate");
      const totalProc = mainProc.length + tornProc.length;

      return {
        realms: { MAIN: stripInternalRealm(main), TORN: stripInternalRealm(torn) },
        materials,
        treeSites: ancient.treeSites,
        ancientTreeVisuals: ancient.visuals,
        spawnPosition: mainSpawn.position.add(new Vector3(0, .97, 0)),
        exitPosition: mainExit.position.clone(),
        exitRadius: mainExit.radius,
        // Ancient-tree mesh groups are cached at import time so the existing
        // camera occlusion controller can fade a whole authored tree (body and
        // its crystals) without scene-wide scans during gameplay.
        occlusion: { smallTrees, ancientTrees: ancient.occluders },
        statistics: {
          requiredObjects: [
            ...LEVEL1_REQUIRED_NAMES,
            torn.names.ground,
            torn.names.path,
            ...torn.names.split,
          ],
          tornNamingSchema: torn.names.schema,
          rootScale: LEVEL1_ROOT_SCALE,
          procMarkersFound: totalProc,
          procMarkersReplaced: totalProc,
          mainProcMarkersFound: mainProc.length,
          tornProcMarkersFound: tornProc.length,
          medianMarkerDimensions: mainMedians,
          mainMedianMarkerDimensions: mainMedians,
          tornMedianMarkerDimensions: tornMedians,
          tornToMainMedianHeightRatio: tornMedians.y / mainMedians.y,
          minimumTornTreeHeight: Math.min(...tornProc.map((marker) => marker.height)),
          maximumTornTreeHeight: Math.max(...tornProc.map((marker) => marker.height)),
          minimumTreeHeightFactor,
          maximumTreeHeightFactor,
          minimumTreeHorizontalFactor,
          maximumTreeHorizontalFactor,
          mapDimensions: mainScaleDiagnostics.mapDimensions,
          tornMapDimensions: tornScaleDiagnostics.mapDimensions,
          groundDimensions: mainScaleDiagnostics.mapDimensions,
          overallDimensions: Vector3.Maximize(mainScaleDiagnostics.overallDimensions, tornScaleDiagnostics.overallDimensions),
          pathDimensions: mainScaleDiagnostics.pathDimensions,
          tornPathDimensions: tornScaleDiagnostics.pathDimensions,
          blockerDimensions: mainScaleDiagnostics.blockerDimensions,
          realmPlateCollisionHeight: main.plateColliderHeight,
          ancientTreeSourceHeight: ancient.sourceHeight,
          ancientTreeHeightScale: 1,
          ancientTreeMeshCount: ancient.treeMeshCount,
          ancientCrystalMeshCount: ancient.crystalMeshCount,
          markerAlignment: ancient.alignment,
        },
      };
    } catch (error) {
      this.disposeImportedLayout();
      throw error;
    }
  }

  private async importRealm(realm: RealmName, materials: LevelMaterialManager): Promise<ClassifiedRealm> {
    const assetUrl = realm === "MAIN" ? LEVEL1_MAIN_ASSET_URL : LEVEL1_TORN_ASSET_URL;
    const assetRevision = realm === "MAIN" ? LEVEL1_MAIN_ASSET_REVISION : LEVEL1_TORN_ASSET_REVISION;
    const task: LevelLoadingTask = realm === "MAIN" ? "main-realm" : "torn-realm";
    const result = await ImportMeshAsync(assetUrl, this.scene, {
      onProgress: (event) => {
        const totalBytes = event.total > 0 ? event.total : undefined;
        this.reportProgress({
          task,
          message: totalBytes
            ? `Loading ${realm === "MAIN" ? "Main" : "Torn"} Realm...`
            : `Loading ${realm === "MAIN" ? "Main" : "Torn"} Realm (waiting for byte total)...`,
          progress: totalBytes ? Math.min(.985, event.loaded / totalBytes) : undefined,
          pending: !totalBytes,
          loadedBytes: event.loaded,
          totalBytes,
        });
      },
    });
    const root = new TransformNode(`${realm.toLowerCase()}-realm`, this.scene);
    root.metadata = {
      level: "level1",
      assetRevision,
      assetUrl,
      realm,
      importedLayoutRoot: true,
    };
    this.importedRoots.push(root);
    root.scaling.setAll(LEVEL1_ROOT_SCALE);

    const importedNodes: Node[] = [...result.meshes, ...result.transformNodes];
    for (const node of importedNodes) {
      if (!node.parent) node.parent = root;
    }
    root.computeWorldMatrix(true);
    for (const node of importedNodes) {
      if (node instanceof TransformNode) node.computeWorldMatrix(true);
    }

    const names = detectRealmObjectNames(realm, importedNodes);
    const exactNodes = new Map<string, Node>();
    const requiredNames = [
      names.ground,
      names.path,
      ...names.split,
      ...(names.pit ? [names.pit] : []),
      ...(names.blocker ? [names.blocker] : []),
      ...(names.spawn ? [names.spawn] : []),
      ...(names.exit ? [names.exit] : []),
      ...(names.spawnCollision ? [names.spawnCollision] : []),
      ...(names.exitCollision ? [names.exitCollision] : []),
    ];
    for (const requiredName of requiredNames) {
      exactNodes.set(requiredName, requireUniqueGeometryNode(importedNodes, requiredName, realm));
    }

    const procNodes = importedNodes.filter((candidate) => candidate instanceof AbstractMesh && (
      names.procPrefixes.some((prefix) => candidate.name.startsWith(prefix))
      && candidate.getTotalVertices() > 0
    ));
    if (!procNodes.length) {
      throw new Error(`${realm} Realm import validation failed: no ${names.procPrefixes.join(" or ")} markers were found.`);
    }
    const expectedProc = realm === "MAIN" ? LEVEL1_EXPECTED_PROC_TREE_COUNT : LEVEL1_EXPECTED_TORN_TREE_COUNT;
    if (procNodes.length !== expectedProc) {
      console.warn(
        `Level 1 ${realm} asset revision ${assetRevision} has ${procNodes.length} authored procedural tree nodes; expected ${expectedProc}. Using the GLB layout as source of truth.`,
      );
    }
    const ancientSources = detectAncientTreeSources(importedNodes, realm);
    const enemySpawnZones = extractEnemySpawnZones(importedNodes, realm);
    console.info(`Level 1 ${realm} GLB loaded`, {
      asset: assetUrl,
      lowPolyAncientTreeBodies: ancientSources.length,
      crystalMeshes: countCrystalMeshesBySource(ancientSources),
      enemySpawnZones: enemySpawnZones.length,
    });
    for (const mesh of result.meshes) if (mesh.material) this.importedSourceMaterials.add(mesh.material);

    const groundNode = requireExact(exactNodes, names.ground);
    const groundMeshes = configureNode(groundNode, materials.get(realm, "ground"), {
      realm,
      movementSurface: "ground" satisfies MovementSurface,
      authoredObject: "ground",
    }, true);
    const pathMeshes = configureNode(requireExact(exactNodes, names.path), materials.get(realm, "path"), {
      realm,
      movementSurface: "path" satisfies MovementSurface,
      authoredObject: "path",
    }, true);
    const pitMeshes = names.pit
      ? configureNode(requireExact(exactNodes, names.pit), materials.get(realm, "pit"), {
        realm,
        movementSurface: "pit" satisfies MovementSurface,
        authoredObject: "pit",
      }, true)
      : [];
    const blockerMeshes = names.blocker
      ? configureNode(requireExact(exactNodes, names.blocker), null, { realm, authoredObject: "forestBlocker" })
      : [];
    for (const mesh of blockerMeshes) {
      mesh.material = null;
      mesh.visibility = 0;
      mesh.isVisible = true;
      mesh.isPickable = false;
      mesh.checkCollisions = true;
    }
    const blockerFootprints = blockerMeshes.length
      ? [createCachedPlanarFootprint(blockerMeshes, `${realm} forest blocker`)]
      : [];

    const visualPlateNodes = names.split.map((name) => requireExact(exactNodes, name));
    const collisionNodes = importedNodes.filter((candidate): candidate is AbstractMesh => candidate instanceof AbstractMesh
      && candidate.name.startsWith(names.plateCollisionPrefix)
      && candidate.getTotalVertices() > 0);
    if (collisionNodes.length !== visualPlateNodes.length) {
      throw new Error(
        `${realm} Realm import validation failed: expected ${visualPlateNodes.length} realm-plate collision meshes, found ${collisionNodes.length}.`,
      );
    }
    const unmatchedColliders = new Set(collisionNodes);
    const plateCollisionMeshes: AbstractMesh[] = [];
    const splitPlates = visualPlateNodes.map((plateNode) => {
      const name = plateNode.name;
      configureNode(plateNode, materials.get(realm, "splitPlate"), {
        realm,
        authoredObject: "realmPlate",
        plateName: name,
      });
      const visualPlacement = extractPlatePlacement(plateNode, name, .68);
      const collider = nearestCollider(visualPlacement.position, unmatchedColliders);
      unmatchedColliders.delete(collider);
      collider.material = null;
      collider.metadata = {
        ...(collider.metadata ?? {}),
        realm,
        movementSurface: "plate" satisfies MovementSurface,
        authoredObject: "realmPlateCollision",
        plateName: name,
      };
      collider.visibility = 0;
      collider.isVisible = true;
      collider.isPickable = true;
      collider.checkCollisions = true;
      plateCollisionMeshes.push(collider);
      const collisionPlacement = extractPlatePlacement(collider, name, .68);
      return {
        ...visualPlacement,
        position: collisionPlacement.position,
        collisionHeight: collisionPlacement.size.y,
      };
    });

    const spawnPlate = names.spawn && names.spawnCollision
      ? configureInteractionPlate(
        exactNodes,
        names.spawn,
        names.spawnCollision,
        materials.get(realm, "spawnPlate"),
        realm,
        "spawnPlate",
        .38,
      )
      : null;
    const exitPlate = names.exit && names.exitCollision
      ? configureInteractionPlate(
        exactNodes,
        names.exit,
        names.exitCollision,
        materials.get(realm, "exitPlate"),
        realm,
        "exitPlate",
        .38,
      )
      : null;
    if (spawnPlate) plateCollisionMeshes.push(...spawnPlate.collisionMeshes);
    if (exitPlate) plateCollisionMeshes.push(...exitPlate.collisionMeshes);
    const groundBounds = hierarchyBounds(groundNode);

    return {
      root,
      result,
      exactNodes,
      names,
      procNodes,
      ancientSources,
      groundMeshes,
      pathMeshes,
      pitMeshes,
      blockerMeshes,
      blockerFootprints,
      plateCollisionMeshes,
      enemySpawnZones,
      splitPlates,
      spawnPlate: spawnPlate?.placement ?? null,
      exitPlate: exitPlate?.placement ?? null,
      groundBounds,
      // The Spawn/Exit helpers are tall collision volumes, so their full
      // bounding-box height is not a player step height. Their top faces are
      // checked against their authored visuals in configureInteractionPlate;
      // PlayerController then enforces the actual surface-to-surface step.
      plateColliderHeight: median(splitPlates.map((plate) => plate.collisionHeight)),
    };
  }

  private validateScale(realm: ClassifiedRealm) {
    const groundBounds = realm.groundBounds;
    const mapDimensions = groundBounds.max.subtract(groundBounds.min);
    const overallBounds = hierarchyBounds(realm.root);
    const overallDimensions = overallBounds.max.subtract(overallBounds.min);
    const pathBounds = hierarchyBounds(requireExact(realm.exactNodes, realm.names.path));
    const pathDimensions = pathBounds.max.subtract(pathBounds.min);
    const blockerDimensions = realm.names.blocker
      ? hierarchyBounds(requireExact(realm.exactNodes, realm.names.blocker)).max
        .subtract(hierarchyBounds(requireExact(realm.exactNodes, realm.names.blocker)).min)
      : Vector3.Zero();
    const plate = realm.splitPlates[0].size;
    const scaleIsPlausible =
      mapDimensions.x >= 120 && mapDimensions.x <= 320
      && mapDimensions.z >= 180 && mapDimensions.z <= 380
      && Math.max(plate.x, plate.z) >= 4 && Math.max(plate.x, plate.z) <= 12;
    if (!scaleIsPlausible) {
      throw new Error(
        `Level 1 scale validation failed at root scale ${LEVEL1_ROOT_SCALE}: ground ${formatVector(mapDimensions)}, Split Plate ${formatVector(plate)}.`,
      );
    }
    if (realm.plateColliderHeight > PLAYER_MAX_STEP_HEIGHT) {
      throw new Error(
        `Level 1 ${realm.names.schema} collision height ${realm.plateColliderHeight.toFixed(3)} exceeds player step limit ${PLAYER_MAX_STEP_HEIGHT.toFixed(3)}.`,
      );
    }
    return { mapDimensions, overallDimensions, pathDimensions, blockerDimensions };
  }

  private prepareAncientTrees(main: ClassifiedRealm, torn: ClassifiedRealm, materials: LevelMaterialManager) {
    const mainById = new Map(main.ancientSources.map((source) => [source.sourceId, source]));
    const tornById = new Map(torn.ancientSources.map((source) => [source.sourceId, source]));
    const sourceIds = [...mainById.keys()].sort((left, right) => left - right);
    if (sourceIds.length !== 5 || tornById.size !== 5 || sourceIds.some((id) => !tornById.has(id))) {
      throw new Error(
        `Level 1 import validation failed: expected five matching authored Ancient Tree bodies, found Main ${mainById.size} / Torn ${tornById.size}.`,
      );
    }

    const visuals = new Map<string, AncientTreeVisual>();
    const occluders: AncientTreeOccluder[] = [];
    const treeSites: TreeSite[] = [];
    const alignment: MarkerAlignmentDiagnostic[] = [];
    let sourceHeight = 0;
    let treeMeshCount = 0;
    let crystalMeshCount = 0;
    for (const [index, sourceId] of sourceIds.entries()) {
      const treeName = `Tree ${index + 1}`;
      const mainTree = this.prepareAncientTreeSource("MAIN", main.root, mainById.get(sourceId)!, treeName);
      const tornTree = this.prepareAncientTreeSource("TORN", torn.root, tornById.get(sourceId)!, treeName);
      const mainCrystalCount = countCrystalMeshes(mainTree.crystalMeshes);
      const tornCrystalCount = countCrystalMeshes(tornTree.crystalMeshes);
      if (mainCrystalCount !== 5 || tornCrystalCount !== 5) {
        console.warn(
          `Ancient Tree ${sourceId.toString().padStart(3, "0")} has ${mainCrystalCount}/${tornCrystalCount} crystals (Main/Torn); continuing with detected source meshes.`,
        );
      }
      const positionalDifference = Vector3.Distance(mainTree.basePosition, tornTree.basePosition);
      if (positionalDifference > .01) {
        throw new Error(
          `Level 1 locked Ancient Tree ${sourceId.toString().padStart(3, "0")} alignment failed (difference ${positionalDifference.toFixed(6)}).`,
        );
      }
      materials.registerAncientTree(treeName, [...mainTree.treeMeshes, ...tornTree.treeMeshes]);
      treeSites.push(mainTree.site);
      visuals.set(treeName, {
        id: treeName,
        sourceId,
        treeMeshes: { MAIN: mainTree.treeMeshes, TORN: tornTree.treeMeshes },
        crystalMeshes: { MAIN: mainTree.crystalMeshes, TORN: tornTree.crystalMeshes },
      });
      for (const prepared of [mainTree, tornTree]) {
        const id = `${prepared.realm}:ancient-tree:${treeName}`;
        for (const mesh of prepared.treeMeshes) {
          mesh.metadata = {
            ...(mesh.metadata ?? {}),
            cameraOccluder: true,
            occlusionKind: "ancient-tree",
            occlusionId: id,
          };
        }
        // Crystals must stay fully visible while their Ancient Tree fades so
        // scan targets and puzzle feedback never disappear behind the camera.
        for (const mesh of [...prepared.crystalMeshes.values()].flat()) {
          mesh.metadata = {
            ...(mesh.metadata ?? {}),
            cameraOccluder: false,
            occlusionKind: "ancient-tree",
            occlusionId: id,
          };
        }
        occluders.push({ id, realm: prepared.realm, meshes: prepared.treeMeshes });
      }
      alignment.push({
        name: `Anceint_Tree_${sourceId.toString().padStart(3, "0")}`,
        mainPosition: mainTree.basePosition.clone(),
        tornPosition: tornTree.basePosition.clone(),
        positionalDifference,
      });
      sourceHeight = Math.max(sourceHeight, mainTree.sourceHeight, tornTree.sourceHeight);
      treeMeshCount += mainTree.treeMeshes.length + tornTree.treeMeshes.length;
      crystalMeshCount += mainCrystalCount + tornCrystalCount;
    }

    for (let index = 0; index < main.splitPlates.length; index += 1) {
      const mainPlate = main.splitPlates[index];
      const tornPlate = torn.splitPlates[index];
      const positionalDifference = Vector3.Distance(mainPlate.position, tornPlate.position);
      if (positionalDifference > .01) {
        throw new Error(`Level 1 locked realm-plate alignment failed for plate ${index + 1} (difference ${positionalDifference.toFixed(6)}).`);
      }
      alignment.push({
        name: mainPlate.name,
        mainPosition: mainPlate.position.clone(),
        tornPosition: tornPlate.position.clone(),
        positionalDifference,
      });
    }
    console.info("Low-poly Ancient Trees registered", {
      mainRealmTrees: mainById.size,
      tornRealmTrees: tornById.size,
      crystalsPerGameplayTree: 5,
      obsoleteHighPolyTreeReferencesRemoved: 0,
    });
    return { treeSites, visuals, occluders, alignment, sourceHeight, treeMeshCount, crystalMeshCount };
  }

  private prepareAncientTreeSource(
    realm: RealmName,
    root: TransformNode,
    source: AncientTreeSource,
    treeName: string,
  ): PreparedAncientTree {
    const sourceBounds = hierarchyBounds(source.body);
    const basePosition = new Vector3(
      (sourceBounds.min.x + sourceBounds.max.x) / 2,
      sourceBounds.min.y,
      (sourceBounds.min.z + sourceBounds.max.z) / 2,
    );
    const pivot = new TransformNode(`${realm.toLowerCase()}-${treeName.replace(/\s+/g, "-")}-authored-tree`, this.scene);
    pivot.parent = root;
    pivot.position.copyFrom(basePosition);
    source.body.setParent(pivot, true);
    for (const meshes of source.crystals.values()) {
      for (const mesh of meshes) mesh.setParent(pivot, true);
    }
    pivot.scaling.y = 1;
    pivot.computeWorldMatrix(true);

    const bodyBounds = hierarchyBounds(source.body);
    const dimensions = bodyBounds.max.subtract(bodyBounds.min);
    source.body.metadata = {
      ...(source.body.metadata ?? {}),
      realm,
      treeName,
      authoredObject: "ancientTree",
    };
    // The authored body is both the movement collider and the pickable camera
    // occluder. Crystals stay collision-free and fade with the same tree group.
    source.body.isPickable = true;
    source.body.checkCollisions = true;
    source.body.refreshBoundingInfo(false, false);
    source.body.computeWorldMatrix(true);
    for (const meshes of source.crystals.values()) {
      for (const mesh of meshes) {
        mesh.metadata = {
          ...(mesh.metadata ?? {}),
          realm,
          treeName,
          authoredObject: "ancientTreeCrystal",
        };
        mesh.checkCollisions = false;
        mesh.refreshBoundingInfo(false, false);
        mesh.computeWorldMatrix(true);
      }
    }
    const scaledBase = new Vector3(basePosition.x, basePosition.y, basePosition.z);
    return {
      realm,
      treeMeshes: [source.body],
      crystalMeshes: source.crystals,
      sourceHeight: sourceBounds.max.y - sourceBounds.min.y,
      basePosition: scaledBase,
      site: {
        name: treeName,
        region: `Authored Ancient Tree ${source.sourceId.toString().padStart(3, "0")}`,
        x: scaledBase.x,
        y: scaledBase.y,
        z: scaledBase.z,
        yaw: treeYaw(source.body),
        trunkHeight: dimensions.y,
        trunkWidth: Math.max(1.15, Math.min(dimensions.x, dimensions.z) * .24),
        canopyScale: [dimensions.x / 2, dimensions.y * .24, dimensions.z / 2],
      },
    };
  }

  private createSmallTreeInstances(
    realm: RealmName,
    root: TransformNode,
    markers: ScaledMarker[],
    materials: LevelMaterialManager,
  ): SmallTreeOcclusionBatch {
    if (realm === "TORN") return this.createDeadTreeInstances(root, markers, materials);

    const trunk = MeshBuilder.CreateCylinder(`${realm.toLowerCase()}-small-tree-trunk-source`, {
      height: 4.5,
      diameter: .8,
      tessellation: 7,
    }, this.scene);
    trunk.bakeTransformIntoVertices(Matrix.Translation(0, 2.25, 0));
    trunk.parent = root;
    trunk.material = materials.get(realm, "smallTreeBark");

    const crown = MeshBuilder.CreateSphere(`${realm.toLowerCase()}-small-tree-canopy-source`, {
      diameter: 3.6,
      segments: 6,
    }, this.scene);
    crown.bakeTransformIntoVertices(Matrix.Compose(new Vector3(1, 1.3, 1), Quaternion.Identity(), new Vector3(0, 4.25, 0)));
    crown.parent = root;
    crown.material = materials.get(realm, "smallTreeCanopy");

    const matrixData = new Float32Array(markers.length * 16);
    const colourData = new Float32Array(markers.length * 4);
    markers.forEach((marker, index) => {
      const matrix = Matrix.Compose(
        new Vector3(
          marker.widthFactor,
          marker.heightFactor * (realm === "MAIN" ? MAIN_REALM_SMALL_TREE_HEIGHT_MULTIPLIER : 1),
          marker.depthFactor,
        ),
        Quaternion.RotationAxis(Vector3.Up(), marker.yaw),
        marker.position,
      );
      matrix.copyToArray(matrixData, index * 16);
      colourData.set([1, 1, 1, 1], index * 4);
    });

    for (const mesh of [trunk, crown]) {
      // Camera obstruction uses cached analytic proxies, avoiding expensive
      // triangle-picking across every thin instance. Decorative trees therefore
      // remain entirely outside pointer and gameplay raycasts.
      mesh.isPickable = false;
      mesh.checkCollisions = false;
      mesh.thinInstanceEnablePicking = false;
      mesh.metadata = {
        realm,
        authoredReplacement: "PROC_Tree",
        markerCount: markers.length,
        cameraOccluder: true,
        occlusionKind: "small-tree",
      };
      mesh.thinInstanceSetBuffer("matrix", matrixData, 16, true);
      mesh.thinInstanceSetBuffer(VertexBuffer.ColorKind, colourData, 4, false);
      mesh.thinInstanceRefreshBoundingInfo(true);
    }

    return {
      realm,
      meshes: [trunk, crown],
      colourData,
      markerCount: markers.length,
      proxies: markers.map((marker) => ({
        kind: "leafy",
        position: marker.position.clone(),
        yaw: marker.yaw,
        width: marker.width,
        depth: marker.depth,
        height: marker.height,
        widthFactor: marker.widthFactor,
        depthFactor: marker.depthFactor,
        heightFactor: marker.heightFactor,
      })),
    };
  }

  private createDeadTreeInstances(
    root: TransformNode,
    markers: ScaledMarker[],
    materials: LevelMaterialManager,
  ): SmallTreeOcclusionBatch {
    // Normalised trunk-only derivative: the authored marker width/depth/height
    // scale this reusable skeletal source directly, preserving every marker's
    // bottom centre, rotation, footprint, and deliberately tall silhouette.
    const trunk = MeshBuilder.CreateCylinder("torn-dead-tree-trunk-source", {
      height: 1,
      diameterTop: .075,
      diameterBottom: .14,
      tessellation: 6,
    }, this.scene);
    trunk.bakeTransformIntoVertices(Matrix.Translation(0, .5, 0));

    const branchSpecs = [
      { height: .62, diameter: .055, centre: new Vector3(.18, .7, 0), axis: Vector3.Forward(), angle: -.72 },
      { height: .5, diameter: .05, centre: new Vector3(-.17, .61, .07), axis: Vector3.Forward(), angle: .9 },
      { height: .44, diameter: .045, centre: new Vector3(.03, .78, -.15), axis: Vector3.Right(), angle: -.86 },
    ];
    const branchParts = branchSpecs.map((specification, index) => {
      const branch = MeshBuilder.CreateCylinder(`torn-dead-tree-branch-part-${index}`, {
        height: specification.height,
        diameter: specification.diameter,
        tessellation: 5,
      }, this.scene);
      branch.bakeTransformIntoVertices(Matrix.Compose(
        Vector3.One(),
        Quaternion.RotationAxis(specification.axis, specification.angle),
        specification.centre,
      ));
      return branch;
    });
    const branches = Mesh.MergeMeshes(branchParts, true, true, undefined, false, true);
    if (!branches) throw new Error("Torn Realm dead-tree source creation failed.");
    branches.name = "torn-dead-tree-branches-source";

    for (const mesh of [trunk, branches]) {
      mesh.parent = root;
      mesh.material = materials.get("TORN", "smallTreeBark");
    }

    const matrixData = new Float32Array(markers.length * 16);
    const colourData = new Float32Array(markers.length * 4);
    markers.forEach((marker, index) => {
      Matrix.Compose(
        new Vector3(marker.width, marker.height, marker.depth),
        Quaternion.RotationAxis(Vector3.Up(), marker.yaw),
        marker.position,
      ).copyToArray(matrixData, index * 16);
      colourData.set([1, 1, 1, 1], index * 4);
    });

    for (const mesh of [trunk, branches]) {
      mesh.isPickable = false;
      mesh.checkCollisions = false;
      mesh.thinInstanceEnablePicking = false;
      mesh.metadata = {
        realm: "TORN",
        authoredReplacement: "PROC_TornTree",
        markerCount: markers.length,
        cameraOccluder: true,
        occlusionKind: "small-tree",
        deadTree: true,
      };
      mesh.thinInstanceSetBuffer("matrix", matrixData, 16, true);
      mesh.thinInstanceSetBuffer(VertexBuffer.ColorKind, colourData, 4, false);
      mesh.thinInstanceRefreshBoundingInfo(true);
    }

    return {
      realm: "TORN",
      meshes: [trunk, branches],
      colourData,
      markerCount: markers.length,
      proxies: markers.map((marker) => ({
        kind: "dead",
        position: marker.position.clone(),
        yaw: marker.yaw,
        width: marker.width,
        depth: marker.depth,
        height: marker.height,
        widthFactor: marker.widthFactor,
        depthFactor: marker.depthFactor,
        heightFactor: marker.heightFactor,
      })),
    };
  }

  private disposeImportedLayout() {
    for (const root of this.importedRoots.splice(0)) root.dispose(false, false);
    for (const material of this.importedSourceMaterials) material.dispose(true, true);
    this.importedSourceMaterials.clear();
    this.activeMaterials?.dispose();
    this.activeMaterials = null;
  }
}

function detectRealmObjectNames(realm: RealmName, nodes: Node[]): RealmObjectNames {
  const isMain = realm === "MAIN";
  const platePrefix = isMain ? "MARK_Main_Realm_Plate_" : "MARK_Main_Torn_Realm_Plate_";
  const split = [...new Set(nodes
    .filter((node) => node instanceof AbstractMesh && node.name.startsWith(platePrefix))
    .map((node) => node.name))]
    .sort();
  if (split.length !== 7) {
    throw new Error(`${realm} Realm import validation failed: expected seven authored realm plates with prefix ${platePrefix}, found ${split.length}.`);
  }
  return {
    schema: isMain ? "main-realm-plate" : "torn-realm-plate",
    ground: isMain ? "GEO_Main_Ground" : requireOneObjectName(nodes, ["GEO_Torn_Ground", "GEO_Main_Ground"], "Torn ground"),
    path: isMain ? "NAV_Main_Path" : requireOneObjectName(nodes, ["NAV_Torn_Path", "NAV_Main_Path"], "Torn path"),
    pit: optionalOneObjectName(nodes, isMain ? ["GEO_Main_Pit"] : ["GEO_Torn_Pit", "GEO_Main_Pit"], `${realm} pit`),
    blocker: isMain
      ? requireOneObjectName(nodes, ["COL_Main_ForestBlocker"], "Main forest blocker")
      : optionalOneObjectName(nodes, ["COL_Torn_ForestBlocker", "COL_Main_ForestBlocker"], "Torn forest blocker"),
    split,
    plateCollisionPrefix: isMain ? "COL_Main_Realm_Plate_" : "COL_Main_Torn_Realm_Plate_",
    spawn: isMain ? "MARK_Spawn_Plate" : null,
    exit: isMain ? "MARK_Exit_Plate" : null,
    spawnCollision: isMain ? "COL_Spawn_Plate" : null,
    exitCollision: isMain ? "COL_Exit_Plate" : null,
    procPrefixes: isMain ? ["PROC_Tree_"] : ["PROC_TornTree_"],
  };
}

function requireOneObjectName(nodes: Node[], choices: string[], label: string) {
  const matches = choices.filter((name) => geometryNodesNamed(nodes, name).length === 1);
  if (matches.length !== 1) {
    throw new Error(`Level 1 import validation failed: ${label} expected exactly one of [${choices.join(", ")}], found [${matches.join(", ")}].`);
  }
  return matches[0];
}

function optionalOneObjectName(nodes: Node[], choices: string[], label: string) {
  const matches = choices.filter((name) => geometryNodesNamed(nodes, name).length === 1);
  if (matches.length > 1) {
    throw new Error(`Level 1 import validation failed: ${label} is ambiguous; found [${matches.join(", ")}].`);
  }
  return matches[0] ?? null;
}

function geometryNodesNamed(nodes: Node[], name: string) {
  const direct = nodes.filter((node): node is AbstractMesh => node instanceof AbstractMesh
    && node.name === name
    && node.getTotalVertices() > 0);
  if (direct.length) return direct;
  return nodes.filter((node) => node.name === name && meshesForNode(node).some((mesh) => mesh.getTotalVertices() > 0));
}

function requireUniqueGeometryNode(nodes: Node[], name: string, realm: RealmName) {
  const matches = geometryNodesNamed(nodes, name);
  if (matches.length !== 1) {
    throw new Error(`${realm} Realm import validation failed: expected exactly one geometry node ${name}, found ${matches.length}.`);
  }
  return matches[0];
}

function extractEnemySpawnZones(nodes: Node[], realm: RealmName): EnemySpawnZone[] {
  const zones: EnemySpawnZone[] = [];
  for (const node of nodes) {
    if (!(node instanceof AbstractMesh) || node.getTotalVertices() <= 0) continue;
    const composite = node.name.match(COMPOSITE_ENEMY_ZONE_NAME);
    const simple = composite ? null : node.name.match(SIMPLE_ENEMY_ZONE_NAME);
    if (!composite && !simple) {
      if (TREE_GUARD_ZONE_NAME.test(node.name)) hideHelperGeometry(node, realm, "guardianSpawnZone");
      continue;
    }

    let rangedCount: number;
    let meleeCount: number;
    let zoneIndex: string;
    let exporterSuffix: string | undefined;
    if (composite) {
      rangedCount = Number(composite[1]);
      meleeCount = Number(composite[2]);
      zoneIndex = composite[3];
      exporterSuffix = composite[4];
    } else {
      const groupSize = Number(simple![1]);
      rangedCount = groupSize >= 4 ? groupSize - 3 : 0;
      meleeCount = Math.min(3, groupSize);
      zoneIndex = simple![2] ?? simple![3] ?? "base";
      exporterSuffix = undefined;
    }
    if (rangedCount + meleeCount <= 0) continue;

    const meshes = meshesForNode(node).filter((mesh) => mesh.getTotalVertices() > 0);
    const footprint = createCachedPlanarFootprint(meshes, `${realm} enemy Spawn Zone ${node.name}`);
    const bounds = hierarchyBounds(node);
    const centre = resolveFootprintCentre(footprint, bounds.max.y);
    const baseId = composite
      ? `r${rangedCount}-m${meleeCount}-${zoneIndex}`
      : `simple-r${rangedCount}-m${meleeCount}-${zoneIndex}`;
    const id = exporterSuffix ? `${baseId}-dup${exporterSuffix}` : baseId;
    zones.push({
      id,
      zoneIndex,
      realm,
      sourceName: node.name,
      rangedCount,
      meleeCount,
      centre,
      bounds: { min: bounds.min.clone(), max: bounds.max.clone() },
      worldTransform: node.computeWorldMatrix(true).clone(),
      footprint,
    });
    hideHelperGeometry(node, realm, "enemySpawnZone");
  }

  zones.sort((left, right) => left.id.localeCompare(right.id) || left.sourceName.localeCompare(right.sourceName));
  const duplicateIds = zones.filter((zone, index) => zones.findIndex((candidate) => candidate.id === zone.id) !== index);
  if (duplicateIds.length) {
    throw new Error(`${realm} Realm import validation failed: duplicate authored enemy Spawn Zone IDs [${duplicateIds.map((zone) => zone.id).join(", ")}].`);
  }
  if (!zones.length) {
    throw new Error(
      `${realm} Realm import validation failed: no authored enemy Spawn Zones found. Accepted names: Spawn_<Ranged>_Ranged_<Melee>_Melee_<ZoneIndex> (legacy Meele spelling also accepted), or Spawn 1 through Spawn 5.`,
    );
  }
  return zones;
}

function hideHelperGeometry(node: Node, realm: RealmName, authoredObject: string) {
  for (const mesh of meshesForNode(node)) {
    mesh.metadata = {
      ...(mesh.metadata ?? {}),
      realm,
      authoredObject,
      cameraOccluder: false,
    };
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.visibility = 0;
    mesh.isVisible = false;
    mesh.setEnabled(false);
  }
}

function createCachedPlanarFootprint(meshes: readonly AbstractMesh[], label: string): CachedPlanarFootprint {
  const triangles: PlanarFootprintTriangle[] = [];
  for (const mesh of meshes) {
    const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
    if (!positions?.length) continue;
    const indices = mesh.getIndices() ?? Array.from({ length: positions.length / 3 }, (_, index) => index);
    const world = mesh.computeWorldMatrix(true);
    for (let offset = 0; offset + 2 < indices.length; offset += 3) {
      const a = transformedVertex(positions, Number(indices[offset]), world);
      const b = transformedVertex(positions, Number(indices[offset + 1]), world);
      const c = transformedVertex(positions, Number(indices[offset + 2]), world);
      triangles.push({
        ax: a.x,
        az: a.z,
        bx: b.x,
        bz: b.z,
        cx: c.x,
        cz: c.z,
        minX: Math.min(a.x, b.x, c.x),
        maxX: Math.max(a.x, b.x, c.x),
        minZ: Math.min(a.z, b.z, c.z),
        maxZ: Math.max(a.z, b.z, c.z),
      });
    }
  }
  if (!triangles.length) throw new Error(`Level 1 import validation failed: ${label} has no triangle geometry.`);

  const minX = Math.min(...triangles.map((triangle) => triangle.minX));
  const maxX = Math.max(...triangles.map((triangle) => triangle.maxX));
  const minZ = Math.min(...triangles.map((triangle) => triangle.minZ));
  const maxZ = Math.max(...triangles.map((triangle) => triangle.maxZ));
  const cells = new Map<string, number[]>();
  for (const [index, triangle] of triangles.entries()) {
    const minimumCellX = Math.floor(triangle.minX / FOOTPRINT_GRID_SIZE);
    const maximumCellX = Math.floor(triangle.maxX / FOOTPRINT_GRID_SIZE);
    const minimumCellZ = Math.floor(triangle.minZ / FOOTPRINT_GRID_SIZE);
    const maximumCellZ = Math.floor(triangle.maxZ / FOOTPRINT_GRID_SIZE);
    for (let cellX = minimumCellX; cellX <= maximumCellX; cellX += 1) {
      for (let cellZ = minimumCellZ; cellZ <= maximumCellZ; cellZ += 1) {
        const key = footprintCellKey(cellX, cellZ);
        const bucket = cells.get(key) ?? [];
        bucket.push(index);
        cells.set(key, bucket);
      }
    }
  }
  return { minX, maxX, minZ, maxZ, cellSize: FOOTPRINT_GRID_SIZE, triangles, cells };
}

function transformedVertex(positions: ArrayLike<number>, index: number, world: Matrix) {
  return Vector3.TransformCoordinates(
    new Vector3(positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]),
    world,
  );
}

function resolveFootprintCentre(footprint: CachedPlanarFootprint, y: number) {
  const boundsCentre = new Vector3(
    (footprint.minX + footprint.maxX) / 2,
    y,
    (footprint.minZ + footprint.maxZ) / 2,
  );
  if (footprintContainsPoint(footprint, boundsCentre.x, boundsCentre.z)) return boundsCentre;
  let largest: PlanarFootprintTriangle | null = null;
  let largestArea = 0;
  for (const triangle of footprint.triangles) {
    const area = Math.abs(projectedTriangleArea(triangle));
    if (area > largestArea) {
      largest = triangle;
      largestArea = area;
    }
  }
  if (!largest) throw new Error("Level 1 import validation failed: an authored Spawn Zone has no planar area.");
  return new Vector3(
    (largest.ax + largest.bx + largest.cx) / 3,
    y,
    (largest.az + largest.bz + largest.cz) / 3,
  );
}

export function footprintOverlapsCircle(
  footprint: CachedPlanarFootprint,
  position: Pick<Vector3, "x" | "z">,
  radius: number,
) {
  const safeRadius = Math.max(0, radius);
  if (position.x + safeRadius < footprint.minX || position.x - safeRadius > footprint.maxX
    || position.z + safeRadius < footprint.minZ || position.z - safeRadius > footprint.maxZ) return false;
  const radiusSquared = safeRadius ** 2;
  return visitFootprintTriangles(
    footprint,
    position.x - safeRadius,
    position.x + safeRadius,
    position.z - safeRadius,
    position.z + safeRadius,
    (triangle) => pointInProjectedTriangle(position.x, position.z, triangle)
      || pointSegmentDistanceSquared(position.x, position.z, triangle.ax, triangle.az, triangle.bx, triangle.bz) <= radiusSquared
      || pointSegmentDistanceSquared(position.x, position.z, triangle.bx, triangle.bz, triangle.cx, triangle.cz) <= radiusSquared
      || pointSegmentDistanceSquared(position.x, position.z, triangle.cx, triangle.cz, triangle.ax, triangle.az) <= radiusSquared,
  );
}

export function footprintContainsCircle(
  footprint: CachedPlanarFootprint,
  position: Pick<Vector3, "x" | "z">,
  radius: number,
) {
  const safeRadius = Math.max(0, radius);
  if (!footprintContainsPoint(footprint, position.x, position.z)) return false;
  if (safeRadius <= .000001) return true;
  // Spawn zones are authored as simple helper volumes. Checking a dense ring
  // against the actual projected triangles preserves rotated/irregular shapes
  // while keeping member capsules wholly inside the helper footprint.
  for (let index = 0; index < 24; index += 1) {
    const angle = index / 24 * Math.PI * 2;
    if (!footprintContainsPoint(
      footprint,
      position.x + Math.cos(angle) * safeRadius,
      position.z + Math.sin(angle) * safeRadius,
    )) return false;
  }
  return true;
}

function footprintContainsPoint(footprint: CachedPlanarFootprint, x: number, z: number) {
  if (x < footprint.minX || x > footprint.maxX || z < footprint.minZ || z > footprint.maxZ) return false;
  return visitFootprintTriangles(footprint, x, x, z, z, (triangle) => pointInProjectedTriangle(x, z, triangle));
}

function visitFootprintTriangles(
  footprint: CachedPlanarFootprint,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  predicate: (triangle: PlanarFootprintTriangle) => boolean,
) {
  const minimumCellX = Math.floor(minX / footprint.cellSize);
  const maximumCellX = Math.floor(maxX / footprint.cellSize);
  const minimumCellZ = Math.floor(minZ / footprint.cellSize);
  const maximumCellZ = Math.floor(maxZ / footprint.cellSize);
  const visited = new Set<number>();
  for (let cellX = minimumCellX; cellX <= maximumCellX; cellX += 1) {
    for (let cellZ = minimumCellZ; cellZ <= maximumCellZ; cellZ += 1) {
      const bucket = footprint.cells.get(footprintCellKey(cellX, cellZ));
      if (!bucket) continue;
      for (const index of bucket) {
        if (visited.has(index)) continue;
        visited.add(index);
        const triangle = footprint.triangles[index];
        if (triangle.maxX < minX || triangle.minX > maxX || triangle.maxZ < minZ || triangle.minZ > maxZ) continue;
        if (predicate(triangle)) return true;
      }
    }
  }
  return false;
}

function footprintCellKey(x: number, z: number) {
  return `${x}:${z}`;
}

function projectedTriangleArea(triangle: PlanarFootprintTriangle) {
  return (triangle.bx - triangle.ax) * (triangle.cz - triangle.az)
    - (triangle.bz - triangle.az) * (triangle.cx - triangle.ax);
}

function pointInProjectedTriangle(x: number, z: number, triangle: PlanarFootprintTriangle) {
  if (Math.abs(projectedTriangleArea(triangle)) <= .00000001) return false;
  const first = projectedEdgeSign(x, z, triangle.ax, triangle.az, triangle.bx, triangle.bz);
  const second = projectedEdgeSign(x, z, triangle.bx, triangle.bz, triangle.cx, triangle.cz);
  const third = projectedEdgeSign(x, z, triangle.cx, triangle.cz, triangle.ax, triangle.az);
  const hasNegative = first < -.000001 || second < -.000001 || third < -.000001;
  const hasPositive = first > .000001 || second > .000001 || third > .000001;
  return !(hasNegative && hasPositive);
}

function projectedEdgeSign(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  return (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
}

function pointSegmentDistanceSquared(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
) {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared <= .00000001) return (px - ax) ** 2 + (pz - az) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lengthSquared));
  return (px - (ax + dx * t)) ** 2 + (pz - (az + dz * t)) ** 2;
}

function detectAncientTreeSources(nodes: Node[], realm: RealmName): AncientTreeSource[] {
  const bodies = new Map<number, AbstractMesh>();
  const crystals = new Map<number, Map<number, AbstractMesh[]>>();
  const unnamedBodyCandidates: AbstractMesh[] = [];
  for (const node of nodes) {
    if (!(node instanceof AbstractMesh) || node.getTotalVertices() <= 0) continue;
    const crystalMatch = node.name.match(ANCIENT_CRYSTAL_NAME);
    if (crystalMatch) {
      const treeId = Number(crystalMatch[1]);
      const crystalId = Number(crystalMatch[2]);
      const byIndex = crystals.get(treeId) ?? new Map<number, AbstractMesh[]>();
      const meshes = byIndex.get(crystalId) ?? [];
      meshes.push(node);
      byIndex.set(crystalId, meshes);
      crystals.set(treeId, byIndex);
      continue;
    }
    // The updated GLBs author five duplicate body names (Anceint_Tree_000),
    // while older exports used Mesh1.005. Crystal groups supply the stable
    // gameplay IDs, so match either actual body convention by nearest group.
    if (ANCIENT_TREE_BODY_NAME.test(node.name) || /^Mesh\d+(?:\.\d+)?$/i.test(node.name)) {
      unnamedBodyCandidates.push(node);
    }
  }
  if (crystals.size) {
    if (unnamedBodyCandidates.length !== crystals.size) {
      throw new Error(
        `${realm} Realm low-poly import validation failed: found ${crystals.size} crystal groups but ${unnamedBodyCandidates.length} unnamed tree-body candidates.`,
      );
    }
    const available = new Set(unnamedBodyCandidates);
    for (const [treeId, crystalGroups] of crystals) {
      const crystalCentre = centreOfMeshes([...crystalGroups.values()].flat());
      let nearest: AbstractMesh | null = null;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const candidate of available) {
        const distance = Vector3.DistanceSquared(crystalCentre, centreOfMeshes([candidate]));
        if (distance < nearestDistance) {
          nearest = candidate;
          nearestDistance = distance;
        }
      }
      if (!nearest) throw new Error(`${realm} Realm low-poly import validation failed: missing body for Ancient Tree ${treeId}.`);
      bodies.set(treeId, nearest);
      available.delete(nearest);
    }
    console.info(`${realm} low-poly Ancient Tree bodies matched ${bodies.size} shared-name meshes by crystal hierarchy.`);
  }
  if (!bodies.size) throw new Error(`${realm} Realm import validation failed: no Ancient Tree body meshes were found.`);
  return [...bodies.entries()]
    .sort(([left], [right]) => left - right)
    .map(([sourceId, body]) => ({
      sourceId,
      body: ensureIndependentAncientTreeMaterialSlot(body, realm, sourceId),
      crystals: crystals.get(sourceId) ?? new Map(),
    }));
}

function ensureIndependentAncientTreeMaterialSlot(body: AbstractMesh, realm: RealmName, sourceId: number) {
  if (!(body instanceof InstancedMesh)) return body;
  const clone = body.sourceMesh.clone(
    `${body.name}-${realm.toLowerCase()}-${sourceId.toString().padStart(3, "0")}-material-mesh`,
    body.parent,
    true,
  );
  if (!clone) {
    throw new Error(`${realm} Realm import validation failed: could not create an independent material mesh for Ancient Tree ${sourceId}.`);
  }
  clone.position.copyFrom(body.position);
  clone.rotation.copyFrom(body.rotation);
  clone.rotationQuaternion = body.rotationQuaternion?.clone() ?? null;
  clone.scaling.copyFrom(body.scaling);
  clone.visibility = body.visibility;
  clone.isVisible = body.isVisible;
  clone.setEnabled(body.isEnabled());
  clone.metadata = body.metadata ? { ...body.metadata } : null;
  body.dispose(false, false);
  return clone;
}

function centreOfMeshes(meshes: AbstractMesh[]) {
  if (!meshes.length) return Vector3.Zero();
  let total = Vector3.Zero();
  for (const mesh of meshes) {
    const bounds = hierarchyBounds(mesh);
    total = total.add(bounds.min.add(bounds.max).scale(.5));
  }
  return total.scale(1 / meshes.length);
}

function countCrystalMeshesBySource(sources: AncientTreeSource[]) {
  return sources.reduce((total, source) => total + countCrystalMeshes(source.crystals), 0);
}

function nearestCollider(position: Vector3, candidates: Set<AbstractMesh>) {
  let nearest: AbstractMesh | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const bounds = hierarchyBounds(candidate);
    const centre = new Vector3(
      (bounds.min.x + bounds.max.x) / 2,
      (bounds.min.y + bounds.max.y) / 2,
      (bounds.min.z + bounds.max.z) / 2,
    );
    const current = Vector3.DistanceSquared(position, centre);
    if (current < distance) {
      nearest = candidate;
      distance = current;
    }
  }
  if (!nearest) throw new Error("Level 1 import validation failed: a realm plate has no collision helper.");
  return nearest;
}

function countCrystalMeshes(crystals: Map<number, AbstractMesh[]>) {
  let count = 0;
  for (const meshes of crystals.values()) count += meshes.length;
  return count;
}

function treeYaw(mesh: AbstractMesh) {
  const forward = Vector3.TransformNormal(Vector3.Forward(), mesh.computeWorldMatrix(true));
  forward.y = 0;
  return forward.lengthSquared() > .000001 ? Math.atan2(forward.x, forward.z) : 0;
}

function configureInteractionPlate(
  exactNodes: Map<string, Node>,
  visualName: string,
  collisionName: string,
  material: Material,
  realm: RealmName,
  authoredObject: "spawnPlate" | "exitPlate",
  radiusFactor: number,
) {
  const visualNode = requireExact(exactNodes, visualName);
  configureNode(visualNode, material, { realm, authoredObject });
  const visual = extractPlatePlacement(visualNode, visualName, radiusFactor);

  const collisionNode = requireExact(exactNodes, collisionName);
  const collisionMeshes = configureNode(collisionNode, null, {
    realm,
    movementSurface: "plate" satisfies MovementSurface,
    authoredObject: `${authoredObject}Collision`,
    plateName: visualName,
  }, true);
  for (const mesh of collisionMeshes) {
    mesh.visibility = 0;
    mesh.isVisible = true;
    mesh.isPickable = true;
    // The spawn helper remains queryable as the authored supporting surface,
    // but its closed side wall must not become a physical rim around the player.
    mesh.checkCollisions = authoredObject !== "spawnPlate";
  }
  const collision = extractPlatePlacement(collisionNode, visualName, radiusFactor);
  const planarOffset = Vector3.DistanceSquared(
    new Vector3(visual.position.x, 0, visual.position.z),
    new Vector3(collision.position.x, 0, collision.position.z),
  );
  if (planarOffset > .0025) {
    throw new Error(`${realm} Realm ${authoredObject} collision helper is not aligned with its visual mesh.`);
  }
  // The visual asset includes raised decorative geometry, so its bounding-box
  // top is not the walkable height. The authored collision helper's top face
  // is the canonical surface used for spawn, exit detection, and step checks.
  return {
    placement: {
      ...visual,
      position: collision.position,
      collisionHeight: collision.size.y,
    },
    collisionMeshes,
  };
}

function configureNode(
  node: Node,
  material: Material | null,
  metadata: Record<string, unknown>,
  pickable = false,
) {
  const meshes = meshesForNode(node);
  for (const mesh of meshes) {
    mesh.material = material;
    mesh.metadata = { ...(mesh.metadata ?? {}), ...metadata };
    mesh.isPickable = pickable;
    mesh.checkCollisions = false;
  }
  return meshes;
}

function meshesForNode(node: Node) {
  return [node, ...node.getDescendants(false)].filter((candidate): candidate is AbstractMesh => candidate instanceof AbstractMesh);
}

function hierarchyBounds(node: Node) {
  const meshes = meshesForNode(node);
  if (!meshes.length) throw new Error(`Level 1 import validation failed: ${node.name} has no mesh geometry.`);
  let minimum = new Vector3(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
  let maximum = new Vector3(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
  for (const mesh of meshes) {
    mesh.computeWorldMatrix(true);
    const box = mesh.getBoundingInfo().boundingBox;
    minimum = Vector3.Minimize(minimum, box.minimumWorld);
    maximum = Vector3.Maximize(maximum, box.maximumWorld);
  }
  return { min: minimum, max: maximum };
}

function extractPlatePlacement(node: Node, name: string, radiusFactor: number): PlatePlacement {
  const bounds = hierarchyBounds(node);
  const size = bounds.max.subtract(bounds.min);
  const position = new Vector3(
    (bounds.min.x + bounds.max.x) / 2,
    bounds.max.y,
    (bounds.min.z + bounds.max.z) / 2,
  );
  return {
    name,
    position,
    radius: Math.max(2.2, Math.min(size.x, size.z) * radiusFactor),
    size,
    collisionHeight: size.y,
  };
}

function extractMarkerPlacement(node: Node): MarkerPlacement {
  const mesh = meshesForNode(node).find((candidate) => candidate.getTotalVertices() > 0);
  if (!mesh) throw new Error(`Level 1 import validation failed: ${node.name} has no marker geometry.`);
  const world = mesh.computeWorldMatrix(true).clone();
  const box = mesh.getBoundingInfo().boundingBox;
  const localMinimum = box.minimum;
  const localMaximum = box.maximum;
  const localDimensions = localMaximum.subtract(localMinimum);
  const worldScale = Vector3.One();
  world.decompose(worldScale, undefined, undefined);

  // The Max marker geometry remains in source X/Y/Z convention (Z-up), while
  // the unnamed wrapper carries the exported axis conversion into Babylon Y-up.
  const width = Math.abs(localDimensions.x * worldScale.x);
  const depth = Math.abs(localDimensions.y * worldScale.y);
  const height = Math.abs(localDimensions.z * worldScale.z);
  const bottomLocal = new Vector3(
    (localMinimum.x + localMaximum.x) / 2,
    (localMinimum.y + localMaximum.y) / 2,
    localMinimum.z,
  );
  const position = Vector3.TransformCoordinates(bottomLocal, world);
  const forward = Vector3.TransformNormal(Vector3.Up(), world);
  forward.y = 0;
  const yaw = forward.lengthSquared() > .000001 ? Math.atan2(forward.x, forward.z) : 0;

  return { name: node.name, position, yaw, width, depth, height };
}

function scaleMarkers(markers: MarkerPlacement[], medians: Vector3): ScaledMarker[] {
  return markers.map((marker) => {
    const widthFactor = marker.width / medians.x;
    const depthFactor = marker.depth / medians.z;
    return {
      ...marker,
      widthFactor,
      depthFactor,
      horizontalFactor: Math.sqrt(widthFactor * depthFactor),
      heightFactor: marker.height / medians.y,
    };
  });
}

function disposeNodes(nodes: Node[]) {
  for (const node of nodes) node.dispose(false, false);
}

function pruneEmptyImportedTransforms(result: ISceneLoaderAsyncResult, realmRoot: TransformNode) {
  let removed = true;
  while (removed) {
    removed = false;
    for (const node of [...result.transformNodes].reverse()) {
      if (node === realmRoot || node.isDisposed() || node.getChildren().length) continue;
      node.dispose(false, false);
      removed = true;
    }
  }
}

function stripInternalRealm(realm: ClassifiedRealm): ImportedRealm {
  return {
    root: realm.root,
    groundMeshes: realm.groundMeshes,
    pathMeshes: realm.pathMeshes,
    pitMeshes: realm.pitMeshes,
    blockerMeshes: realm.blockerMeshes,
    blockerFootprints: realm.blockerFootprints,
    plateCollisionMeshes: realm.plateCollisionMeshes,
    enemySpawnZones: realm.enemySpawnZones,
    splitPlates: realm.splitPlates,
    spawnPlate: realm.spawnPlate,
    exitPlate: realm.exitPlate,
    groundBounds: {
      min: realm.groundBounds.min.clone(),
      max: realm.groundBounds.max.clone(),
    },
  };
}

function requireExact(nodes: Map<string, Node>, name: string) {
  const node = nodes.get(name);
  if (!node) throw new Error(`Level 1 import validation failed: missing ${name}.`);
  return node;
}

function median(values: number[]) {
  if (!values.length) throw new Error("Cannot calculate a marker median from an empty set.");
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function formatVector(value: Vector3) {
  return `${value.x.toFixed(3)} x ${value.y.toFixed(3)} x ${value.z.toFixed(3)}`;
}

function compareMarkerSpatially(left: MarkerPlacement, right: MarkerPlacement) {
  return left.position.x - right.position.x
    || left.position.z - right.position.z
    || left.position.y - right.position.y
    || left.yaw - right.yaw
    || left.width - right.width
    || left.depth - right.depth
    || left.height - right.height;
}

function requirePlate(plate: PlatePlacement | null, label: string) {
  if (!plate) throw new Error(`Level 1 import validation failed: ${label} is missing.`);
  return plate;
}

function pad(index: number) { return index.toString().padStart(3, "0"); }
function pad4(index: number) { return index.toString().padStart(4, "0"); }
function slug(value: string) { return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""); }
