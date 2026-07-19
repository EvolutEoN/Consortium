import { Vector3 } from "@babylonjs/core";
import type { UniversalCamera } from "@babylonjs/core";
import { LEVEL_NORTH_VECTOR } from "./Level1Config";

const INITIAL_OFFSET = new Vector3(20, 25, -20);
const HORIZONTAL_DISTANCE = Math.hypot(INITIAL_OFFSET.x, INITIAL_OFFSET.z);
const CAMERA_HEIGHT = INITIAL_OFFSET.y;
const YAW_SENSITIVITY = .006;
const TARGET_SMOOTHING = 8;
const TARGET_HEIGHT = .45;
const TELEPORT_SNAP_DISTANCE = 12;

export class IsometricCameraController {
  private currentYaw = wrapAngle(Math.atan2(-LEVEL_NORTH_VECTOR.x, -LEVEL_NORTH_VECTOR.z));
  private smoothedTarget: Vector3;
  private rotating = false;
  private pointerId: number | null = null;
  private lastPointerX = 0;
  private middleDragStarts = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly camera: UniversalCamera,
    initialPlayerPosition: Vector3,
  ) {
    this.smoothedTarget = initialPlayerPosition.add(new Vector3(0, TARGET_HEIGHT, 0));
    this.camera.position.copyFrom(this.positionForYaw(this.smoothedTarget, this.currentYaw));
    this.camera.setTarget(this.smoothedTarget);
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerCancel);
    this.canvas.addEventListener("lostpointercapture", this.onLostPointerCapture);
    this.canvas.addEventListener("auxclick", this.onAuxClick);
  }

  get yaw() { return this.currentYaw; }
  get isRotating() { return this.rotating; }
  get middleDragCount() { return this.middleDragStarts; }

  orbitForValidation(deltaYaw: number) {
    this.currentYaw = wrapAngle(this.currentYaw + deltaYaw);
  }

  update(deltaSeconds: number, playerPosition: Vector3) {
    const desiredTarget = playerPosition.add(new Vector3(0, TARGET_HEIGHT, 0));
    if (Vector3.DistanceSquared(this.smoothedTarget, desiredTarget) > TELEPORT_SNAP_DISTANCE ** 2) {
      this.smoothedTarget.copyFrom(desiredTarget);
    } else {
      const targetBlend = 1 - Math.exp(-TARGET_SMOOTHING * deltaSeconds);
      this.smoothedTarget = Vector3.Lerp(this.smoothedTarget, desiredTarget, targetBlend);
    }

    this.camera.position.copyFrom(this.positionForYaw(this.smoothedTarget, this.currentYaw));
    this.camera.setTarget(this.smoothedTarget);
  }

  dispose() {
    if (this.pointerId !== null && this.canvas.hasPointerCapture?.(this.pointerId)) {
      this.canvas.releasePointerCapture(this.pointerId);
    }
    this.rotating = false;
    this.pointerId = null;
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerCancel);
    this.canvas.removeEventListener("lostpointercapture", this.onLostPointerCapture);
    this.canvas.removeEventListener("auxclick", this.onAuxClick);
  }

  private positionForYaw(target: Vector3, yaw: number) {
    return target.add(new Vector3(
      Math.sin(yaw) * HORIZONTAL_DISTANCE,
      CAMERA_HEIGHT,
      Math.cos(yaw) * HORIZONTAL_DISTANCE,
    ));
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    if (event.button !== 1) return;
    event.preventDefault();
    this.middleDragStarts += 1;
    this.rotating = true;
    this.pointerId = event.pointerId;
    this.lastPointerX = event.clientX;
    this.canvas.setPointerCapture?.(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    if (!this.rotating || event.pointerId !== this.pointerId) return;
    const deltaX = event.clientX - this.lastPointerX;
    this.lastPointerX = event.clientX;
    if (!deltaX) return;
    this.currentYaw = wrapAngle(this.currentYaw + deltaX * YAW_SENSITIVITY);
    event.preventDefault();
  };

  private readonly onPointerUp = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerId) return;
    if (this.canvas.hasPointerCapture?.(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    this.rotating = false;
    this.pointerId = null;
  };

  private readonly onPointerCancel = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerId) return;
    this.rotating = false;
    this.pointerId = null;
  };

  private readonly onAuxClick = (event: MouseEvent) => {
    if (event.button === 1) event.preventDefault();
  };

  private readonly onLostPointerCapture = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerId) return;
    this.rotating = false;
    this.pointerId = null;
  };
}

function wrapAngle(value: number) {
  const wrapped = value % (Math.PI * 2);
  return wrapped < 0 ? wrapped + Math.PI * 2 : wrapped;
}
