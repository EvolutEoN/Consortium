import { Engine, Scene, UniversalCamera, Vector3 } from "@babylonjs/core";
import { AbilityController } from "./AbilityController";
import { ChainExecutionController } from "./ChainExecutionController";
import { CameraOcclusionController } from "./CameraOcclusionController";
import { PLAYER_DEATH_RESPAWN_MS, PLAYER_PIT_RESPAWN_MS } from "./CombatConfig";
import {
  DIFFICULTY_SETTINGS,
  retainHardDifficultyForRestart,
  takeRestartDifficulty,
} from "./DifficultyConfig";
import type { DifficultyId, DifficultySettings } from "./DifficultyConfig";
import { EnemyEncounterManager } from "./EnemyEncounterManager";
import { FogOfWarController } from "./FogOfWarController";
import { GroundSlamController } from "./GroundSlamController";
import type { RealmName } from "./ForestMap";
import { InputManager } from "./InputManager";
import { IsometricCameraController } from "./IsometricCameraController";
import { KillStreakController } from "./KillStreakController";
import { LEVEL_NORTH_VECTOR } from "./Level1Config";
import { LEVEL1_ASSET_REVISION, LEVEL1_ASSET_URL, Level1Loader } from "./Level1Loader";
import { MinimapController } from "./MinimapController";
import { PlayerController } from "./PlayerController";
import { PlayerCombatController } from "./PlayerCombatController";
import type { PlayerDeathEvent } from "./PlayerCombatController";
import { RealmManager } from "./RealmManager";
import {
  REALM_COLLAPSE_EFFECT_MS,
  TORN_REALM_CRITICAL_MS,
  TORN_REALM_URGENT_MS,
} from "./RealmTimingConfig";
import { StartupLoadingProgress } from "./StartupLoadingProgress";
import { TreeAbilityController } from "./TreeAbilityController";
import { TreeCrystalPuzzle } from "./TreeCrystalPuzzle";
import { TutorialController } from "./TutorialController";
import { UIManager } from "./UIManager";

const HARD_RELOAD_DELAY_MS = 2_000;

