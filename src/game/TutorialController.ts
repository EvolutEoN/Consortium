import { Matrix, Vector3 } from "@babylonjs/core";
import type { Camera, Scene } from "@babylonjs/core";
import type { DifficultyId } from "./DifficultyConfig";
import type { UIManager } from "./UIManager";

type TutorialFlag = "opening" | "splitPlate" | "tornRealm" | "ancientTree" | "scanResult" | "killStreak" | "exit";
type TutorialTarget =
  | "objective"
  | "minimap"
  | "health"
  | "realm"
  | "ability-1"
  | "ability-2"
  | "ability-Q"
  | "ability-W"
  | "ability-E"
  | "ability-R"
  | "prompt"
  | "torn-timer"
  | "streak"
  | "exit-objective"
  | "player-world"
  | "spawn-world"
  | "tree-world"
  | null;

type TutorialAccent = "cyan" | "purple" | "green";

type TutorialStep = {
  target: TutorialTarget;
  title: string;
  body: string;
  accent?: TutorialAccent;
  circular?: boolean;
  button?: "NEXT" | "BEGIN";
};

type QueuedSequence = {
  flag: Exclude<TutorialFlag, "opening">;
  steps: TutorialStep[];
  worldPosition?: Vector3;
};

type TutorialCompletion = Record<TutorialFlag, boolean>;

const STORAGE_KEY = "consortium:tutorial:v2";
const STORAGE_VERSION = 2;
const STEP_DEBOUNCE_MS = 180;
const TARGET_PADDING = 10;
const ACCENTS: Record<TutorialAccent, string> = {
  cyan: "#58d9ff",
  purple: "#b684ff",
  green: "#73eca0",
};

const EMPTY_COMPLETION: TutorialCompletion = {
  opening: false,
  splitPlate: false,
  tornRealm: false,
  ancientTree: false,
  scanResult: false,
  killStreak: false,
  exit: false,
};

