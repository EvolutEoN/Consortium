import {
  Color3,
  Constants,
  Mesh,
  MeshBuilder,
  StandardMaterial,
  TrailMesh,
  TransformNode,
  Vector3,
} from "@babylonjs/core";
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
const STREAK_LOW_COLOUR = Color3.FromHexString("#1748C9");
const STREAK_HIGH_COLOUR = Color3.FromHexString("#69DFFF");
const STREAK_MAX_COLOUR = Color3.FromHexString("#FFD56A");
const STREAK_FADE_MS = 1_000;

/** Player-specific presentation state layered over the shared chibi body. */
export class PlayerVisualController {
  private readonly character: ChibiCharacterVisual;
  private readonly streakRings: Mesh[] = [];
  private readonly streakMotes: Mesh[] = [];
  private readonly streakAuraMaterial: StandardMaterial;
  private readonly streakSwordMaterial: StandardMaterial;
  private readonly streakTrailMaterial: StandardMaterial;
  private readonly streakSwordGlow: Mesh;
  private readonly streakTrailTip: TransformNode;
  private readonly streakSwordTrail: TrailMesh;
  private killStreakTier = 0;
  private killStreakEffectStrength = 0;
  private killStreakFadeStartsAt = 0;
  private killStreakFadeEndsAt = 0;
  private streakTrailRunning = false;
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

    this.streakAuraMaterial = this.createStreakMaterial(scene, "player-streak-aura-material");
    this.streakSwordMaterial = this.createStreakMaterial(scene, "player-streak-sword-material");
    this.streakTrailMaterial = this.createStreakMaterial(scene, "player-streak-trail-material");
    for (let index = 0; index < 3; index += 1) {
      const ring = MeshBuilder.CreateTorus(`player-streak-ring-${index + 1}`, {
        diameter: 1.05 + index * .2,
        thickness: .025 + index * .007,
        tessellation: 48,
      }, scene);
      ring.parent = collisionBody;
      ring.position.y = -.86 + index * .08;
      ring.material = this.streakAuraMaterial;
      this.configureStreakMesh(ring);
      this.streakRings.push(ring);
    }
    for (let index = 0; index < 10; index += 1) {
      const mote = MeshBuilder.CreateSphere(`player-streak-mote-${index + 1}`, {
        diameter: .052 + index * .002,
        segments: 8,
      }, scene);
      mote.parent = collisionBody;
      mote.material = this.streakAuraMaterial;
      this.configureStreakMesh(mote);
      this.streakMotes.push(mote);
    }
    this.streakSwordGlow = MeshBuilder.CreateCapsule("player-streak-sword-glow", {
      height: .62,
      radius: .068,
      tessellation: 10,
      capSubdivisions: 3,
    }, scene);
    this.streakSwordGlow.parent = this.character.weaponRoot;
    this.streakSwordGlow.position.y = -.46;
    this.streakSwordGlow.material = this.streakSwordMaterial;
    this.configureStreakMesh(this.streakSwordGlow);
    this.streakTrailTip = new TransformNode("player-streak-sword-trail-tip", scene);
    this.streakTrailTip.parent = this.character.weaponRoot;
    this.streakTrailTip.position.y = -.76;
    this.streakSwordTrail = new TrailMesh("player-streak-sword-trail", this.streakTrailTip, scene, {
      diameter: .075,
      length: 12,
      segments: 12,
      sections: 4,
      autoStart: false,
    });
    this.streakSwordTrail.material = this.streakTrailMaterial;
    this.configureStreakMesh(this.streakSwordTrail);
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
    this.updateKillStreakVisual(now);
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

  setKillStreakTier(tier: number, now = performance.now()) {
    const nextTier = Math.max(0, Math.min(10, Math.floor(tier)));
    if (nextTier > 0) {
      this.killStreakTier = nextTier;
      this.killStreakEffectStrength = 1;
      this.killStreakFadeStartsAt = 0;
      this.killStreakFadeEndsAt = 0;
      return;
    }
    if (this.killStreakFadeEndsAt > now) return;
    if (this.killStreakTier > 0 && this.killStreakEffectStrength > 0) {
      this.killStreakFadeStartsAt = now;
      this.killStreakFadeEndsAt = now + STREAK_FADE_MS;
      return;
    }
    this.finishKillStreakVisualReset();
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
    for (const ring of this.streakRings) ring.dispose(false, false);
    for (const mote of this.streakMotes) mote.dispose(false, false);
    this.streakSwordGlow.dispose(false, false);
    this.streakSwordTrail.dispose(false, false);
    this.streakTrailTip.dispose(false);
    this.streakAuraMaterial.dispose(false, false);
    this.streakSwordMaterial.dispose(false, false);
    this.streakTrailMaterial.dispose(false, false);
    this.character.dispose();
  }

  private createStreakMaterial(scene: Scene, name: string) {
    const material = new StandardMaterial(name, scene);
    material.diffuseColor = Color3.Black();
    material.emissiveColor = STREAK_LOW_COLOUR.clone();
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.alphaMode = Constants.ALPHA_ADD;
    material.alpha = 0;
    return material;
  }

  private configureStreakMesh(mesh: Mesh) {
    mesh.renderingGroupId = 2;
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.metadata = { chibiVisual: true, combatVfx: true, cameraOccluder: false };
    mesh.setEnabled(false);
  }

