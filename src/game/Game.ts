import { Engine, Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import { AbilityController } from "./AbilityController";
import { CameraOcclusionController } from "./CameraOcclusionController";
import { FogOfWarController } from "./FogOfWarController";
import { InputManager } from "./InputManager";
import { IsometricCameraController } from "./IsometricCameraController";
import { LEVEL_NORTH_VECTOR } from "./Level1Config";
import { LEVEL1_ASSET_REVISION, LEVEL1_ASSET_URL, Level1Loader } from "./Level1Loader";
import { MinimapController } from "./MinimapController";
import { PlayerController } from "./PlayerController";
import { RealmManager } from "./RealmManager";
import {
  REALM_COLLAPSE_EFFECT_MS,
  TORN_REALM_CRITICAL_MS,
  TORN_REALM_URGENT_MS,
} from "./RealmTimingConfig";
import { RoyalArtsController } from "./RoyalArtsController";
import { StartupLoadingProgress } from "./StartupLoadingProgress";
import { TreeCrystalPuzzle } from "./TreeCrystalPuzzle";
import { UIManager } from "./UIManager";

export class Game {
  private readonly engine: Engine;
  private readonly scene: Scene;
  private readonly camera: UniversalCamera;
  private readonly ui: UIManager;
  private player!: PlayerController;
  private realms!: RealmManager;
  private treePuzzle!: TreeCrystalPuzzle;
  private royalArts!: RoyalArtsController;
  private input!: InputManager;
  private cameraController!: IsometricCameraController;
  private cameraOcclusion!: CameraOcclusionController;
  private abilities!: AbilityController;
  private fogOfWar!: FogOfWarController;
  private minimap!: MinimapController;
  private loadingProgress: StartupLoadingProgress | null = null;
  private ready = false;
  private levelComplete = false;
  private health = 100;
  private lastHazardTick = 0;
  private lastObjectiveCount = -1;
  private collapseCompletesAt = 0;
  private tornWarningTier = 0;
  private validationAnchorIndex = 0;
  private validationTreeIndex = 0;
  private validationShortcutsInstalled = false;
  private disposed = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.canvas.tabIndex = 0;
    this.engine = new Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
    this.scene = new Scene(this.engine);
    this.scene.fogEnabled = true;
    this.camera = new UniversalCamera("isometric-camera", new Vector3(20, 25, -20), this.scene);
    this.camera.fov = .98;
    this.camera.minZ = .1;
    this.camera.maxZ = 420;
    this.camera.inputs.clear();
    this.camera.setTarget(Vector3.Zero());
    this.scene.activeCamera = this.camera;

    const root = document.querySelector<HTMLElement>("#ui-root");
    if (!root) throw new Error("UI root missing");
    this.ui = new UIManager(root);
    window.addEventListener("resize", this.onResize);
  }

  async start() {
    console.info("Consortium startup", { assetRevision: LEVEL1_ASSET_REVISION });
    this.engine.runRenderLoop(this.renderLoop);
    try {
      await this.initialize();
      if (this.disposed) return;
      this.ready = true;
      this.ui.hideLoading();
    } catch (error) {
      if (this.disposed) return;
      this.loadingProgress?.dispose();
      const message = error instanceof Error ? error.message : String(error);
      console.error("Level 1 initialization stopped:", error);
      this.ui.showLoadError(`LEVEL 1 DEVELOPMENT ERROR\n${message}`);
    }
  }

  private async initialize() {
    const progress = new StartupLoadingProgress((percentage, message) => {
      if (!this.disposed) this.ui.setLoadingProgress(percentage, message);
    });
    this.loadingProgress = progress;
    progress.start();
    progress.complete("bootstrap", "Renderer and startup shell ready.");
    const loader = new Level1Loader(this.scene, (update) => {
      progress.updateLevel(update);
      /* Legacy static callback body intentionally disabled during the
       * progressive-loading migration.
      if (!this.disposed) this.ui.setLoading(`${percentage}% — ${message}`);
      */
    });
    const level = await loader.load();
    if (this.disposed) return;
    this.camera.maxZ = Math.max(
      420,
      Math.hypot(level.statistics.overallDimensions.x, level.statistics.overallDimensions.z) * 1.1 + 76,
    );
    this.realms = new RealmManager(this.scene, level);
    this.player = new PlayerController(this.scene, level.spawnPosition);
    this.fogOfWar = new FogOfWarController(this.scene, level);

    this.treePuzzle = new TreeCrystalPuzzle(this.scene, this.realms, level.treeSites);
    progress.beginPending("minimap", "Building mirrored minimap and fog...", .72);
    this.minimap = new MinimapController(
      this.ui.minimapCanvas,
      level,
      this.fogOfWar,
      this.realms,
      this.treePuzzle,
    );
    progress.complete("minimap", "Minimap and exploration fog ready.");
    this.cameraOcclusion = new CameraOcclusionController(this.scene, this.camera, level.occlusion);
    this.abilities = new AbilityController(this.canvas, this.scene, this.player, this.realms, this.fogOfWar, this.ui);

    progress.beginPending("scene-ready", "Compiling scene resources...", .68);
    await this.scene.whenReadyAsync();
    if (this.disposed) return;
    progress.complete("scene-ready", "Scene resources ready.");

    // Input-owning controllers are created only after the scene is ready.
    progress.beginPending("gameplay", "Activating player controls and Royal Arts...", .72);
    this.cameraController = new IsometricCameraController(this.canvas, this.camera, this.player.position);
    this.royalArts = new RoyalArtsController(
      this.canvas,
      this.scene,
      this.player,
      this.realms,
      this.treePuzzle,
      this.ui,
    );
    this.input = new InputManager(this.canvas, this.scene, this.player, this.realms, this.ui, this.royalArts, this.abilities);
    progress.complete("gameplay", "Player controls and Royal Arts ready.");
    if ((import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV) this.installValidationShortcuts();
    this.ui.setObjective("OBJECTIVE: CLEANSE THE FIVE ANCIENT TREES — 0 / 5");
    console.info("Level 1 authored GLB ready", {
      asset: LEVEL1_ASSET_URL,
      revision: LEVEL1_ASSET_REVISION,
      ...level.statistics,
      splitPlates: level.realms.MAIN.splitPlates.length,
      ancientTrees: level.treeSites.length,
    });
    console.info("Level 1 updated layout diagnostics", JSON.stringify({
      revision: LEVEL1_ASSET_REVISION,
      overall: vectorDiagnostics(level.statistics.overallDimensions),
      ground: vectorDiagnostics(level.statistics.groundDimensions),
      path: vectorDiagnostics(level.statistics.pathDimensions),
      blocker: vectorDiagnostics(level.statistics.blockerDimensions),
      levelNorth: vectorDiagnostics(LEVEL_NORTH_VECTOR),
      procTrees: level.statistics.procMarkersFound,
      realmPlateCollisionHeight: Number(level.statistics.realmPlateCollisionHeight.toFixed(6)),
      playerMaxStepHeight: this.player.maxStepHeight,
      ancientTreeHeightScale: level.statistics.ancientTreeHeightScale,
      ancientTreeSourceHeight: Number(level.statistics.ancientTreeSourceHeight.toFixed(3)),
      ancientTreeMeshes: level.statistics.ancientTreeMeshCount,
      ancientCrystalMeshes: level.statistics.ancientCrystalMeshCount,
      markerAlignment: level.statistics.markerAlignment.map((marker) => ({
        name: marker.name,
        main: vectorDiagnostics(marker.mainPosition),
        torn: vectorDiagnostics(marker.tornPosition),
        difference: Number(marker.positionalDifference.toFixed(6)),
      })),
      horizontalFactor: [level.statistics.minimumTreeHorizontalFactor, level.statistics.maximumTreeHorizontalFactor],
      heightFactor: [level.statistics.minimumTreeHeightFactor, level.statistics.maximumTreeHeightFactor],
    }));
    await progress.settle();
    this.abilities.setReady(true);
  }

  private installValidationShortcuts() {
    if (this.validationShortcutsInstalled) return;
    this.validationShortcutsInstalled = true;
    window.addEventListener("keydown", this.onValidationKeyDown);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    this.collapseCompletesAt = 0;
    this.engine.stopRenderLoop(this.renderLoop);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("keydown", this.onValidationKeyDown);
    this.input?.dispose();
    this.abilities?.dispose();
    this.royalArts?.dispose();
    this.cameraController?.dispose();
    this.cameraOcclusion?.dispose();
    this.minimap?.dispose();
    this.loadingProgress?.dispose();
    this.loadingProgress = null;
    this.fogOfWar?.dispose();
    this.realms?.dispose();
    this.ui.dispose();
    this.scene.dispose();
    this.engine.dispose();
  }

  private readonly renderLoop = () => this.renderFrame();
  private readonly onResize = () => this.engine.resize();
  private readonly onValidationKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || !this.ready || this.levelComplete) return;
    if (event.key === "F4") {
      this.cameraController.orbitForValidation(Math.PI / 2);
      this.ui.showMessage("DEV VALIDATION: CAMERA ORBIT +90 DEG", 900);
    } else if (event.key === "F6") {
      const index = this.validationAnchorIndex++ % this.realms.anchors.length;
      this.player.teleportForValidation(this.realms.getValidationAnchor(index));
      this.abilities.onRelocation();
      this.ui.showMessage(`DEV VALIDATION — SPLIT PLATE ${index + 1}`, 900);
    } else if (event.key === "F7") {
      const index = this.validationTreeIndex++ % this.realms.treeSites.length;
      this.player.teleportForValidation(this.realms.getValidationTree(index));
      this.abilities.onRelocation();
      this.ui.showMessage(`DEV VALIDATION — TREE ${index + 1}`, 900);
    } else if (event.key === "F8") {
      this.player.teleportForValidation(this.realms.getValidationPit(), true);
      this.abilities.onRelocation();
      this.ui.showMessage("DEV VALIDATION — PIT", 900);
    } else if (event.key === "F9") {
      this.player.teleportForValidation(this.realms.getValidationExit());
      this.abilities.onRelocation();
      this.ui.showMessage("DEV VALIDATION — EXIT", 900);
    } else if (event.key === "F10") {
      this.completeObjectiveForValidation();
    } else if (event.key === "F11") {
      const changed = this.abilities.toggleTimeShiftForValidation();
      this.ui.showMessage(changed
        ? "DEV VALIDATION — TIME SHIFT TOGGLED"
        : "DEV VALIDATION — TIME SHIFT UNAVAILABLE", 900);
    }
  };

  private completeObjectiveForValidation() {
    const now = performance.now();
    for (const site of this.realms.treeSites) {
      const tree = this.treePuzzle.getTree(site.name);
      if (!tree || tree.isCleansed) continue;
      if (tree.isResetting) {
        this.ui.showMessage(`DEV VALIDATION — ${tree.id.toUpperCase()} IS RESETTING`, 900);
        return;
      }
      if (!this.treePuzzle.scan(tree.id, now)) {
        console.error(`DEV objective validation could not scan ${tree.id}`);
        return;
      }
      const alreadyBroken = new Set(tree.broken);
      for (const index of tree.pattern) {
        if (alreadyBroken.has(index)) continue;
        const outcome = this.treePuzzle.cleanse(tree.id, index, now);
        if (outcome === "wrong" || outcome === "locked") {
          console.error(`DEV objective validation failed at ${tree.id} core ${index}: ${outcome}`);
          return;
        }
      }
    }
    this.ui.showMessage("DEV VALIDATION — FIVE-TREE OBJECTIVE COMPLETE", 900);
  }

  private renderFrame() {
    if (this.ready && !this.levelComplete) {
      const delta = Math.min(this.engine.getDeltaTime() / 1000, .05);
      const now = performance.now();
      this.realms.update(now);
      if (this.realms.takeTornCollapseEvent()) this.beginTornCollapse(now);
      if (this.collapseCompletesAt > 0 && now >= this.collapseCompletesAt) this.completeTornCollapse();
      this.input.update(now);
      if (!this.abilities.isTimeShifting) this.player.update(delta, this.realms);
      this.abilities.update(now);
      this.player.updateAbilityVisuals(now);
      this.fogOfWar.update(now, this.realms.realm, this.player.position);
      this.cameraController.update(delta, this.player.position);
      this.treePuzzle.update(this.realms.realm, this.player.position, this.cameraController.yaw);
      this.minimap.update(now, this.realms.realm, this.player.position, this.player.mesh.rotation.y);
      this.cameraOcclusion.update(delta, this.player.position, this.realms.realm);
      if (this.player.takeFallEvent()) {
        this.input.cancelHeldMovement();
        this.abilities.onPlayerDeath(now);
        this.royalArts.onPlayerDeath(now);
        this.ui.showMessage("THE PIT CLAIMS YOU — RETURNING TO SAFE GROUND", 1500);
      }
      this.royalArts.update(now);

      if (this.treePuzzle.takeStabilizedEvent()) {
        this.ui.showForestStabilized();
        this.ui.setObjective("OBJECTIVE: REACH THE ACTIVATED EXIT PLATE");
      }
      if (!this.levelComplete
        && !this.abilities.isTimeShifting
        && this.realms.isExitActive
        && !this.player.isFalling
        && this.realms.isAtExit(this.player.position)) {
        this.levelComplete = true;
        this.input.cancelHeldMovement();
        this.royalArts.onLevelComplete();
        this.abilities.onLevelComplete(now);
        this.realms.stopTimersForLevelComplete();
        this.collapseCompletesAt = 0;
        this.player.lockControls();
        this.ui.showLevelComplete();
      }

      this.updateHazard();
      this.updateUi(now);
    }
    this.scene.render();
  }

  private updateHazard() {
    if (this.abilities.isTimeShifting) return;
    const now = performance.now();
    if (this.realms.isInHazard(this.player.position) && now - this.lastHazardTick > 450) {
      this.lastHazardTick = now;
      this.health = Math.max(1, this.health - 4);
      this.ui.setHealth(this.health);
      this.ui.showMessage("Hazard: reality burns");
    }
  }

  private updateUi(now: number) {
    const position = this.player.position;
    const destination = this.player.currentDestination;
    const inAnchor = this.realms.anchorAtPlayer(position);
    this.ui.setRealm(this.realms.realm);
    const shiftCooldownRemaining = this.realms.getShiftCooldownRemainingMs(now);
    this.ui.setPrompt(
      inAnchor
        && this.abilities.canRealmShift
        && !this.realms.isTransitioning
        && !this.realms.isCollapsing
        && this.player.canAcceptInput,
      shiftCooldownRemaining,
    );
    const tornRemaining = this.realms.isCollapsing ? null : this.realms.getTornRemainingMs(now);
    this.ui.setTornTimer(tornRemaining);
    this.updateTornWarnings(tornRemaining);

    if (!this.treePuzzle.isComplete && this.lastObjectiveCount !== this.treePuzzle.totalCleansed) {
      this.lastObjectiveCount = this.treePuzzle.totalCleansed;
      this.ui.setObjective(`OBJECTIVE: CLEANSE THE FIVE ANCIENT TREES — ${this.lastObjectiveCount} / 5`);
    }

    const stats = this.realms.statistics;
    const importedRoots = this.scene.transformNodes.filter((node) => node.metadata?.importedLayoutRoot === true);
    const enabledRoots = importedRoots.filter((node) => node.isEnabled());
    this.ui.setDebug([
      "DEBUG (toggle with `)",
      `Realm: ${this.realms.realm}`,
      `Movement speed: ${this.player.moveSpeed.toFixed(1)}`,
      `Realm plate step: ${stats.realmPlateCollisionHeight.toFixed(3)} / player max ${this.player.maxStepHeight.toFixed(3)}`,
      `Player yaw: ${(this.player.mesh.rotation.y * 180 / Math.PI).toFixed(1)}`,
      `Player: ${position.x.toFixed(2)}, ${position.y.toFixed(2)}, ${position.z.toFixed(2)}`,
      `Surface: ${this.realms.getSurfaceBelow(position)?.kind ?? "none"}`,
      `Nearest region: ${this.realms.getNearestTree(position)}`,
      `Nearest Split Plate: ${this.realms.getNearestPlate(position)}`,
      `Destination: ${destination ? `${destination.x.toFixed(2)}, ${destination.z.toFixed(2)}` : "none"}`,
      `Right movement: held ${this.input.isRightHeld} commands ${this.input.commandCount} held-updates ${this.input.heldCommandCount}`,
      `Inside anchor: ${inAnchor}`,
      `Transition active: ${this.realms.isTransitioning}`,
      `Collapse lock: ${this.player.isRealmCollapseLocked}`,
      `Exit active: ${this.realms.isExitActive}`,
      this.realms.debugLine(now),
      `Camera yaw: ${(this.cameraController.yaw * 180 / Math.PI).toFixed(1)} rotating ${this.cameraController.isRotating} middle drags ${this.cameraController.middleDragCount}`,
      this.cameraOcclusion.debugLine(),
      this.fogOfWar.debugLine(),
      this.minimap.debugLine(),
      this.royalArts.debugLine(),
      this.abilities.debugLine(now),
      `Authored density placements: ${stats.procMarkersReplaced} / ${stats.procMarkersFound}`,
      `Ancient source: ${stats.ancientTreeMeshCount} tree meshes + ${stats.ancientCrystalMeshCount} crystal meshes | authored GLB height × ${stats.ancientTreeHeightScale.toFixed(2)}`,
      `Imported roots: ${importedRoots.length} total / ${enabledRoots.length} enabled (${enabledRoots.map((node) => node.metadata?.realm).join(",") || "none"})`,
      ...stats.markerAlignment.map((marker) =>
        `${marker.name}: MAIN ${formatDiagnosticPosition(marker.mainPosition)} | TORN ${formatDiagnosticPosition(marker.tornPosition)} | diff ${marker.positionalDifference.toFixed(6)}`,
      ),
      `Scene: ${this.scene.meshes.length} meshes / ${this.scene.materials.length} materials / ${this.scene.transformNodes.length} transforms / ${this.engine.getFps().toFixed(0)} FPS`,
      ...this.treePuzzle.debugLines(position),
    ].join("\n"));
  }

  private beginTornCollapse(now: number) {
    this.input.cancelHeldMovement();
    this.abilities.onPlayerDeath(now);
    this.player.beginRealmCollapseDeath();
    this.royalArts.onRealmCollapse(now);
    this.ui.playRealmCollapseEffect(REALM_COLLAPSE_EFFECT_MS);
    this.ui.showMessage("TORN REALM COLLAPSED — RETURNING TO MAIN", REALM_COLLAPSE_EFFECT_MS);
    this.collapseCompletesAt = now + REALM_COLLAPSE_EFFECT_MS;
  }

  private completeTornCollapse() {
    const respawn = this.realms.completeTornCollapse();
    this.player.setMovementProfile(this.realms.realm);
    this.player.respawnAfterRealmCollapse(respawn);
    this.abilities.onRelocation();
    this.collapseCompletesAt = 0;
    this.tornWarningTier = 0;
  }

  private updateTornWarnings(remaining: number | null) {
    if (remaining === null) {
      this.tornWarningTier = 0;
      return;
    }
    if (remaining <= TORN_REALM_CRITICAL_MS && this.tornWarningTier < 2) {
      this.tornWarningTier = 2;
      this.ui.showMessage("REALM COLLAPSE IMMINENT — FIND A SPLIT PLATE", 1800);
    } else if (remaining <= TORN_REALM_URGENT_MS && this.tornWarningTier < 1) {
      this.tornWarningTier = 1;
      this.ui.showMessage("TORN REALM UNSTABLE — 10 SECONDS REMAIN", 1500);
    }
  }
}

function vectorDiagnostics(value: Vector3) {
  return [value.x, value.y, value.z].map((component) => Number(component.toFixed(6)));
}

function formatDiagnosticPosition(value: Vector3) {
  return `[${value.x.toFixed(5)}, ${value.y.toFixed(5)}, ${value.z.toFixed(5)}]`;
}