/** Owns the one-time, in-mission spotlight tutorial and no gameplay systems. */
export class TutorialController {
  private readonly uiElements: ReturnType<UIManager["getTutorialUi"]>;
  private readonly replaySession = new URLSearchParams(window.location.search).get("tutorial") === "1";
  private readonly completion: TutorialCompletion;
  private readonly queued: QueuedSequence[] = [];
  private activeFlag: TutorialFlag | null = null;
  private steps: TutorialStep[] = [];
  private stepIndex = 0;
  private contextualPauseStartedAt = 0;
  private openingResolver: (() => void) | null = null;
  private lastStepOpenedAt = Number.NEGATIVE_INFINITY;
  private lastRectSignature = "";
  private activeWorldPosition: Vector3 | null = null;
  private listenersAttached = false;
  private disposed = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly camera: Camera,
    private readonly ui: UIManager,
    private readonly difficulty: DifficultyId,
    private readonly getPlayerPosition: () => Vector3,
    private readonly spawnPosition: Vector3,
    private readonly canOpenContextual: () => boolean,
    private readonly onContextualPause: () => void,
    private readonly onContextualResume: (pausedMilliseconds: number) => void,
  ) {
    this.uiElements = ui.getTutorialUi();
    this.completion = this.replaySession ? { ...EMPTY_COMPLETION } : this.readCompletion();
  }

  get isActive() { return this.activeFlag !== null; }

  startOpening() {
    if (this.disposed || this.completion.opening) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.openingResolver = resolve;
      this.openSequence("opening", openingSteps(this.difficulty), false);
    });
  }

  notifySplitPlateVisible() {
    this.queueContextual("splitPlate", [{
      target: "prompt",
      title: "THE SEAM BETWEEN REALMS",
      body: "A Split Plate opens the seam between two versions of the same place. Stand within it and press F.",
    }]);
  }

  notifyTornRealmEntered() {
    this.queueContextual("tornRealm", [
      {
        target: "torn-timer",
        title: "REALM STABILITY",
        body: "The Torn Realm cannot hold forever. When this timer expires, the realm collapses and throws you back.",
        accent: "purple",
      },
      {
        target: "ability-1",
        title: "PARACAUSAL SIGHT AWAKENS",
        body: "This power answers only here. When an Ancient Tree’s guardians are silent, it may reveal a hidden pattern.",
        accent: "purple",
        circular: true,
      },
      {
        target: "ability-2",
        title: "BOUND TO THE MAIN REALM",
        body: "Destructive Force cannot answer here. What is revealed in one realm may matter in another.",
        accent: "purple",
        circular: true,
      },
    ]);
  }

  notifyAncientTreeNearby(position: Vector3) {
    this.queueContextual("ancientTree", [{
      target: "tree-world",
      title: "THE CORRUPTED CROWN",
      body: "Not every crystal can be broken. In the Torn Realm, discover which crystals answer Paracausal Sight. Then return to the Main Realm, stand near the tree, activate Destructive Force, and strike only those revealed crystals.",
      accent: "purple",
    }], position);
  }

  notifyScanCompleted(position: Vector3) {
    this.queueContextual("scanResult", [{
      target: "tree-world",
      title: "THE PATTERN REVEALED",
      body: "These highlighted crystals are the correct ones. Remember the pattern, return to the Main Realm, activate Destructive Force near this tree, and break those crystals.",
      accent: "purple",
    }], position);
  }

  notifyKillStreakStarted() {
    this.queueContextual("killStreak", [{
      target: "streak",
      title: "THE HUNT REMEMBERS",
      body: "Each confirmed kill builds the streak. The timer empties after fifteen seconds without another kill. Every five kills deepens the power surrounding the prince and his blade.",
    }]);
  }

  notifyExitUnlocked() {
    this.queueContextual("exit", [{
      target: "exit-objective",
      title: "THE WAY OPENS",
      body: "The five Ancient Trees are restored. Find the Exit.",
      accent: "green",
    }]);
  }

  update() {
    if (this.disposed) return;
    if (this.isActive) {
      this.updateSpotlight();
      return;
    }
    const next = this.queued[0];
    if (!next || !this.canOpenContextual()) return;
    if (!this.resolveTargetRect(next.steps[0]?.target ?? null, next.worldPosition ?? null)) return;
    this.queued.shift();
    this.openSequence(next.flag, next.steps, true, next.worldPosition);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.queued.length = 0;
    this.detachInputListeners();
    this.uiElements.layer.classList.add("hidden");
    this.ui.setTutorialActive(false);
    this.openingResolver?.();
    this.openingResolver = null;
  }

  private queueContextual(flag: Exclude<TutorialFlag, "opening">, steps: TutorialStep[], worldPosition?: Vector3) {
    if (this.disposed || this.completion[flag] || this.activeFlag === flag
      || this.queued.some((queued) => queued.flag === flag)) return;
    this.queued.push({ flag, steps, worldPosition: worldPosition?.clone() });
  }

  private openSequence(flag: TutorialFlag, steps: TutorialStep[], contextual: boolean, worldPosition?: Vector3) {
    if (this.disposed || steps.length === 0) return;
    void contextual;
    // Opening runs before controller readiness, but initialized encounter and
    // visual deadlines still exist. Treat every sequence as a paused interval
    // so first-run reading time cannot age any part of the loaded mission.
    this.contextualPauseStartedAt = performance.now();
    this.onContextualPause();
    this.activeFlag = flag;
    this.activeWorldPosition = worldPosition?.clone() ?? null;
    this.steps = steps;
    this.stepIndex = 0;
    this.ui.setTutorialActive(true);
    this.uiElements.layer.classList.remove("hidden");
    this.attachInputListeners();
    this.presentStep();
  }

  private presentStep() {
    const step = this.steps[this.stepIndex];
    if (!step) return;
    this.lastStepOpenedAt = performance.now();
    this.lastRectSignature = "";
    this.uiElements.layer.style.setProperty("--tutorial-accent", ACCENTS[step.accent ?? "cyan"]);
    this.uiElements.layer.classList.toggle("circular", Boolean(step.circular));
    this.uiElements.layer.classList.toggle("no-target", step.target === null);
    this.uiElements.title.textContent = step.title;
    this.uiElements.body.textContent = step.body;
    this.uiElements.counter.textContent = `${this.stepIndex + 1} / ${this.steps.length}`;
    this.uiElements.nextButton.textContent = step.button ?? (this.stepIndex === this.steps.length - 1 && this.activeFlag === "opening" ? "BEGIN" : "NEXT");
    this.uiElements.card.style.top = "50%";
    this.updateSpotlight(true);
    window.requestAnimationFrame(() => {
      if (!this.disposed && this.isActive) {
        this.updateSpotlight(true);
        this.uiElements.nextButton.focus({ preventScroll: true });
      }
    });
  }

  private advance() {
    const now = performance.now();
    if (!this.isActive || now - this.lastStepOpenedAt < STEP_DEBOUNCE_MS) return;
    if (this.stepIndex < this.steps.length - 1) {
      this.stepIndex += 1;
      this.presentStep();
      return;
    }
    this.finishSequence(now);
  }

  private finishSequence(now: number) {
    const flag = this.activeFlag;
    if (!flag) return;
    const pausedMilliseconds = this.contextualPauseStartedAt > 0 ? Math.max(0, now - this.contextualPauseStartedAt) : 0;
    this.completion[flag] = true;
    this.persistCompletion();
    this.activeFlag = null;
    this.activeWorldPosition = null;
    this.steps = [];
    this.stepIndex = 0;
    this.contextualPauseStartedAt = 0;
    this.lastRectSignature = "";
    this.detachInputListeners();
    this.uiElements.layer.classList.add("hidden");
    this.ui.setTutorialActive(false);
    if (pausedMilliseconds > 0) this.onContextualResume(pausedMilliseconds);
    this.canvas.focus({ preventScroll: true });
    if (flag === "opening") {
      this.openingResolver?.();
      this.openingResolver = null;
    }
  }

  private updateSpotlight(force = false) {
    const step = this.steps[this.stepIndex];
    if (!step) return;
    const rect = this.resolveTargetRect(step.target);
    this.uiElements.layer.classList.toggle("no-target", rect === null);
    const signature = rect
      ? `${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}:${window.innerWidth}:${window.innerHeight}`
      : `none:${window.innerWidth}:${window.innerHeight}`;
    if (!force && signature === this.lastRectSignature) return;
    this.lastRectSignature = signature;
    this.applySpotlightRect(rect);
    this.positionCard(rect);
  }

  private resolveTargetRect(target: TutorialTarget, worldPosition = this.activeWorldPosition): DOMRect | null {
    if (target === null) return null;
    if (target === "player-world") return this.projectWorldRect(this.getPlayerPosition(), 148, 176);
    if (target === "spawn-world") return this.projectWorldRect(this.spawnPosition, 190, 150);
    if (target === "tree-world") {
      return worldPosition ? this.projectWorldRect(worldPosition.add(new Vector3(0, 3.2, 0)), 300, 360) : null;
    }
    const element = this.ui.getTutorialTarget(target);
    if (!element || element.offsetParent === null) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return rect;
  }

  private projectWorldRect(position: Vector3, width: number, height: number) {
    const engine = this.scene.getEngine();
    const renderWidth = Math.max(1, engine.getRenderWidth());
    const renderHeight = Math.max(1, engine.getRenderHeight());
    const viewport = this.camera.viewport.toGlobal(renderWidth, renderHeight);
    const projected = Vector3.Project(
      position.add(new Vector3(0, .25, 0)),
      Matrix.Identity(),
      this.scene.getTransformMatrix(),
      viewport,
    );
    if (projected.z < 0 || projected.z > 1
      || projected.x < 0 || projected.x > renderWidth
      || projected.y < 0 || projected.y > renderHeight) return null;
    const canvasRect = this.canvas.getBoundingClientRect();
    const x = canvasRect.left + projected.x / renderWidth * canvasRect.width;
    const y = canvasRect.top + projected.y / renderHeight * canvasRect.height;
    return new DOMRect(x - width * .5, y - height * .5, width, height);
  }

  private applySpotlightRect(target: DOMRect | null) {
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (!target) {
      setPanelRect(this.uiElements.panels.top, 0, 0, width, height);
      setPanelRect(this.uiElements.panels.left, 0, 0, 0, 0);
      setPanelRect(this.uiElements.panels.right, 0, 0, 0, 0);
      setPanelRect(this.uiElements.panels.bottom, 0, 0, 0, 0);
      setPanelRect(this.uiElements.outline, 0, 0, 0, 0);
      return;
    }
    const left = clamp(target.left - TARGET_PADDING, 0, width);
    const top = clamp(target.top - TARGET_PADDING, 0, height);
    const right = clamp(target.right + TARGET_PADDING, 0, width);
    const bottom = clamp(target.bottom + TARGET_PADDING, 0, height);
    const openingWidth = Math.max(0, right - left);
    const openingHeight = Math.max(0, bottom - top);
    setPanelRect(this.uiElements.panels.top, 0, 0, width, top);
    setPanelRect(this.uiElements.panels.left, 0, top, left, openingHeight);
    setPanelRect(this.uiElements.panels.right, right, top, Math.max(0, width - right), openingHeight);
    setPanelRect(this.uiElements.panels.bottom, 0, bottom, width, Math.max(0, height - bottom));
    setPanelRect(this.uiElements.outline, left, top, openingWidth, openingHeight);
  }

  private positionCard(target: DOMRect | null) {
    this.uiElements.card.style.top = "50%";
    if (!target) return;
    const card = this.uiElements.card.getBoundingClientRect();
    const padded = new DOMRect(target.left - 18, target.top - 18, target.width + 36, target.height + 36);
    if (!rectanglesOverlap(card, padded)) return;
    const margin = 18;
    const aboveCenter = target.top - margin - card.height * .5;
    const belowCenter = target.bottom + margin + card.height * .5;
    const fitsAbove = aboveCenter - card.height * .5 >= margin;
    const fitsBelow = belowCenter + card.height * .5 <= window.innerHeight - margin;
    const preferred = fitsBelow && (!fitsAbove || target.top < window.innerHeight * .5) ? belowCenter : aboveCenter;
    const centre = clamp(preferred, margin + card.height * .5, window.innerHeight - margin - card.height * .5);
    this.uiElements.card.style.top = `${centre}px`;
  }

  private attachInputListeners() {
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    this.uiElements.layer.addEventListener("pointerdown", this.onPointerDown, true);
    this.uiElements.layer.addEventListener("contextmenu", this.onContextMenu, true);
    window.addEventListener("keydown", this.onKeyDown, true);
  }

  private detachInputListeners() {
    if (!this.listenersAttached) return;
    this.listenersAttached = false;
    this.uiElements.layer.removeEventListener("pointerdown", this.onPointerDown, true);
    this.uiElements.layer.removeEventListener("contextmenu", this.onContextMenu, true);
    window.removeEventListener("keydown", this.onKeyDown, true);
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    if (!this.isActive) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.button === 0) this.advance();
  };

  private readonly onContextMenu = (event: MouseEvent) => {
    if (!this.isActive) return;
    event.preventDefault();
    event.stopPropagation();
  };

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (!this.isActive) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "Enter" || event.key === " ") this.advance();
  };

  private readCompletion(): TutorialCompletion {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...EMPTY_COMPLETION };
      const parsed = JSON.parse(raw) as { version?: number; completion?: Partial<TutorialCompletion> };
      if (parsed.version !== STORAGE_VERSION || !parsed.completion) return { ...EMPTY_COMPLETION };
      return {
        opening: parsed.completion.opening === true,
        splitPlate: parsed.completion.splitPlate === true,
        tornRealm: parsed.completion.tornRealm === true,
        ancientTree: parsed.completion.ancientTree === true,
        scanResult: parsed.completion.scanResult === true,
        killStreak: parsed.completion.killStreak === true,
        exit: parsed.completion.exit === true,
      };
    } catch {
      return { ...EMPTY_COMPLETION };
    }
  }

  private persistCompletion() {
    if (this.replaySession) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: STORAGE_VERSION,
        completion: this.completion,
      }));
    } catch {
      // Tutorial persistence is optional when storage is unavailable.
    }
  }
}