  private updateKillStreakVisual(now: number) {
    const tier = this.killStreakTier;
    if (tier <= 0) return;
    if (this.killStreakFadeEndsAt > 0) {
      const progress = Math.max(0, Math.min(1, (now - this.killStreakFadeStartsAt) / STREAK_FADE_MS));
      this.killStreakEffectStrength = 1 - progress;
      if (progress >= 1) {
        this.finishKillStreakVisualReset();
        return;
      }
    }
    const fadeStrength = this.killStreakEffectStrength;
    const tierStrength = tier / 10;
    const pulse = (Math.sin(now * (.0045 + tierStrength * .002)) + 1) * .5;
    const periodicPulse = tier >= 6 ? .82 + pulse * .28 : .96 + pulse * .04;
    const cyan = Color3.Lerp(STREAK_LOW_COLOUR, STREAK_HIGH_COLOUR, tierStrength);
    const colour = tier >= 10 ? Color3.Lerp(cyan, STREAK_MAX_COLOUR, .22 + pulse * .34) : cyan;
    this.streakAuraMaterial.emissiveColor.copyFrom(colour.scale(1.05 + tierStrength * .7));
    this.streakAuraMaterial.alpha = (.16 + tierStrength * .27 + pulse * (tier >= 9 ? .15 : .06)) * fadeStrength;
    this.streakSwordMaterial.emissiveColor.copyFrom(colour.scale(1.25 + tierStrength * 1.05));
    this.streakSwordMaterial.alpha = (.16 + tierStrength * .5 + pulse * .1) * fadeStrength;
    this.streakTrailMaterial.emissiveColor.copyFrom(colour.scale(1.4 + tierStrength));
    const trailAlpha = tier >= 10 ? .72 : tier >= 8 ? .46 : .22;
    this.streakTrailMaterial.alpha = trailAlpha * fadeStrength;

    this.character.setOutline(colour, (.006 + tierStrength * .015) * fadeStrength, tier >= 2 && fadeStrength > .01);
    this.streakSwordGlow.setEnabled(tier >= 1 && fadeStrength > .01);
    const swordWidth = 1 + tierStrength * .42 + pulse * (tier >= 8 ? .13 : .055);
    this.streakSwordGlow.scaling.set(swordWidth, 1 + tierStrength * .08, swordWidth);

    const trailEnabled = tier >= 4 && fadeStrength > .01;
    if (trailEnabled && !this.streakTrailRunning) {
      this.streakSwordTrail.reset();
      this.streakSwordTrail.start();
      this.streakTrailRunning = true;
    } else if (!trailEnabled && this.streakTrailRunning) {
      this.streakSwordTrail.stop();
      this.streakSwordTrail.reset();
      this.streakTrailRunning = false;
    }
    this.streakSwordTrail.setEnabled(trailEnabled);

    const ringCount = tier >= 9 ? 3 : tier >= 8 ? 2 : tier >= 5 ? 1 : 0;
    for (let index = 0; index < this.streakRings.length; index += 1) {
      const ring = this.streakRings[index];
      const enabled = index < ringCount && fadeStrength > .01;
      ring.setEnabled(enabled);
      if (!enabled) continue;
      const scale = (1 + tierStrength * .3 + index * .08 + pulse * (tier >= 6 ? .085 : .025)) * periodicPulse;
      ring.scaling.setAll(scale);
      ring.rotation.x = Math.sin(now * .0014 + index * 1.9) * .1 * index;
      ring.rotation.z = Math.cos(now * .0012 + index * 2.3) * .08 * index;
    }

    const moteCount = tier >= 10 ? 10 : tier >= 9 ? 9 : tier >= 7 ? 6 : tier >= 3 ? 3 : 0;
    for (let index = 0; index < this.streakMotes.length; index += 1) {
      const mote = this.streakMotes[index];
      const enabled = index < moteCount && fadeStrength > .01;
      mote.setEnabled(enabled);
      if (!enabled) continue;
      const direction = index % 2 === 0 ? 1 : -1;
      const angle = index / Math.max(1, moteCount) * Math.PI * 2 + now * (.0011 + tierStrength * .00055) * direction;
      const radius = .5 + tierStrength * .14 + index % 3 * .045;
      mote.position.set(
        Math.cos(angle) * radius,
        -.3 + Math.sin(now * .0022 + index * 1.37) * (.3 + tierStrength * .24),
        Math.sin(angle) * radius,
      );
      mote.scaling.setAll((.7 + tierStrength * .72 + pulse * (tier >= 7 ? .28 : .12)) * fadeStrength);
    }
  }

  private finishKillStreakVisualReset() {
    this.killStreakTier = 0;
    this.killStreakEffectStrength = 0;
    this.killStreakFadeStartsAt = 0;
    this.killStreakFadeEndsAt = 0;
    this.character.setOutline(STREAK_LOW_COLOUR, 0, false);
    for (const ring of this.streakRings) ring.setEnabled(false);
    for (const mote of this.streakMotes) mote.setEnabled(false);
    this.streakSwordGlow.setEnabled(false);
    if (this.streakTrailRunning) this.streakSwordTrail.stop();
    this.streakSwordTrail.reset();
    this.streakSwordTrail.setEnabled(false);
    this.streakTrailRunning = false;
  }
}