export class Game {
  private readonly engine: Engine;
  private readonly scene: Scene;
  private readonly camera: UniversalCamera;
  private readonly ui: UIManager;
  private player!: PlayerController;
  private realms!: RealmManager;
  private treePuzzle!: TreeCrystalPuzzle;
  private treeAbilities!: TreeAbilityController;
  private input!: InputManager;
  private cameraController!: IsometricCameraController;
  private cameraOcclusion!: CameraOcclusionController;
  private abilities!: AbilityController;
  private chainExecution!: ChainExecutionController;
  private groundSlam!: GroundSlamController;
  private combat!: PlayerCombatController;
  private killStreak!: KillStreakController;
  private enemies!: EnemyEncounterManager;
  private fogOfWar!: FogOfWarController;
  private minimap!: MinimapController;
  private tutorial!: TutorialController;
  private loadingProgress: StartupLoadingProgress | null = null;
  private ready = false;
  private levelComplete = false;
  private difficultyId!: DifficultyId;
  private difficulty!: DifficultySettings;
  private resumedHardReset = false;
  private lastObjectiveCount = -1;
  private collapseCompletesAt = 0;
  private deathCompletesAt = 0;
  private hardReloadTimer = 0;
  private gameplayStartAt = 0;
  private wasInsideExitPlate = false;
  private lastEnemyRealm: RealmName = "MAIN";
  private lastNearbyGuardianTree: string | null = null;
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
      const retainedDifficulty = takeRestartDifficulty();
      this.resumedHardReset = retainedDifficulty === "HARD";
      this.difficultyId = retainedDifficulty ?? await this.ui.chooseDifficulty();
      if (this.disposed) return;
      this.difficulty = DIFFICULTY_SETTINGS[this.difficultyId];
      this.ui.skipDifficultySelection();
      await this.initialize();
      if (this.disposed) return;
      this.ui.hideLoading();
      await this.tutorial.startOpening();
      if (this.disposed) return;
      this.activateGameplay();
    } catch (error) {
      if (this.disposed) return;
      this.loadingProgress?.dispose();
      const message = error instanceof Error ? error.message : String(error);
      console.error("Level 1 initialization stopped:", error);
      this.ui.showLoadError(`LEVEL 1 DEVELOPMENT ERROR\n${message}`);
    }
  }

  private async initialize() {
    const progress = new StartupLoadingProgress((percentage, _message) => {
      if (!this.disposed) this.ui.setLoadingProgress(percentage);
    });
    this.loadingProgress = progress;
    progress.start();
    progress.complete("bootstrap", "Renderer and startup shell ready.");
    const loader = new Level1Loader(this.scene, (update) => {
      progress.updateLevel(update);
    });
    const level = await loader.load();
    if (this.disposed) return;
    this.camera.maxZ = Math.max(
      420,
      Math.hypot(level.statistics.overallDimensions.x, level.statistics.overallDimensions.z) * 1.1 + 76,
    );
    this.realms = new RealmManager(this.scene, level);
    this.player = new PlayerController(this.scene, level.spawnPosition);
    this.killStreak = new KillStreakController(this.player, this.ui);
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
    this.combat = new PlayerCombatController(
      this.scene,
      this.player,
      this.realms,
      this.abilities,
      this.ui,
      this.difficulty,
    );
    progress.beginPending("gameplay", "Placing combat encounters on authored surfaces...", .62);
    this.enemies = new EnemyEncounterManager(
      this.scene,
      this.realms,
      this.difficulty,
      this.combat,
      () => this.player.position,
      this.fogOfWar,
    );
    this.combat.connectEnemyTargets(this.enemies);
    this.abilities.setEnemyBodyBlocker((position, ignoredEnemyId) => this.enemies.isEnemyBodyBlocking(position, ignoredEnemyId));
    this.player.setEnemySoftCollisionResolver((before, proposed) => this.enemies.resolvePlayerSoftBodyBlock(before, proposed));
    this.lastEnemyRealm = this.realms.realm;

    progress.beginPending("scene-ready", "Compiling scene resources...", .68);
    await this.scene.whenReadyAsync();
    if (this.disposed) return;
    progress.complete("scene-ready", "Scene resources ready.");

    // Input-owning controllers are created only after the scene is ready.
    progress.beginPending("gameplay", "Activating player controls and combat abilities...", .72);
    this.cameraController = new IsometricCameraController(this.canvas, this.camera, this.player.position);
    this.treeAbilities = new TreeAbilityController(
      this.canvas,
      this.scene,
      this.player,
      this.realms,
      this.treePuzzle,
      this.enemies,
      this.ui,
    );
    this.groundSlam = new GroundSlamController(
      this.scene,
      this.player,
      this.combat,
      this.realms,
      this.enemies,
      this.ui,
    );
    this.chainExecution = new ChainExecutionController(
      this.canvas,
      this.scene,
      this.player,
      this.combat,
      this.abilities,
      this.realms,
      this.enemies,
      this.ui,
    );
    this.input = new InputManager(
      this.canvas,
      this.scene,
      this.player,
      this.realms,
      this.ui,
      this.treeAbilities,
      this.abilities,
      this.groundSlam,
      this.chainExecution,
      this.combat,
    );
    this.tutorial = new TutorialController(
      this.canvas,
      this.scene,
      this.camera,
      this.ui,
      () => this.player.position.clone(),
      () => this.canOpenContextualTutorial(),
      () => this.pauseForContextualTutorial(),
      (pausedMilliseconds) => this.resumeAfterContextualTutorial(pausedMilliseconds),
    );
    progress.complete("gameplay", "Player controls and combat abilities ready.");
    if ((import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV) this.installValidationShortcuts();
    this.ui.setTreeObjective(0, 5);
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
  }

  private activateGameplay() {
    const now = performance.now();
    this.gameplayStartAt = now;
    this.abilities.setReady(true, now);
    this.combat.setReady(true);
    this.chainExecution.setReady(true, now);
    this.groundSlam.setReady(true, now);
    this.ready = true;
    if (this.resumedHardReset) this.ui.showMessage("HARD MODE — NEW RUN STARTED", 1800, 5);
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
    this.deathCompletesAt = 0;
    window.clearTimeout(this.hardReloadTimer);
    this.hardReloadTimer = 0;
    this.engine.stopRenderLoop(this.renderLoop);
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("keydown", this.onValidationKeyDown);
    this.tutorial?.dispose();
    this.input?.dispose();
    this.groundSlam?.dispose();
    this.chainExecution?.dispose();
    this.enemies?.dispose();
    this.combat?.dispose();
    this.killStreak?.dispose();
    this.abilities?.dispose();
    this.treeAbilities?.dispose();
    this.player?.dispose();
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
      this.chainExecution.onRealmChanged();
      this.ui.showMessage(`DEV VALIDATION — SPLIT PLATE ${index + 1}`, 900);
    } else if (event.key === "F7") {
      const index = this.validationTreeIndex++ % this.realms.treeSites.length;
      this.player.teleportForValidation(this.realms.getValidationTree(index));
      this.abilities.onRelocation();
      this.chainExecution.onRealmChanged();
      this.ui.showMessage(`DEV VALIDATION — TREE ${index + 1}`, 900);
    } else if (event.key === "F8") {
      try {
        this.player.teleportForValidation(this.realms.getValidationPit(), true);
        this.abilities.onRelocation();
        this.chainExecution.onRealmChanged();
        this.ui.showMessage("DEV VALIDATION — AUTHORED PIT", 900);
      } catch (error) {
        console.warn("Authored pit validation is unavailable; exercising the lethal pit pipeline directly.", error);
        this.combat.applyPitDeath();
        this.ui.showMessage("DEV VALIDATION — PIT DEATH PIPELINE (NO AUTHORED PIT SURFACE)", 1_200);
      }
    } else if (event.key === "F9") {
      this.player.teleportForValidation(this.realms.getValidationExit());
      this.abilities.onRelocation();
      this.chainExecution.onRealmChanged();
      this.ui.showMessage("DEV VALIDATION — EXIT", 900);
    } else if (event.key === "F10") {
      this.completeObjectiveForValidation();
    } else if (event.key === "F11") {
      const changed = this.groundSlam.triggerForValidation();
      this.ui.showMessage(changed
        ? "DEV VALIDATION — REPULSOR EMISSION CHANNEL STARTED"
        : "DEV VALIDATION — REPULSOR EMISSION UNAVAILABLE", 900);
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
    this.tutorial?.update();
    if (this.tutorial?.isActive) {
      this.scene.render();
      return;
    }
    if (this.ready && !this.levelComplete) {
      const delta = Math.min(this.engine.getDeltaTime() / 1000, .05);
      const now = performance.now();
      if (!this.combat.isDead) {
        this.realms.update(now);
        if (this.realms.takeTornCollapseEvent()) this.beginTornCollapse(now);
      }
      if (this.collapseCompletesAt > 0 && now >= this.collapseCompletesAt) this.completeTornCollapse();
      this.input.update(now);
      this.groundSlam.update(now);
      this.chainExecution.update(now);
      if (!this.chainExecution.isActive) this.player.update(delta, this.realms);
      if (this.player.takeFallEvent()) this.combat.applyPitDeath(now);
      this.abilities.update(now);
      this.fogOfWar.update(now, this.realms.realm, this.player.position);
      this.combat.update(now);
      if (this.lastEnemyRealm !== this.realms.realm) {
        const enteredRealm = this.realms.realm;
        this.lastEnemyRealm = enteredRealm;
        this.enemies.onRealmChanged();
        this.groundSlam.onRealmChanged(now);
        if (enteredRealm === "TORN") {
          this.enemies.onTornRealmEntered((treeId) => this.treePuzzle.isTreeCleansed(treeId));
          this.tutorial.notifyTornRealmEntered();
        }
      }
      if (!this.realms.isCollapsing && this.collapseCompletesAt <= 0) this.enemies.update(delta, now);
      this.player.updateAbilityVisuals(now);
      this.cameraController.update(delta, this.player.position);
      this.treePuzzle.update(this.realms.realm, this.player.position, this.cameraController.yaw);
      this.minimap.update(now, this.realms.realm, this.player.position, this.player.mesh.rotation.y);
      this.cameraOcclusion.update(delta, this.player.position, this.realms.realm);
      this.treeAbilities.update(now);
      const nearbyTutorialTree = this.treeAbilities.getNearbyTutorialTreePosition();
      if (nearbyTutorialTree) this.tutorial.notifyAncientTreeNearby(nearbyTutorialTree);
      const scannedTutorialTree = this.treeAbilities.takeScanTutorialTreePosition();
      if (scannedTutorialTree) this.tutorial.notifyScanCompleted(scannedTutorialTree);
      if (this.treeAbilities.getNearbyCleanseTutorialTreePosition()) this.tutorial.notifyCleanseOpportunity();
      this.processEnemyEvents(now);
      this.killStreak.update(now);

      if (this.combat.takeDamageTutorialEvent()) this.tutorial.notifyFirstDamage();

      const deathEvent = this.combat.takeDeathEvent();
      if (deathEvent) this.beginPlayerDeath(deathEvent, now);
      if (this.deathCompletesAt > 0 && now >= this.deathCompletesAt) this.completePlayerDeath(now);

      if (this.treePuzzle.takeStabilizedEvent()) {
        this.ui.showForestStabilized();
        this.ui.setExitObjective();
        this.tutorial.notifyExitUnlocked();
        this.tutorial.update();
        if (this.tutorial.isActive) {
          this.updateUi(now);
          this.scene.render();
          return;
        }
      }
      const insideExitPlate = !this.player.isFalling && this.realms.isAtExit(this.player.position);
      if (insideExitPlate && !this.wasInsideExitPlate && !this.realms.isExitActive) {
        this.ui.showInactiveExitNotice();
      }
      this.wasInsideExitPlate = insideExitPlate;
      if (!this.levelComplete
        && !this.combat.isDead
        && this.realms.isExitActive
        && insideExitPlate) {
        const runSummary = {
          difficulty: this.difficultyId,
          elapsedMs: Math.max(0, now - this.gameplayStartAt),
          enemiesDefeated: this.enemies.totalKills,
          treesCleansed: this.treePuzzle.totalCleansed,
          realmShifts: this.realms.totalSuccessfulShifts,
          deaths: this.combat.deathCount,
          damageTaken: this.combat.damageReceived,
          longestKillStreak: this.killStreak.longestStreak,
          finalRealm: this.realms.realm,
        };
        this.levelComplete = true;
        this.input.cancelHeldMovement();
        this.treeAbilities.onLevelComplete();
        this.abilities.onLevelComplete(now);
        this.chainExecution.onLevelComplete(now);
        this.groundSlam.onLevelComplete(now);
        this.combat.onLevelComplete(now);
        this.killStreak.reset();
        this.enemies.onLevelComplete();
        this.realms.stopTimersForLevelComplete();
        this.collapseCompletesAt = 0;
        this.player.lockControls();
        this.ui.showPostDimensionalCombatReport(runSummary, () => {
          if (this.difficultyId === "HARD") retainHardDifficultyForRestart();
          window.location.reload();
        });
      }

      this.updateUi(now);
    }
    this.scene.render();
  }

  private processEnemyEvents(now: number) {
    let message: { text: string; duration: number; priority: number } | null = null;
    for (const event of this.enemies.takeEvents()) {
      if (event.type === "encounter-engaged") {
        this.tutorial.notifyFirstCombat();
      } else if (event.type === "enemy-hit" && !event.hit.killed) {
        if (!message || message.priority < 1) message = { text: "ENEMY HIT", duration: 550, priority: 1 };
      } else if (event.type === "enemy-killed") {
        this.combat.onEnemyKilled(now);
        this.killStreak.onEnemyKilled(event.hit.enemyId, now);
        this.tutorial.notifyKillStreakStarted();
      } else if (event.type === "guardian-progress") {
        if (!message || message.priority <= 3) {
          message = {
            text: `TREE GUARDIANS — ${event.defeated} / ${event.total} DEFEATED`,
            duration: 1_250,
            priority: 3,
          };
        }
      } else if (event.type === "guardian-cleared") {
        this.tornWarningTier = 0;
        message = {
          text: "TREE GUARDIANS DEFEATED — REALM STABILITY RESTORED TO 60 SECONDS",
          duration: 2_200,
          priority: 4,
        };
      }
    }
    if (message) this.ui.showMessage(message.text, message.duration, message.priority);
  }

  private canOpenContextualTutorial() {
    return this.ready
      && !this.levelComplete
      && !this.combat.isDead
      && !this.player.isFalling
      && !this.realms.isTransitioning
      && !this.realms.isCollapsing
      && this.collapseCompletesAt <= 0
      && this.deathCompletesAt <= 0
      && !this.chainExecution.isActive
      && !this.groundSlam.isChanneling;
  }

  private pauseForContextualTutorial() {
    this.input.cancelHeldMovement();
    this.player.stop();
  }

  private resumeAfterContextualTutorial(pausedMilliseconds: number) {
    if (pausedMilliseconds <= 0 || this.disposed) return;
    this.realms.shiftTimeline(pausedMilliseconds);
    this.abilities.shiftTimeline(pausedMilliseconds);
    this.combat.shiftTimeline(pausedMilliseconds);
    this.treeAbilities.shiftTimeline(pausedMilliseconds);
    this.chainExecution.shiftTimeline(pausedMilliseconds);
    this.groundSlam.shiftTimeline(pausedMilliseconds);
    this.enemies.shiftTimeline(pausedMilliseconds);
    this.killStreak.shiftTimeline(pausedMilliseconds);
    if (this.gameplayStartAt > 0) this.gameplayStartAt += pausedMilliseconds;
    if (this.collapseCompletesAt > 0) this.collapseCompletesAt += pausedMilliseconds;
    if (this.deathCompletesAt > 0) this.deathCompletesAt += pausedMilliseconds;
  }

  private beginPlayerDeath(event: PlayerDeathEvent, now: number) {
    if (this.deathCompletesAt > 0) return;
    this.input.cancelHeldMovement();
    this.abilities.onPlayerDeath(now);
    this.chainExecution.onPlayerDeath(now);
    this.groundSlam.onPlayerDeath(now);
    this.treeAbilities.onPlayerDeath(now);
    this.killStreak.reset();
    this.enemies.onPlayerDeath();
    this.deathCompletesAt = this.difficultyId === "HARD"
      ? now
      : now + (event.source === "PIT" ? PLAYER_PIT_RESPAWN_MS : PLAYER_DEATH_RESPAWN_MS);
    this.ui.showDeathState({
      mode: this.difficultyId,
      cause: event.source === "PIT" ? "PIT" : "COMBAT",
    });
  }

  private completePlayerDeath(now: number) {
    if (this.deathCompletesAt <= 0) return;
    this.deathCompletesAt = 0;
    if (this.difficultyId === "HARD") {
      retainHardDifficultyForRestart();
      this.hardReloadTimer = window.setTimeout(() => {
        this.ui.hideDeathState();
        window.location.reload();
      }, HARD_RELOAD_DELAY_MS);
      return;
    }

    const previousRealm = this.realms.realm;
    const spawn = this.realms.returnToMainAfterPlayerDeath();
    this.player.setMovementProfile("MAIN");
    this.player.respawnAfterDeath(spawn);
    this.combat.finishEasyRespawn(now);
    this.enemies.resetAmbientEnemiesAfterEasyDeath();
    if (previousRealm !== "MAIN" || this.lastEnemyRealm !== "MAIN") this.enemies.onRealmChanged();
    this.lastEnemyRealm = "MAIN";
    this.abilities.onRelocation(now);
    this.chainExecution.onRealmChanged(now);
    this.fogOfWar.revealImmediately(now, "MAIN", this.player.position);
    this.tornWarningTier = 0;
    this.ui.hideDeathState();
  }

  private updateUi(now: number) {
    const position = this.player.position;
    const destination = this.player.currentDestination;
    const inAnchor = this.realms.anchorAtPlayer(position);
    const nearbyGuardian = this.enemies.nearbyGuardian(position);
    const guardedTree = nearbyGuardian && !nearbyGuardian.cleared ? nearbyGuardian.treeId : null;
    if (guardedTree !== this.lastNearbyGuardianTree) {
      this.lastNearbyGuardianTree = guardedTree;
      if (nearbyGuardian && !nearbyGuardian.cleared) {
        this.ui.showMessage(`TREE GUARDIANS — ${nearbyGuardian.remaining} / 5 REMAIN`, 1_250, 2);
      }
    }
    this.ui.setRealm(this.realms.realm);
    const shiftCooldownRemaining = this.realms.getShiftCooldownRemainingMs(now);
    const promptVisible = inAnchor
        && this.abilities.canRealmShift
        && !this.realms.isTransitioning
        && !this.realms.isCollapsing
        && this.player.canAcceptInput;
    this.ui.setPrompt(
      promptVisible,
      shiftCooldownRemaining,
    );
    if (promptVisible) this.tutorial.notifySplitPlateVisible();
    const tornRemaining = this.realms.isCollapsing ? null : this.realms.getTornRemainingMs(now);
    this.ui.setTornTimer(tornRemaining);
    this.updateTornWarnings(tornRemaining);

    if (!this.treePuzzle.isComplete && this.lastObjectiveCount !== this.treePuzzle.totalCleansed) {
      this.lastObjectiveCount = this.treePuzzle.totalCleansed;
      this.ui.setTreeObjective(this.lastObjectiveCount, 5);
    }

    const stats = this.realms.statistics;
    const importedRoots = this.scene.transformNodes.filter((node) => node.metadata?.importedLayoutRoot === true);
    const enabledRoots = importedRoots.filter((node) => node.isEnabled());
    this.ui.setDebug([
      "DEBUG (toggle with `)",
      `Difficulty: ${this.difficulty.label.toUpperCase()}`,
      `Realm: ${this.realms.realm}`,
      this.combat.debugLine(now),
      this.killStreak.debugLine(now),
      this.enemies.debugLine(position),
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
      this.treeAbilities.debugLine(),
      this.abilities.debugLine(now),
      this.chainExecution.debugLine(now),
      this.groundSlam.debugLine(now),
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
    this.chainExecution.onPlayerDeath(now);
    this.groundSlam.onRealmCollapse(now);
    this.enemies.onPlayerDeath();
    this.killStreak.reset();
    this.player.beginRealmCollapseDeath();
    this.treeAbilities.onRealmCollapse(now);
    this.ui.playRealmCollapseEffect(REALM_COLLAPSE_EFFECT_MS);
    this.ui.showMessage("TORN REALM COLLAPSED — RETURNING TO MAIN", REALM_COLLAPSE_EFFECT_MS, 5);
    this.collapseCompletesAt = now + REALM_COLLAPSE_EFFECT_MS;
  }

  private completeTornCollapse() {
    const respawn = this.realms.completeTornCollapse();
    this.player.setMovementProfile(this.realms.realm);
    this.player.respawnAfterRealmCollapse(respawn);
    this.abilities.onRelocation();
    this.chainExecution.onRealmChanged();
    this.groundSlam.onRealmChanged();
    this.enemies.onRealmChanged();
    this.lastEnemyRealm = this.realms.realm;
    this.collapseCompletesAt = 0;
    this.tornWarningTier = 0;
  }

  private updateTornWarnings(remaining: number | null) {
    if (remaining === null) {
      this.tornWarningTier = 0;
      return;
    }
    if (remaining > TORN_REALM_URGENT_MS) {
      this.tornWarningTier = 0;
      return;
    }
    if (remaining <= TORN_REALM_CRITICAL_MS && this.tornWarningTier < 2) {
      this.tornWarningTier = 2;
      this.ui.showMessage("REALM COLLAPSE IMMINENT — FIND A SPLIT PLATE", 1800, 3);
    } else if (remaining <= TORN_REALM_URGENT_MS && this.tornWarningTier < 1) {
      this.tornWarningTier = 1;
      this.ui.showMessage("TORN REALM UNSTABLE — 10 SECONDS REMAIN", 1500, 3);
    }
  }
}

function vectorDiagnostics(value: Vector3) {
  return [value.x, value.y, value.z].map((component) => Number(component.toFixed(6)));
}

function formatDiagnosticPosition(value: Vector3) {
  return `[${value.x.toFixed(5)}, ${value.y.toFixed(5)}, ${value.z.toFixed(5)}]`;
}