function openingSteps(difficulty: DifficultyId): TutorialStep[] {
  return [
    {
      target: "objective",
      title: "THE ANCIENT TREES",
      body: "Five Ancient Trees hold the forest in corruption. Each red mark is unrestored; each green mark is cleansed. Restore all five and the sealed way forward will answer. Use the arrow to tuck this objective away.",
    },
    {
      target: "minimap",
      title: "THE FOREST REMEMBERS",
      body: "The map records only the ground you have uncovered. Your marker shows your position and facing while north remains fixed.",
    },
    {
      target: "health",
      title: "HEALTH",
      body: "Damage drains this bar. Recovery depends on difficulty, time, and what your abilities take from defeated enemies.",
    },
    {
      target: "realm",
      title: "CURRENT REALM",
      body: "This shows which reality currently holds you. Danger, cooldowns, and Realm Abilities change between the Main and Torn Realms.",
    },
    {
      target: "ability-1",
      title: "PARACAUSAL SIGHT",
      body: "This Realm Ability is silent in the Main Realm. In the Torn Realm, it reveals what the living forest refuses to show.",
      accent: "purple",
      circular: true,
    },
    {
      target: "ability-2",
      title: "DESTRUCTIVE FORCE",
      body: "A Main Realm power that lets your blade disturb corruption for a brief window.",
      accent: "purple",
      circular: true,
    },
    {
      target: "ability-Q",
      title: "ARC SLASH",
      body: "Launch a piercing wave through every enemy caught along its path. Confirmed kills return health to the prince.",
    },
    {
      target: "ability-W",
      title: "BLINK",
      body: "Press W to jump directly toward the cursor. The destination must still be safe. Hover this card during play to reveal Blink’s reach.",
    },
    {
      target: "ability-E",
      title: "REPULSOR EMISSION",
      body: "Plant the prince’s blade and channel six expanding pulses. The first five push and slow nearby enemies; the final pulse strikes harder and deals damage. Moving interrupts the channel.",
    },
    {
      target: "ability-R",
      title: "CHAIN EXECUTION",
      body: "Press R while enemies are within reach. The first target is chosen automatically, and the blade may continue through several others. If no enemy is in range, the ability is not consumed.",
    },
    {
      target: "player-world",
      title: "MOVE. TURN. STRIKE.",
      body: "Right-click to move. Left-click to attack. Drag with the middle mouse button to rotate the camera. At a Split Plate, press F to cross the seam between realms.",
    },
    {
      target: "spawn-world",
      title: "POINT OF RETURN",
      body: difficulty === "EASY"
        ? "Your journey begins here. Failure returns you to this point while the forest remembers what you restored."
        : "Your journey begins here. In Hard mode, death ends the run and the forest resets.",
    },
    {
      target: null,
      title: "THE FOREST KEEPS ITS SECRETS",
      body: "One realm may reveal what the other can change. Follow the signs. Do not expect the forest to explain itself.",
      button: "BEGIN",
    },
  ];
}

function setPanelRect(element: HTMLElement, left: number, top: number, width: number, height: number) {
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
}

function rectanglesOverlap(a: DOMRect, b: DOMRect) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value));
}
