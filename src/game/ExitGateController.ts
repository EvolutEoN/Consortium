import { Vector3 } from "@babylonjs/core";
import type { PlayerController } from "./PlayerController";
import type { RealmManager } from "./RealmManager";
import type { UIManager } from "./UIManager";

const KNOCKBACK_DISTANCE = 2.5;
const MESSAGE_INTERVAL_MS = 1_250;

/** Authoritative locked-exit player barrier. */
export class ExitGateController {
  private lastSafeOutside: Vector3 | null = null;
  private lastMessageAt = Number.NEGATIVE_INFINITY;
  private disposed = false;

  constructor(
    private readonly player: PlayerController,
    private readonly realms: RealmManager,
    private readonly ui: UIManager,
    private readonly cancelHeldMovement: () => void,
  ) {}

  update(now: number) {
    if (this.disposed) return;
    if (this.realms.isExitActive) return;

    const exit = this.realms.exitPosition;
    const distance = Math.hypot(this.player.position.x - exit.x, this.player.position.z - exit.z);
    if (distance > this.realms.exitBarrierRadius + .25) this.lastSafeOutside = this.player.position.clone();
    if (!this.realms.isInsideLockedExitBarrier(this.player.position)) return;

    this.player.stop();
    this.cancelHeldMovement();
    if (now - this.lastMessageAt >= MESSAGE_INTERVAL_MS) {
      this.lastMessageAt = now;
      this.ui.showMessage("EXIT PLATE LOCKED — CLEANSE ALL FIVE ANCIENT TREES", 1_350, 4);
    }
    const outward = this.player.position.subtract(exit);
    outward.y = 0;
    if (outward.lengthSquared() < .0001) outward.set(0, 0, 1);
    outward.normalize();
    const side = new Vector3(-outward.z, 0, outward.x);
    for (const angle of [0, .28, -.28, .56, -.56, .9, -.9]) {
      const direction = outward.scale(Math.cos(angle)).add(side.scale(Math.sin(angle)));
      for (const extra of [KNOCKBACK_DISTANCE, 3, 3.5]) {
        const candidate = exit.add(direction.scale(this.realms.exitBarrierRadius + extra));
        const safe = this.realms.resolveSafePlayerPosition(candidate);
        if (!safe) continue;
        this.player.moveForAbility(safe.add(new Vector3(0, -.97, 0)));
        return;
      }
    }
    if (this.lastSafeOutside) this.player.moveForAbility(this.lastSafeOutside.add(new Vector3(0, -.97, 0)));
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
  }
}
