import { Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import type { AbilityController } from "./AbilityController";
import type { ChainExecutionController } from "./ChainExecutionController";
import type { GroundSlamController } from "./GroundSlamController";
import type { MovementSurface } from "./Level1Loader";
import type { PlayerController } from "./PlayerController";
import type { PlayerCombatController } from "./PlayerCombatController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";
import type { TreeAbilityController } from "./TreeAbilityController";

const HELD_COMMAND_INTERVAL_MS = 80;
const DESTINATION_EPSILON_SQUARED = .08 ** 2;

export class InputManager {
  private rightHeld = false;
  private rightPointerId: number | null = null;
  private lastCommandAt = Number.NEGATIVE_INFINITY;
  private lastIssuedPoint: Vector3 | null = null;
  private lastClientX = 0;
  private lastClientY = 0;
  private hasPointerPosition = false;
  private movementCommands = 0;
  private heldMovementCommands = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly player: PlayerController,
    private readonly realms: RealmManager,
    private readonly ui: UIManager,
    private readonly treeAbilities: TreeAbilityController,
    private readonly abilities: AbilityController,
    private readonly groundSlam: GroundSlamController,
    private readonly chainExecution: ChainExecutionController,
    private readonly combat: PlayerCombatController,
  ) {
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("lostpointercapture", this.onLostPointerCapture);
    // The HUD is DOM-based and sits above the Babylon canvas. Listen on the
    // window so right-clicking either gameplay or any HUD element cannot open
    // the browser context menu over the game.
    window.addEventListener("contextmenu", this.onContextMenu);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onWindowBlur);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  get isRightHeld() { return this.rightHeld; }
  get commandCount() { return this.movementCommands; }
  get heldCommandCount() { return this.heldMovementCommands; }

  update(now: number) {
    if (this.abilities.isBlinkTargeting || this.groundSlam.isChanneling || this.chainExecution.isInputLocked) {
      this.cancelHeldMovement();
      return;
    }
    if (!this.rightHeld) return;
    if (!this.player.canAcceptInput) {
      this.cancelHeldMovement();
      return;
    }
    if (this.realms.isTransitioning || this.realms.isCollapsing) {
      this.cancelHeldMovement();
      return;
    }
    if (now - this.lastCommandAt < HELD_COMMAND_INTERVAL_MS) return;
    this.issueMovementCommand(now, true);
  }

  cancelHeldMovement() {
    if (this.rightPointerId !== null && this.canvas.hasPointerCapture?.(this.rightPointerId)) {
      this.canvas.releasePointerCapture(this.rightPointerId);
    }
    this.rightHeld = false;
    this.rightPointerId = null;
  }

  dispose() {
    this.cancelHeldMovement();
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerCancel);
    this.canvas.removeEventListener("lostpointercapture", this.onLostPointerCapture);
    window.removeEventListener("contextmenu", this.onContextMenu);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onWindowBlur);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    if (event.target !== this.canvas) return;
    this.canvas.focus({ preventScroll: true });
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    this.hasPointerPosition = true;
    if (this.groundSlam.isChanneling) {
      event.preventDefault();
      if (event.button !== 2) return;
      this.groundSlam.cancelForMovement();
    }
    if (this.chainExecution.handlePointerDown(event)) {
      this.cancelHeldMovement();
      return;
    }
    if (this.ui.containsScreenPoint(event.clientX, event.clientY)) {
      event.preventDefault();
      if (event.button === 2 && this.abilities.isBlinkTargeting) this.abilities.handlePointerDown(event);
      return;
    }
    if (this.abilities.handlePointerDown(event)) {
      this.cancelHeldMovement();
      return;
    }
    if (event.button === 0) {
      event.preventDefault();
      if (!this.treeAbilities.tryCrystalClick()) {
        this.combat.tryBasicAttackAtPointer(event.clientX, event.clientY);
      }
      return;
    }
    if (event.button !== 2) return;
    event.preventDefault();
    if (this.realms.isTransitioning || this.realms.isCollapsing || !this.player.canAcceptInput) return;
    this.lastIssuedPoint = null;
    this.rightHeld = true;
    this.rightPointerId = event.pointerId;
    this.canvas.setPointerCapture?.(event.pointerId);
    this.issueMovementCommand(performance.now(), false);
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    this.hasPointerPosition = true;
    if (this.chainExecution.isInputLocked) {
      event.preventDefault();
      return;
    }
    this.abilities.handlePointerMove(event);
    if (!this.rightHeld || event.pointerId !== this.rightPointerId) return;
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    this.hasPointerPosition = true;
    event.preventDefault();
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    if (event.button !== 2 || event.pointerId !== this.rightPointerId) return;
    event.preventDefault();
    this.lastClientX = event.clientX;
    this.lastClientY = event.clientY;
    this.hasPointerPosition = true;
    if (this.player.canAcceptInput && !this.realms.isTransitioning && !this.realms.isCollapsing) {
      this.issueMovementCommand(performance.now(), true);
    }
    this.cancelHeldMovement();
  };

  private readonly onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId !== this.rightPointerId) return;
    this.cancelHeldMovement();
  };

  private readonly onLostPointerCapture = (event: PointerEvent) => {
    if (event.pointerId !== this.rightPointerId) return;
    this.rightHeld = false;
    this.rightPointerId = null;
  };

  private readonly onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
  };

  private readonly onPointerLeave = () => {
    this.abilities.handlePointerLeave();
  };

  private readonly onKeyDown = async (event: KeyboardEvent) => {
    if (isEditableTarget(event.target)) return;
    if (this.groundSlam.handleKeyDown(event)) {
      if (event.key.toUpperCase() === "E") this.cancelHeldMovement();
      return;
    }
    if (this.chainExecution.handleKeyDown(event)) return;
    if (event.key.toUpperCase() === "Q") {
      event.preventDefault();
      if (!event.repeat) this.combat.tryArcSlashAtPointer(
        this.hasPointerPosition ? this.lastClientX : null,
        this.hasPointerPosition ? this.lastClientY : null,
      );
      return;
    }
    if (this.abilities.handleKeyDown(event)) {
      if (event.key.toUpperCase() === "W" && !event.repeat) this.cancelHeldMovement();
      return;
    }
    if (event.repeat || !this.player.canAcceptInput) return;
    const key = event.key.toUpperCase();
    if (key === "`") { this.ui.toggleDebug(); return; }
    if (key === "1") { this.treeAbilities.tryScan(); return; }
    if (key === "2") { this.treeAbilities.tryActivateCleanseCharge(); return; }
    if (key !== "F") return;
    if (!this.abilities.canRealmShift) return;
    if (this.realms.isAtExit(this.player.position) && !this.realms.isExitActive) {
      this.ui.showMessage("EXIT LOCKED — CLEANSE ALL FIVE ANCIENT TREES", 1700);
      return;
    }
    if (!this.realms.anchorAtPlayer(this.player.position)) return;
    const cooldownRemaining = this.realms.getShiftCooldownRemainingMs();
    if (cooldownRemaining > 0) {
      this.ui.showMessage(`REALM SHIFT RECHARGING — ${seconds(cooldownRemaining)}`, 1200);
      return;
    }
    if (!this.realms.canShift(this.player.position)) return;
    this.abilities.cancelBlinkForRealmShift();
    this.cancelHeldMovement();
    this.player.stop();
    const shift = this.realms.tryShift(this.player.position);
    this.ui.playShiftEffect();
    const shifted = await shift;
    if (shifted) {
      this.player.setMovementProfile(this.realms.realm);
      this.abilities.onRealmChanged();
      this.ui.showMessage("Realm shifted");
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    if (isEditableTarget(event.target)) return;
    if (this.chainExecution.isInputLocked) return;
    void event;
  };

  private readonly onWindowBlur = () => {
    this.cancelHeldMovement();
    this.chainExecution.onPlayerDeath();
    this.abilities.handleFocusLost();
    this.groundSlam.onFocusLost();
  };

  private readonly onVisibilityChange = () => {
    if (!document.hidden) return;
    this.cancelHeldMovement();
    this.chainExecution.onPlayerDeath();
    this.abilities.handleFocusLost();
    this.groundSlam.onFocusLost();
  };

  private issueMovementCommand(now: number, heldUpdate: boolean) {
    this.lastCommandAt = now;
    if (this.pointerIsOverUi()) return false;

    const surfaceHits = this.scene.multiPick(this.scene.pointerX, this.scene.pointerY, (mesh) => {
      const metadata = mesh.metadata;
      const surface = metadata?.movementSurface;
      return mesh.isEnabled()
        && mesh.isVisible
        && metadata?.realm === this.realms.realm
        && (surface === "ground" || surface === "path" || surface === "pit" || surface === "plate");
    }) ?? [];
    // Imported ground can overlap the authored hole helper. Prefer the pit hit
    // whenever the pointer intersects both so an intentional pit command is
    // not silently replaced by the ground underneath it.
    const surfaceHit = surfaceHits.find((hit) => hit.pickedMesh?.metadata?.movementSurface === "pit")
      ?? surfaceHits[0];
    if (!surfaceHit?.hit || !surfaceHit.pickedPoint) return false;

    const target = surfaceHit.pickedPoint.clone();
    if (this.lastIssuedPoint && planarDistanceSquared(this.lastIssuedPoint, target) <= DESTINATION_EPSILON_SQUARED) return false;
    const surface = surfaceHit.pickedMesh?.metadata?.movementSurface as MovementSurface | undefined;
    if (!surface || !this.player.setDestination(target, surface)) return false;

    this.lastIssuedPoint = target;
    this.movementCommands += 1;
    if (heldUpdate) this.heldMovementCommands += 1;
    return true;
  }

  private pointerIsOverUi() {
    return this.ui.containsScreenPoint(this.lastClientX, this.lastClientY);
  }
}

function planarDistanceSquared(a: Vector3, b: Vector3) {
  return (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
}

function seconds(milliseconds: number) {
  return `${(Math.ceil(Math.max(0, milliseconds) / 100) / 10).toFixed(1)}s`;
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches("input, textarea, select, [role='textbox']");
}
