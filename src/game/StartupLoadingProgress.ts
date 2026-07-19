import type { LevelLoadingTask, LevelLoadingUpdate } from "./Level1Loader";

export type StartupTask = LevelLoadingTask | "bootstrap" | "minimap" | "gameplay" | "scene-ready";

type TaskState = {
  weight: number;
  progress: number;
  stagedProgress: number;
  pending: boolean;
  pendingCap: number;
};

const TASK_WEIGHTS: Record<StartupTask, number> = {
  bootstrap: .04,
  "main-realm": .29,
  "torn-realm": .27,
  "collision-nav": .09,
  vegetation: .12,
  materials: .06,
  minimap: .04,
  gameplay: .04,
  "scene-ready": .05,
};

/**
 * Central weighted startup tracker. Byte events drive GLB tasks whenever the
 * server exposes a content length; otherwise a pending task may advance only
 * to a safe cap and can never complete the overall load by itself.
 */
export class StartupLoadingProgress {
  private readonly tasks = new Map<StartupTask, TaskState>();
  private displayed = 0;
  private actual = 0;
  private lastFrameAt = performance.now();
  private animationFrame = 0;
  private latestMessage = "Preparing game startup...";
  private completeRequested = false;
  private stopped = false;
  private settledResolver: (() => void) | null = null;

  constructor(private readonly render: (percent: number, message: string) => void) {
    for (const [task, weight] of Object.entries(TASK_WEIGHTS) as [StartupTask, number][]) {
      this.tasks.set(task, { weight, progress: 0, stagedProgress: 0, pending: false, pendingCap: .82 });
    }
  }

  start(message = "Preparing game startup...") {
    this.stopped = false;
    this.latestMessage = message;
    this.render(0, message);
    this.requestFrame();
  }

  complete(task: StartupTask, message: string) {
    const state = this.requireTask(task);
    state.progress = 1;
    state.stagedProgress = 1;
    state.pending = false;
    this.latestMessage = message;
    this.updateActual();
  }

  beginPending(task: StartupTask, message: string, safeCap = .82) {
    const state = this.requireTask(task);
    state.pending = state.progress < 1;
    state.pendingCap = Math.max(state.stagedProgress, Math.min(.9, safeCap));
    this.latestMessage = message;
    this.updateActual();
  }

  update(task: StartupTask, progress: number, message: string) {
    const state = this.requireTask(task);
    state.progress = Math.max(state.progress, Math.max(0, Math.min(1, progress)));
    state.stagedProgress = Math.max(state.stagedProgress, state.progress);
    state.pending = false;
    this.latestMessage = message;
    this.updateActual();
  }

  updateLevel(update: LevelLoadingUpdate) {
    if (update.progress !== undefined) this.update(update.task, update.progress, update.message);
    else if (update.pending) this.beginPending(update.task, update.message);
  }

  async settle() {
    const incomplete = [...this.tasks.entries()]
      .filter(([, state]) => state.progress < 1)
      .map(([task]) => task);
    if (incomplete.length) {
      throw new Error(`Startup attempted to finish before these tasks completed: ${incomplete.join(", ")}`);
    }
    this.completeRequested = true;
    this.stopped = true;
    this.actual = 1;
    this.displayed = 1;
    this.render(100, this.latestMessage);
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
  }

  dispose() {
    this.stopped = true;
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.settledResolver?.();
    this.settledResolver = null;
  }

  private requestFrame() {
    if (!this.animationFrame) this.animationFrame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number) => {
    this.animationFrame = 0;
    if (this.stopped) return;
    const elapsedSeconds = Math.min(.1, Math.max(0, now - this.lastFrameAt) / 1000);
    this.lastFrameAt = now;
    for (const state of this.tasks.values()) {
      if (!state.pending || state.progress >= 1) continue;
      // This is deliberately capped per pending task. It conveys activity when
      // Content-Length is unavailable without pretending the asset completed.
      state.stagedProgress = Math.min(state.pendingCap, state.stagedProgress + elapsedSeconds * .055);
    }
    this.updateActual();
    if (this.completeRequested && this.actual >= .999999) {
      this.displayed = 1;
      this.render(100, this.latestMessage);
      this.settledResolver?.();
      this.settledResolver = null;
      return;
    }
    const gap = Math.max(0, this.actual - this.displayed);
    this.displayed = Math.min(this.actual, this.displayed + gap * (1 - Math.exp(-8 * elapsedSeconds)));
    if (this.actual === 1 && this.displayed > .998) this.displayed = 1;
    this.render(Math.floor(this.displayed * 100), this.latestMessage);

    if (this.completeRequested && this.displayed >= 1) {
      this.settledResolver?.();
      this.settledResolver = null;
      return;
    }
    if (!this.stopped) this.requestFrame();
  };

  private updateActual() {
    let weightedProgress = 0;
    for (const state of this.tasks.values()) weightedProgress += state.weight * Math.max(state.progress, state.stagedProgress);
    // Task progress never regresses. This protects the display from late or
    // out-of-order transport events as well as browser cache peculiarities.
    const normalized = Math.min(1, weightedProgress);
    this.actual = Math.max(this.actual, normalized > .999999 ? 1 : normalized);
    this.requestFrame();
  }

  private requireTask(task: StartupTask) {
    const state = this.tasks.get(task);
    if (!state) throw new Error(`Unknown startup loading task: ${task}`);
    return state;
  }
}
