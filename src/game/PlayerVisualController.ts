import { Color3, Mesh, Vector3 } from "@babylonjs/core";
import type { Scene } from "@babylonjs/core";
import {
  ChibiCharacterVisual,
} from "./ChibiCharacterVisual";
import type { ChibiAttackAnimation } from "./ChibiCharacterVisual";

export type PlayerAttackAnimation = ChibiAttackAnimation;

const PLAYER_CYAN = Color3.FromHexString("#3FCBE8");
const PLAYER_BLUE = Color3.FromHexString("#247FBF");
const BLINK_TINT = new Color3(.25, 1, 1);
const TIME_SHIFT_TINT = new Color3(.48, .58, 1);
const EXECUTION_TINT = new Color3(.92, .72, .2);

/** Player-specific presentation state layered over the shared chibi body. */
export class PlayerVisualController {
  private readonly character: ChibiCharacterVisual;
  private blinkVisualEndsAt = 0;
  private timeShiftVisualActive = false;
  private executionVisualActive = false;
  private disposed = false;

  constructor(scene: Scene, collisionBody: Mesh) {
    this.character = new ChibiCharacterVisual(scene, {
      parent: collisionBody,
      namePrefix: "player-chibi",
      bodyColor: PLAYER_CYAN,
      accentColor: PLAYER_BLUE,
      weaponType: "sword",
      scale: 1,
      renderingGroupId: 2,
      headDiameter: .549,
      bobMultiplier: .75,
      weaponRestRotation: new Vector3(-Math.PI / 2, 0, -.08),
    });
  }

  update(now: number, deltaSeconds: number, moving: boolean) {
    if (this.disposed) return;
    if (this.executionVisualActive) {
      this.character.setTint(EXECUTION_TINT, .36, .96);
      this.character.setAbilityLean(.14);
    } else if (this.timeShiftVisualActive) {
      const pulse = Math.sin(now * .014);
      this.character.setTint(TIME_SHIFT_TINT, .62 + pulse * .12, .82 + pulse * .08);
      this.character.setAbilityLean(0);
    } else if (now < this.blinkVisualEndsAt) {
      const strength = Math.max(0, Math.min(.8, (this.blinkVisualEndsAt - now) / 460));
      this.character.setTint(BLINK_TINT, strength, 1);
      this.character.setAbilityLean(0);
    } else {
      this.character.setTint(null);
      this.character.setAbilityLean(0);
    }
    this.character.update(now, deltaSeconds, moving);
  }

  playAttackAnimation(kind: PlayerAttackAnimation, now: number) {
    this.character.playAttack(kind, now);
  }

  playBlinkVisual(now: number) {
    this.blinkVisualEndsAt = now + 460;
  }

  setTimeShiftVisual(active: boolean) {
    this.timeShiftVisualActive = active;
    if (!active) this.character.setTint(null);
  }

  setExecutionVisual(active: boolean) {
    this.executionVisualActive = active;
    if (!active) this.character.setAbilityLean(0);
  }

  playHitVisual(now: number) {
    this.character.playHit(now);
  }

  resetAfterRespawn(now = performance.now()) {
    this.blinkVisualEndsAt = 0;
    this.timeShiftVisualActive = false;
    this.executionVisualActive = false;
    this.character.resetPose(now);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.character.dispose();
  }
}
