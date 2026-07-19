import type { Scene } from "@babylonjs/core";
import { Vector3 } from "@babylonjs/core";
import { AncientTreeController } from "./AncientTreeController";
import type { CrystalOutcome } from "./AncientTreeController";
import type { TreeSite } from "./ForestMap";
import type { RealmName, RealmManager } from "./RealmManager";

export class TreeCrystalPuzzle {
  readonly scanRadius = 9;
  readonly cleanseRadius = 9;
  private readonly trees = new Map<string, AncientTreeController>();
  private completed = false;
  private completionPending = false;

  constructor(scene: Scene, private readonly realms: RealmManager, sites: TreeSite[]) {
    for (const site of sites) this.trees.set(site.name, new AncientTreeController(site, scene, realms));
    this.validateSetup();
  }

  get totalCleansed() { return [...this.trees.values()].filter((tree) => tree.isCleansed).length; }
  get isComplete() { return this.completed; }

  update(realm: RealmName, playerPosition: Vector3, cameraYaw: number) {
    const now = performance.now();
    const focused = this.nearestUncleansed(playerPosition, Math.max(this.scanRadius, this.cleanseRadius));
    for (const tree of this.trees.values()) tree.update(realm, now, cameraYaw, tree === focused);
    if (!this.completed && this.totalCleansed === this.trees.size) {
      this.completed = true;
      this.completionPending = true;
      this.realms.setForestStabilized();
    }
  }

  takeStabilizedEvent() {
    const pending = this.completionPending;
    this.completionPending = false;
    return pending;
  }

  getTree(treeId: string) { return this.trees.get(treeId); }

  isTreeCleansed(treeId: string) {
    return this.trees.get(treeId)?.isCleansed ?? false;
  }

  nearestUncleansed(position: Vector3, radius: number) {
    let nearest: AncientTreeController | undefined;
    for (const tree of this.trees.values()) {
      if (tree.isCleansed || tree.distanceTo(position) > radius) continue;
      if (!nearest || tree.distanceTo(position) < nearest.distanceTo(position)) nearest = tree;
    }
    return nearest;
  }

  isInRange(treeId: string, position: Vector3, radius: number) {
    const tree = this.trees.get(treeId);
    return !!tree && !tree.isCleansed && tree.distanceTo(position) <= radius;
  }

  canTarget(treeId: string, index: number) {
    return this.trees.get(treeId)?.canTarget(index) ?? false;
  }

  scan(treeId: string, now: number) { return this.trees.get(treeId)?.scan(now) ?? false; }

  clearScanReveals() {
    for (const tree of this.trees.values()) tree.clearScanReveal();
  }

  cleanse(treeId: string, index: number, now: number): CrystalOutcome {
    return this.trees.get(treeId)?.cleanse(index, now) ?? "locked";
  }

  setHovered(treeId: string | null, index: number | null) {
    for (const [id, tree] of this.trees) tree.setHovered(id === treeId ? index : null);
  }

  debugLines(player: Vector3) {
    const nearest = this.nearestUncleansed(player, Math.max(this.scanRadius, this.cleanseRadius));
    return [
      `Scan range: ${nearest ? `${nearest.id} (${nearest.distanceTo(player).toFixed(1)})` : "none"}`,
      `Cleanse range: ${nearest ? `${nearest.id} (${nearest.distanceTo(player).toFixed(1)})` : "none"}`,
      `Trees cleansed: ${this.totalCleansed} / ${this.trees.size}`,
      ...[...this.trees.values()].map((tree) => tree.debugLine()),
    ];
  }

  private validateSetup() {
    if (this.trees.size !== 5) throw new Error(`Expected five tree puzzles, found ${this.trees.size}`);
    for (const tree of this.trees.values()) {
      const pattern = tree.pattern;
      if (tree.crystals.length !== 5) {
        console.warn(`${tree.id} has ${tree.crystals.length} authored crystals; using the detected set without rejecting the level.`);
      }
      if (pattern.length < 1 || pattern.length > tree.crystals.length || new Set(pattern).size !== pattern.length) {
        throw new Error(`${tree.id} has an invalid crystal pattern`);
      }
    }
  }
}
