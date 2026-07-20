import type { RealmName } from "./RealmManager";
import { DIFFICULTY_SETTINGS } from "./DifficultyConfig";
import type { DifficultyId } from "./DifficultyConfig";

const LOADING_TIPS = [
  "Right-click to move. Hold it to continue steering.",
  "Middle-mouse drag rotates the camera.",
  "The Torn Realm halves ability cooldowns—but doubles incoming damage.",
  "Split Plates are the only stable way to shift between realms.",
  "Ancient Tree patterns are revealed in the Torn Realm.",
  "Return to the Main Realm to destroy the revealed crystals.",
  "Moving interrupts Repulsor Emission.",
  "Chain Execution is not consumed when no valid enemy is available.",
  "Blink can cross obstacles, but its final landing must be safe.",
  "Enemies knocked into pits are defeated instantly.",
  "Cleansing all five Ancient Trees activates the Exit.",
  "Fog records where you have explored, but it does not restrict Blink.",
] as const;

const LOADING_TIP_INTERVAL_MS = 4_000;
const LOADING_TIP_FADE_MS = 180;

export type AbilityHudMode = "ready" | "active" | "cooldown" | "disabled";

export type TutorialUiElements = {
  layer: HTMLElement;
  panels: Record<"top" | "left" | "right" | "bottom", HTMLElement>;
  outline: HTMLElement;
  card: HTMLElement;
  title: HTMLElement;
  body: HTMLElement;
  counter: HTMLElement;
  nextButton: HTMLButtonElement;
  skipButton: HTMLButtonElement;
};

export interface AbilityHudDisplay {
  statusText?: string;
  durationText?: string | null;
}

export type RunSummary = {
  difficulty: DifficultyId;
  elapsedMs: number;
  enemiesDefeated: number;
  treesCleansed: number;
  realmShifts: number;
  deaths: number;
  damageTaken: number;
  longestKillStreak: number;
  finalRealm: RealmName;
};

export type DeathState = {
  mode: DifficultyId;
  cause: "COMBAT" | "PIT";
};

export class UIManager {
  private readonly realmLabel: HTMLElement;
  private readonly prompt: HTMLElement;
  private readonly debug: HTMLElement;
  private readonly message: HTMLElement;
  private readonly health: HTMLElement;
  private readonly healthFill: HTMLElement;
  private readonly healthVignette: HTMLElement;
  private readonly killStreak: HTMLElement;
  private readonly killStreakCount: HTMLElement;
  private readonly killStreakTimer: HTMLElement;
  private readonly killStreakFill: HTMLElement;
  private readonly killCallout: HTMLElement;
  private readonly killCalloutText: HTMLElement;
  private readonly killCalloutCount: HTMLElement;
  private readonly gameCanvas: HTMLElement | null;
  private readonly shift: HTMLElement;
  private readonly blinkFx: HTMLElement;
  private readonly channelBar: HTMLElement;
  private readonly channelFill: HTMLElement;
  private readonly channelTime: HTMLElement;
  private readonly collapse: HTMLElement;
  private readonly tornTimer: HTMLElement;
  private readonly tornTimerValue: HTMLElement;
  private readonly loading: HTMLElement;
  private readonly difficultySelection: HTMLElement;
  private readonly loadingFill: HTMLElement;
  private readonly loadingTip: HTMLElement;
  private readonly objective: HTMLElement;
  private readonly objectiveContent: HTMLElement;
  private readonly objectiveToggle: HTMLButtonElement;
  private readonly stabilized: HTMLElement;
  private readonly exitLockedNotice: HTMLElement;
  private readonly deathState: HTMLElement;
  private readonly completion: HTMLElement;
  private readonly restartRunButton: HTMLButtonElement;
  private readonly abilityTooltip: HTMLElement;
  private readonly tutorialUi: TutorialUiElements;
  readonly minimapCanvas: HTMLCanvasElement;
  private messageTimer = 0;
  private messagePriority = 0;
  private messagePriorityEndsAt = 0;
  private stabilizedTimer = 0;
  private exitLockedTimer = 0;
  private shiftTimer = 0;
  private blinkFxTimer = 0;
  private damageFxTimer = 0;
  private killStreakBurstTimer = 0;
  private collapseTimer = 0;
  private loadingTipTimer = 0;
  private loadingTipTransitionTimer = 0;
  private loadingTipIndex = 0;
  private readonly abilityFlashTimers = new Map<string, number>();
  private readonly abilitySlots = new Map<string, HTMLElement>();
  private readonly abilityRenderSignatures = new Map<string, string>();
  private readonly abilityTooltipCleanups: Array<() => void> = [];
  private difficultyCleanup: (() => void) | null = null;
  private restartRunAction: (() => void) | null = null;
  private objectiveCollapsed = false;
  private tutorialActive = false;

  constructor(private readonly root: HTMLElement) {
    this.root.innerHTML = `
      <div class="difficulty-selection hidden" role="dialog" aria-modal="true" aria-labelledby="difficulty-title">
        <div class="difficulty-card">
          <p class="difficulty-kicker">CONSORTIUM</p>
          <h1 id="difficulty-title">SELECT DIFFICULTY</h1>
          <div class="difficulty-options">
            ${difficultyMarkup("EASY")}
            ${difficultyMarkup("HARD")}
          </div>
        </div>
      </div>
      <div class="loading"><div class="loading-card"><div class="loading-title">CONSORTIUM</div><div class="loading-state">LOADING</div><div class="loading-track" aria-hidden="true"><div class="loading-fill"></div></div><p class="loading-tip" aria-live="polite">${LOADING_TIPS[0]}</p></div></div>
      <div class="shift"></div><div class="ability-screen-fx blink-screen-fx"></div><div class="health-vignette"></div><div class="realm-collapse hidden"><span>TORN REALM COLLAPSE</span></div><div class="realm-name" data-tutorial-target="realm">MAIN REALM</div><div class="message"></div>
      <div class="kill-streak hidden" data-tutorial-target="streak" role="status" aria-live="polite"><div class="kill-streak-main"><span>STREAK</span><strong class="kill-streak-count">1</strong><span class="kill-streak-timer">15.0s</span></div><div class="kill-streak-track"><span class="kill-streak-fill"></span></div></div>
      <div class="kill-callout hidden" aria-live="polite"><strong class="kill-callout-text">THE BLADE STIRS</strong><span class="kill-callout-count">STREAK ×1</span></div>
      <div class="objective" data-tutorial-target="objective"><div class="objective-content"></div><button class="objective-toggle" type="button" aria-label="Collapse objective panel" aria-expanded="true"><span aria-hidden="true">&#9664;</span></button></div>
      <div class="health" data-tutorial-target="health"><div class="health-header"><span>HEALTH</span><strong>100</strong></div><div class="health-track"><div class="health-fill"></div></div></div><div class="prompt" data-tutorial-target="prompt">Press <b>F</b> to Shift Realm</div>
      <div class="torn-timer hidden" data-tutorial-target="torn-timer"><span>REALM COLLAPSE</span><strong>01:00</strong></div>
      <div class="debug hidden"></div>
      <canvas class="minimap hidden" data-tutorial-target="minimap" width="200" height="260" role="img" aria-label="Level minimap, Main Realm, north up"></canvas>
      <div class="stabilized hidden"><h1>EXIT PORTAL UNLOCKED</h1><p>FIND THE EXIT</p></div>
      <div class="exit-locked-notice hidden" role="status" aria-live="assertive"><strong>EXIT PLATE LOCKED</strong><span>CLEANSE ALL FIVE ANCIENT TREES</span></div>
      <div class="death-state hidden" role="status" aria-live="assertive"><div class="death-state-panel"><strong class="death-state-primary"></strong><span class="death-state-secondary"></span><b class="death-state-status"></b><small class="death-state-support"></small></div></div>
      <div class="completion hidden" role="dialog" aria-modal="true" aria-labelledby="pdcr-title">
        <section class="pdcr-panel">
          <p class="pdcr-kicker">MISSION COMPLETE</p>
          <h1 id="pdcr-title">POST-DIMENSIONAL COMBAT REPORT</h1>
          <p class="pdcr-code">PDCR</p>
          <div class="pdcr-stats">
            ${pdcrRow("DIFFICULTY", "difficulty")}
            ${pdcrRow("TOTAL RUN TIME", "elapsed")}
            ${pdcrRow("ENEMIES DEFEATED", "kills")}
            ${pdcrRow("ANCIENT TREES CLEANSED", "trees")}
            ${pdcrRow("REALM SHIFTS", "shifts")}
            ${pdcrRow("PLAYER DEATHS / RESPAWNS", "deaths")}
            ${pdcrRow("DAMAGE TAKEN", "damage")}
            ${pdcrRow("LONGEST KILL STREAK", "streak")}
            ${pdcrRow("FINAL REALM", "realm")}
            ${pdcrRow("MISSION RESULT", "result")}
          </div>
          <button class="restart-run" type="button">RESTART RUN</button>
        </section>
      </div>
      <div class="ability-bar" aria-label="Abilities">
        ${abilityMarkup("1", "Paracausal Sight", "◉", "Reveal active cores on a nearby cleared Torn Realm tree.", false, true)}
        ${abilityMarkup("2", "Destructive Force", "✧", "Empower crystal cleansing for a short duration.", false, true)}
        ${abilityMarkup("Q", "Arc Slash", "✦", "Launch a wide glowing-blue travelling slash. Each kill restores 2 health.")}
        ${abilityMarkup("W", "Blink", "◎", "Press W to teleport directly toward the cursor. Hover here to preview range.")}
        ${abilityMarkup("E", "Repulsor Emission", "◉", "Channel for three seconds to emit six pulses. Moving interrupts; the final pulse damages. 35-second cooldown.")}
        ${abilityMarkup("R", "Chain Execution", "◆", "Press R to automatically execute a random enemy in range, then chain nearby enemies. Each kill restores 4 health.")}
      </div><div class="channel-bar hidden" role="status" aria-live="polite"><div class="channel-label"><span>CHANNELING — REPULSOR EMISSION</span><strong>3.0s</strong></div><div class="channel-track"><div class="channel-fill"></div></div></div><div class="ability-tooltip" role="status" aria-live="polite"></div>
      <div class="tutorial-layer hidden" role="dialog" aria-modal="true" aria-labelledby="tutorial-title" aria-describedby="tutorial-body">
        <div class="tutorial-shade tutorial-shade-top"></div>
        <div class="tutorial-shade tutorial-shade-left"></div>
        <div class="tutorial-shade tutorial-shade-right"></div>
        <div class="tutorial-shade tutorial-shade-bottom"></div>
        <div class="tutorial-input-catcher" aria-hidden="true"></div>
        <div class="tutorial-spotlight-outline" aria-hidden="true"></div>
        <section class="tutorial-card">
          <span class="tutorial-counter" aria-live="polite">1 / 1</span>
          <h2 id="tutorial-title"></h2>
          <p id="tutorial-body"></p>
          <div class="tutorial-actions">
            <button class="tutorial-next" type="button">NEXT</button>
            <button class="tutorial-skip" type="button">SKIP ALL TUTORIALS</button>
          </div>
        </section>
      </div>`;
    this.realmLabel = this.require(".realm-name"); this.prompt = this.require(".prompt"); this.debug = this.require(".debug"); this.message = this.require(".message"); this.health = this.require(".health strong"); this.healthFill = this.require(".health-fill"); this.healthVignette = this.require(".health-vignette"); this.killStreak = this.require(".kill-streak"); this.killStreakCount = this.require(".kill-streak-count"); this.killStreakTimer = this.require(".kill-streak-timer"); this.killStreakFill = this.require(".kill-streak-fill"); this.killCallout = this.require(".kill-callout"); this.killCalloutText = this.require(".kill-callout-text"); this.killCalloutCount = this.require(".kill-callout-count"); this.shift = this.require(".shift"); this.blinkFx = this.require(".blink-screen-fx"); this.channelBar = this.require(".channel-bar"); this.channelFill = this.require(".channel-fill"); this.channelTime = this.require(".channel-label strong"); this.collapse = this.require(".realm-collapse"); this.tornTimer = this.require(".torn-timer"); this.tornTimerValue = this.require(".torn-timer strong"); this.difficultySelection = this.require(".difficulty-selection"); this.loading = this.require(".loading"); this.loadingFill = this.require(".loading-fill"); this.loadingTip = this.require(".loading-tip"); this.objective = this.require(".objective"); this.stabilized = this.require(".stabilized"); this.exitLockedNotice = this.require(".exit-locked-notice"); this.deathState = this.require(".death-state"); this.completion = this.require(".completion"); this.restartRunButton = this.require(".restart-run") as HTMLButtonElement; this.abilityTooltip = this.require(".ability-tooltip");
    this.gameCanvas = document.getElementById("game-canvas");
    this.objectiveContent = this.require(".objective-content");
    this.objectiveToggle = this.require(".objective-toggle") as HTMLButtonElement;
    this.objectiveToggle.addEventListener("click", this.onObjectiveToggle);
    this.restartRunButton.addEventListener("click", this.onRestartRun);
    this.minimapCanvas = this.require(".minimap") as HTMLCanvasElement;
    this.tutorialUi = {
      layer: this.require(".tutorial-layer"),
      panels: {
        top: this.require(".tutorial-shade-top"),
        left: this.require(".tutorial-shade-left"),
        right: this.require(".tutorial-shade-right"),
        bottom: this.require(".tutorial-shade-bottom"),
      },
      outline: this.require(".tutorial-spotlight-outline"),
      card: this.require(".tutorial-card"),
      title: this.require("#tutorial-title"),
      body: this.require("#tutorial-body"),
      counter: this.require(".tutorial-counter"),
      nextButton: this.require(".tutorial-next") as HTMLButtonElement,
      skipButton: this.require(".tutorial-skip") as HTMLButtonElement,
    };
    for (const slot of this.root.querySelectorAll<HTMLElement>(".ability")) {
      const key = slot.dataset.key;
      if (!key) continue;
      this.abilitySlots.set(key, slot);
      const showTooltip = () => this.showAbilityTooltip(slot.dataset.description ?? "");
      const hideTooltip = () => this.hideAbilityTooltip();
      slot.addEventListener("pointerenter", showTooltip);
      slot.addEventListener("pointerleave", hideTooltip);
      this.abilityTooltipCleanups.push(() => {
        slot.removeEventListener("pointerenter", showTooltip);
        slot.removeEventListener("pointerleave", hideTooltip);
      });
    }
    this.setTreeObjective(0, 5);
    this.setAbilityHud("1", "ready", 0, 0);
    this.setAbilityHud("2", "ready", 0, 0);
    this.setAbilityHud("Q", "ready", 0, 0);
    this.setAbilityHud("W", "ready", 0, 0);
    this.setAbilityHud("E", "ready", 0, 0);
    this.setAbilityHud("R", "ready", 0, 0);
  }
  chooseDifficulty() {
    this.loading.classList.add("hidden");
    this.difficultySelection.classList.remove("hidden");
    return new Promise<DifficultyId>((resolve) => {
      const buttons = [...this.difficultySelection.querySelectorAll<HTMLButtonElement>("[data-difficulty]")];
      const onClick = (event: Event) => {
        const button = event.currentTarget as HTMLButtonElement;
        const difficulty = button.dataset.difficulty;
        if (difficulty !== "EASY" && difficulty !== "HARD") return;
        this.difficultyCleanup?.();
        this.difficultySelection.classList.add("hidden");
        this.loading.classList.remove("hidden");
        this.startLoadingTips();
        resolve(difficulty);
      };
      this.difficultyCleanup?.();
      this.difficultyCleanup = () => {
        for (const button of buttons) button.removeEventListener("click", onClick);
        this.difficultyCleanup = null;
      };
      for (const button of buttons) button.addEventListener("click", onClick);
      buttons[0]?.focus({ preventScroll: true });
    });
  }
  skipDifficultySelection() { this.difficultySelection.classList.add("hidden"); }
  getTutorialUi() { return this.tutorialUi; }
  getTutorialTarget(id: string) {
    if (id.startsWith("ability-")) {
      return this.abilitySlots.get(id.slice("ability-".length)) ?? null;
    }
    if (id === "exit-objective") return this.objective.classList.contains("exit-objective") ? this.objective : null;
    return this.root.querySelector<HTMLElement>(`[data-tutorial-target="${id}"]`);
  }
  setTutorialActive(active: boolean) {
    this.tutorialActive = active;
    if (active) this.hideAbilityTooltip();
    this.root.classList.toggle("tutorial-active", active);
  }
  setLoadingProgress(percent: number) {
    const clamped = Math.max(0, Math.min(100, Math.floor(percent)));
    this.loadingFill.style.width = `${clamped}%`;
    this.loading.classList.remove("hidden", "error");
    this.startLoadingTips();
  }
  startLoadingTips() {
    if (this.loadingTipTimer) return;
    this.loadingTip.textContent = LOADING_TIPS[this.loadingTipIndex];
    this.loadingTipTimer = window.setInterval(this.rotateLoadingTip, LOADING_TIP_INTERVAL_MS);
  }
  stopLoadingTips() {
    window.clearInterval(this.loadingTipTimer);
    window.clearTimeout(this.loadingTipTransitionTimer);
    this.loadingTipTimer = 0;
    this.loadingTipTransitionTimer = 0;
    this.loadingTip.classList.remove("changing");
  }
  hideLoading() {
    this.stopLoadingTips();
    // Startup is a full-screen singleton. Clearing every loading overlay also
    // handles a stale UI reference after a development hot reload.
    document.querySelectorAll<HTMLElement>(".loading").forEach((element) => element.classList.add("hidden"));
  }
  showLoadError(text: string) { this.stopLoadingTips(); this.loading.textContent = text; this.loading.classList.add("error"); this.loading.classList.remove("hidden"); }
  setObjective(text: string) {
    this.objective.classList.remove("tree-objective", "exit-objective");
    this.objectiveContent.textContent = text;
  }
  setTreeObjective(cleansed: number, total: number) {
    const complete = Math.max(0, Math.min(total, cleansed));
    const boxes = Array.from({ length: total }, (_, index) => (
      `<span class="objective-tree ${index < complete ? "cleansed" : "uncleansed"}" aria-label="Ancient Tree ${index + 1}: ${index < complete ? "cleansed" : "uncleansed"}"></span>`
    )).join("");
    this.objective.classList.remove("exit-objective");
    this.objective.classList.add("tree-objective");
    this.objectiveContent.innerHTML = `<span class="objective-title">OBJECTIVE: CLEANSE THE FIVE ANCIENT TREES</span><span class="objective-trees" aria-label="${complete} of ${total} Ancient Trees cleansed">${boxes}</span>`;
  }
  setExitObjective() {
    this.objective.classList.remove("tree-objective");
    this.objective.classList.add("exit-objective");
    this.objectiveContent.textContent = "OBJECTIVE: FIND THE EXIT";
  }
  setRealm(realm: RealmName) { this.realmLabel.textContent = `${realm} REALM`; this.realmLabel.style.borderColor = realm === "MAIN" ? "#91ad82aa" : "#e98cffaa"; }
  setPrompt(show: boolean, splitCooldownRemainingMs = 0) {
    const recharging = splitCooldownRemainingMs > 0;
    this.prompt.classList.toggle("visible", show);
    this.prompt.classList.toggle("recharging", recharging);
    this.prompt.innerHTML = recharging
      ? `REALM SHIFT RECHARGING — <strong>${seconds(splitCooldownRemainingMs)}</strong>`
      : "PRESS F TO SHIFT REALM";
  }

  setGroundSlamChannel(show: boolean, progress = 0, remainingSeconds = 0) {
    this.channelBar.classList.toggle("hidden", !show);
    this.channelFill.style.width = `${Math.max(0, Math.min(1, progress)) * 100}%`;
    this.channelTime.textContent = `${Math.max(0, remainingSeconds).toFixed(1)}s`;
  }
  setHealth(value: number, maximum = 100) {
    const safeMaximum = Math.max(1, maximum);
    const safeValue = Math.max(0, Math.min(safeMaximum, value));
    const ratio = safeValue / safeMaximum;
    const hue = Math.round(ratio * 120);
    const danger = Math.pow(1 - ratio, 1.45) * .72;
    this.health.textContent = `${Math.ceil(safeValue)}`;
    this.healthFill.style.width = `${ratio * 100}%`;
    this.healthFill.style.background = `linear-gradient(90deg, hsl(${hue} 76% 39%), hsl(${Math.min(120, hue + 12)} 82% 57%))`;
    this.healthFill.style.boxShadow = `0 0 14px hsl(${hue} 88% 52% / .66)`;
    this.healthVignette.style.setProperty("--health-danger-opacity", danger.toFixed(3));
  }
  setKillStreak(kills: number, remainingMs: number, maximumMs: number, visualTier: number, callout: string, burst: boolean) {
    const safeKills = Math.max(1, Math.floor(kills));
    const safeMaximum = Math.max(1, maximumMs);
    const safeRemaining = Math.max(0, Math.min(safeMaximum, remainingMs));
    const safeTier = Math.max(0, Math.min(10, Math.floor(visualTier)));
    this.killStreak.classList.remove("hidden");
    this.killStreak.dataset.tier = String(safeTier);
    this.killStreakCount.textContent = String(safeKills);
    this.killStreakTimer.textContent = `${(safeRemaining / 1000).toFixed(1)}s`;
    this.killStreakFill.style.width = `${safeRemaining / safeMaximum * 100}%`;
    if (!burst) return;
    window.clearTimeout(this.killStreakBurstTimer);
    this.killCalloutText.textContent = callout;
    this.killCalloutCount.textContent = `STREAK ×${safeKills}`;
    this.killCallout.classList.remove("hidden", "visible");
    void this.killCallout.offsetWidth;
    this.killCallout.classList.add("visible");
    this.killStreakBurstTimer = window.setTimeout(() => {
      this.killCallout.classList.remove("visible");
      this.killCallout.classList.add("hidden");
      this.killStreakBurstTimer = 0;
    }, 1_350);
  }
  clearKillStreak() {
    window.clearTimeout(this.killStreakBurstTimer);
    this.killStreakBurstTimer = 0;
    this.killStreak.classList.add("hidden");
    this.killStreakFill.style.width = "0%";
    this.killCallout.classList.remove("visible");
    this.killCallout.classList.add("hidden");
  }
  playDamageEffect() {
    window.clearTimeout(this.damageFxTimer);
    this.healthVignette.classList.remove("damage-hit");
    this.gameCanvas?.classList.remove("damage-shake");
    void this.healthVignette.offsetWidth;
    this.healthVignette.classList.add("damage-hit");
    this.gameCanvas?.classList.add("damage-shake");
    this.damageFxTimer = window.setTimeout(() => {
      this.healthVignette.classList.remove("damage-hit");
      this.gameCanvas?.classList.remove("damage-shake");
      this.damageFxTimer = 0;
    }, 340);
  }
  toggleDebug() { this.debug.classList.toggle("hidden"); }
  setDebug(text: string) { this.debug.textContent = text; }
  showMessage(text: string, durationMs = 1000, priority = 0) {
    const now = performance.now();
    if (now < this.messagePriorityEndsAt && priority < this.messagePriority) return false;
    window.clearTimeout(this.messageTimer);
    this.message.textContent = text;
    this.message.classList.toggle("recharging", /recharging/i.test(text));
    this.message.classList.add("visible");
    this.messagePriority = priority;
    this.messagePriorityEndsAt = now + durationMs;
    this.messageTimer = window.setTimeout(() => {
      this.message.classList.remove("visible");
      this.message.classList.remove("recharging");
      this.messageTimer = 0;
      this.messagePriority = 0;
      this.messagePriorityEndsAt = 0;
    }, durationMs);
    return true;
  }
  flashAbility(key: string) {
    const slot = this.root.querySelector<HTMLElement>(`.ability[data-key="${key}"]`);
    if (!slot) return;
    window.clearTimeout(this.abilityFlashTimers.get(key));
    slot.classList.add("flash");
    const timer = window.setTimeout(() => {
      slot.classList.remove("flash");
      this.abilityFlashTimers.delete(key);
    }, 180);
    this.abilityFlashTimers.set(key, timer);
  }
  onAbilityHover(key: string, listener: (hovered: boolean) => void) {
    const slot = this.abilitySlots.get(key);
    if (!slot) return () => {};
    const onEnter = () => listener(true);
    const onLeave = () => listener(false);
    slot.addEventListener("pointerenter", onEnter);
    slot.addEventListener("pointerleave", onLeave);
    return () => {
      slot.removeEventListener("pointerenter", onEnter);
      slot.removeEventListener("pointerleave", onLeave);
    };
  }
  setAbilityHud(
    key: string,
    mode: AbilityHudMode,
    remainingSeconds: number,
    totalSeconds: number,
    durationSeconds: number | null = null,
    display: AbilityHudDisplay = {},
  ) {
    const slot = this.abilitySlots.get(key);
    if (!slot) return;
    const roundedRemaining = Math.max(0, remainingSeconds);
    const signature = `${mode}:${roundedRemaining.toFixed(1)}:${totalSeconds.toFixed(1)}:${durationSeconds?.toFixed(1) ?? "-"}:${display.statusText ?? "-"}:${display.durationText ?? "-"}`;
    if (this.abilityRenderSignatures.get(key) === signature) return;
    this.abilityRenderSignatures.set(key, signature);
    slot.classList.toggle("active", mode === "active");
    slot.classList.toggle("cooldown", mode === "cooldown");
    slot.classList.toggle("disabled", mode === "disabled");
    slot.dataset.state = mode;
    const status = slot.querySelector<HTMLElement>(".ability-status");
    const cooldown = slot.querySelector<HTMLElement>(".cooldown-value");
    const duration = slot.querySelector<HTMLElement>(".ability-duration");
    const lock = slot.querySelector<HTMLElement>(".ability-lock");
    lock?.classList.toggle("hidden", mode !== "disabled");
    if (lock && mode === "disabled") lock.textContent = `🔒 ${display.statusText ?? "LOCKED"}`;
    if (status) status.textContent = mode === "disabled"
      ? "LOCKED"
      : display.statusText ?? (mode === "active"
        ? (key === "W" ? "TARGETING" : "ACTIVE")
        : mode === "cooldown" ? "RECHARGING" : "READY");
    if (cooldown) cooldown.textContent = mode === "cooldown" ? `${roundedRemaining.toFixed(1)}s` : "";
    const ratio = totalSeconds > 0 ? Math.max(0, Math.min(1, roundedRemaining / totalSeconds)) : 0;
    slot.style.setProperty("--cooldown-progress", `${ratio * 100}%`);
    if (duration) {
      const durationText = display.durationText === undefined
        ? durationSeconds === null ? "" : `${durationSeconds.toFixed(1)}s`
        : display.durationText ?? "";
      duration.textContent = durationText;
      duration.classList.toggle("visible", durationText.length > 0);
    }
  }
  playShiftEffect() {
    window.clearTimeout(this.shiftTimer);
    this.shift.classList.remove("active");
    void this.shift.offsetWidth;
    this.shift.classList.add("active");
    this.shiftTimer = window.setTimeout(() => {
      this.shift.classList.remove("active");
      this.shiftTimer = 0;
    }, 680);
  }
  playBlinkEffect() {
    window.clearTimeout(this.blinkFxTimer);
    this.blinkFx.classList.remove("active");
    void this.blinkFx.offsetWidth;
    this.blinkFx.classList.add("active");
    this.blinkFxTimer = window.setTimeout(() => {
      this.blinkFx.classList.remove("active");
      this.blinkFxTimer = 0;
    }, 460);
  }
  setTornTimer(remainingMs: number | null) {
    const visible = remainingMs !== null;
    const remaining = Math.max(0, remainingMs ?? 0);
    this.tornTimer.classList.toggle("hidden", !visible);
    this.tornTimer.classList.toggle("urgent", visible && remaining <= 10_000);
    this.tornTimer.classList.toggle("critical", visible && remaining <= 5_000);
    this.tornTimerValue.textContent = visible ? clockTime(remaining) : "01:00";
  }
  playRealmCollapseEffect(durationMs = 950) {
    window.clearTimeout(this.collapseTimer);
    this.setTornTimer(null);
    this.collapse.classList.remove("hidden", "active");
    void this.collapse.offsetWidth;
    this.collapse.classList.add("active");
    this.collapseTimer = window.setTimeout(() => {
      this.collapse.classList.remove("active");
      this.collapse.classList.add("hidden");
      this.collapseTimer = 0;
    }, durationMs);
  }
  containsScreenPoint(x: number, y: number) {
    const selectors = [
      ".loading:not(.hidden)",
      ".difficulty-selection:not(.hidden)",
      ".realm-name",
      ".objective",
      ".health",
      ".kill-streak:not(.hidden)",
      ".prompt.visible",
      ".torn-timer:not(.hidden)",
      ".debug:not(.hidden)",
      ".message.visible",
      ".realm-collapse:not(.hidden)",
      ".stabilized:not(.hidden)",
      ".completion:not(.hidden)",
      ".ability-bar",
      ".minimap:not(.hidden)",
    ];
    return selectors.some((selector) => {
      const element = this.root.querySelector<HTMLElement>(selector);
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    });
  }
  showForestStabilized() {
    window.clearTimeout(this.stabilizedTimer);
    this.stabilized.classList.remove("hidden");
    this.stabilizedTimer = window.setTimeout(() => {
      this.stabilized.classList.add("hidden");
      this.stabilizedTimer = 0;
    }, 2_000);
  }
  showInactiveExitNotice() {
    window.clearTimeout(this.exitLockedTimer);
    this.exitLockedNotice.classList.remove("hidden");
    void this.exitLockedNotice.offsetWidth;
    this.exitLockedNotice.classList.add("visible");
    this.exitLockedTimer = window.setTimeout(() => {
      this.exitLockedNotice.classList.remove("visible");
      this.exitLockedTimer = window.setTimeout(() => {
        this.exitLockedNotice.classList.add("hidden");
        this.exitLockedTimer = 0;
      }, 220);
    }, 1_650);
  }
  hideInactiveExitNotice() {
    window.clearTimeout(this.exitLockedTimer);
    this.exitLockedTimer = 0;
    this.exitLockedNotice.classList.remove("visible");
    this.exitLockedNotice.classList.add("hidden");
  }
  showDeathState(state: DeathState) {
    const hard = state.mode === "HARD";
    this.deathState.classList.toggle("hard", hard);
    this.deathState.classList.toggle("easy", !hard);
    this.deathState.querySelector<HTMLElement>(".death-state-primary")!.textContent = hard
      ? "MISSION FAILED"
      : state.cause === "PIT" ? "LOST TO THE ABYSS" : "YOU HAVE FALLEN";
    this.deathState.querySelector<HTMLElement>(".death-state-secondary")!.textContent = hard
      ? "RUN COMPROMISED"
      : "RETURNING TO THE MAIN SPAWN";
    this.deathState.querySelector<HTMLElement>(".death-state-status")!.textContent = hard
      ? "RESTARTING FROM THE BEGINNING"
      : "PROGRESS PRESERVED";
    this.deathState.querySelector<HTMLElement>(".death-state-support")!.textContent = hard
      ? state.cause === "PIT" ? "CAUSE: FELL INTO THE ABYSS — NO PROGRESS WILL BE RETAINED" : "NO PROGRESS WILL BE RETAINED"
      : "CLEANSED TREES, DISCOVERED TERRITORY AND OBJECTIVE PROGRESS REMAIN";
    this.deathState.classList.remove("hidden");
  }
  hideDeathState() {
    this.deathState.classList.add("hidden");
    this.deathState.classList.remove("easy", "hard");
  }
  showPostDimensionalCombatReport(summary: RunSummary, onRestart: () => void) {
    this.clearOwnedTimers();
    this.hideTransientEffects();
    this.hideDeathState();
    this.hideInactiveExitNotice();
    this.setPrompt(false);
    this.setTornTimer(null);
    this.setPdcrValue("difficulty", summary.difficulty);
    this.setPdcrValue("elapsed", formatElapsed(summary.elapsedMs));
    this.setPdcrValue("kills", String(summary.enemiesDefeated));
    this.setPdcrValue("trees", `${summary.treesCleansed} / 5`);
    this.setPdcrValue("shifts", String(summary.realmShifts));
    this.setPdcrValue("deaths", String(summary.deaths));
    this.setPdcrValue("damage", String(Math.round(summary.damageTaken)));
    this.setPdcrValue("streak", String(summary.longestKillStreak));
    this.setPdcrValue("realm", summary.finalRealm);
    this.setPdcrValue("result", "FOREST STABILIZED");
    this.restartRunAction = onRestart;
    this.completion.classList.remove("hidden");
  }
  dispose() {
    this.objectiveToggle.removeEventListener("click", this.onObjectiveToggle);
    this.restartRunButton.removeEventListener("click", this.onRestartRun);
    this.restartRunAction = null;
    this.difficultyCleanup?.();
    for (const cleanup of this.abilityTooltipCleanups.splice(0)) cleanup();
    this.clearOwnedTimers();
    this.hideTransientEffects();
    this.setPrompt(false);
    this.setTornTimer(null);
    this.hideDeathState();
    this.hideInactiveExitNotice();
  }
  private clearOwnedTimers() {
    this.stopLoadingTips();
    window.clearTimeout(this.messageTimer);
    window.clearTimeout(this.stabilizedTimer);
    window.clearTimeout(this.exitLockedTimer);
    window.clearTimeout(this.shiftTimer);
    window.clearTimeout(this.blinkFxTimer);
    window.clearTimeout(this.damageFxTimer);
    window.clearTimeout(this.killStreakBurstTimer);
    window.clearTimeout(this.collapseTimer);
    for (const timer of this.abilityFlashTimers.values()) window.clearTimeout(timer);
    this.abilityFlashTimers.clear();
    this.abilityRenderSignatures.clear();
    this.messageTimer = 0;
    this.messagePriority = 0;
    this.messagePriorityEndsAt = 0;
    this.stabilizedTimer = 0;
    this.exitLockedTimer = 0;
    this.shiftTimer = 0;
    this.blinkFxTimer = 0;
    this.damageFxTimer = 0;
    this.killStreakBurstTimer = 0;
    this.collapseTimer = 0;
  }
  private readonly rotateLoadingTip = () => {
    const showNext = () => {
      this.loadingTipIndex = (this.loadingTipIndex + 1) % LOADING_TIPS.length;
      this.loadingTip.textContent = LOADING_TIPS[this.loadingTipIndex];
      this.loadingTip.classList.remove("changing");
      this.loadingTipTransitionTimer = 0;
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      showNext();
      return;
    }
    this.loadingTip.classList.add("changing");
    window.clearTimeout(this.loadingTipTransitionTimer);
    this.loadingTipTransitionTimer = window.setTimeout(showNext, LOADING_TIP_FADE_MS);
  };
  private hideTransientEffects() {
    this.message.classList.remove("visible");
    this.message.classList.remove("recharging");
    this.stabilized.classList.add("hidden");
    this.exitLockedNotice.classList.remove("visible");
    this.exitLockedNotice.classList.add("hidden");
    this.shift.classList.remove("active");
    this.blinkFx.classList.remove("active");
    this.healthVignette.classList.remove("damage-hit");
    this.clearKillStreak();
    this.gameCanvas?.classList.remove("damage-shake");
    this.setGroundSlamChannel(false);
    this.collapse.classList.remove("active");
    this.collapse.classList.add("hidden");
    for (const slot of this.root.querySelectorAll<HTMLElement>(".ability.flash")) slot.classList.remove("flash");
  }
  private showAbilityTooltip(text: string) {
    if (!text || this.tutorialActive) return;
    this.abilityTooltip.textContent = text;
    this.abilityTooltip.classList.add("visible");
  }
  private hideAbilityTooltip() {
    this.abilityTooltip.classList.remove("visible");
  }
  private setPdcrValue(key: string, value: string) {
    const element = this.completion.querySelector<HTMLElement>(`[data-pdcr="${key}"]`);
    if (!element) throw new Error(`Missing PDCR field ${key}`);
    element.textContent = value;
  }
  private readonly onRestartRun = () => this.restartRunAction?.();
  private readonly onObjectiveToggle = () => {
    this.objectiveCollapsed = !this.objectiveCollapsed;
    this.objective.classList.toggle("collapsed", this.objectiveCollapsed);
    this.objectiveToggle.setAttribute("aria-expanded", String(!this.objectiveCollapsed));
    this.objectiveToggle.setAttribute("aria-label", this.objectiveCollapsed ? "Expand objective panel" : "Collapse objective panel");
    this.objectiveToggle.innerHTML = this.objectiveCollapsed
      ? '<span aria-hidden="true">&#9654;</span>'
      : '<span aria-hidden="true">&#9664;</span>';
  };
  private require(selector: string) { const element = this.root.querySelector<HTMLElement>(selector); if (!element) throw new Error(`Missing UI element ${selector}`); return element; }
}

function abilityMarkup(key: string, label: string, icon: string, tooltip: string, disabled = false, circular = false) {
  return `<div class="ability${circular ? " tree-ability" : ""}${disabled ? " disabled" : ""}" data-key="${key}" data-description="${tooltip}" title="${tooltip}" aria-label="${key} — ${label}. ${tooltip}">
    <div class="ability-top"><span class="key">${key}</span><span class="ability-status">${disabled ? "LOCKED" : "READY"}</span></div>
    <span class="ability-icon" aria-hidden="true">${icon}</span>
    <span class="label">${label}</span>
    <span class="ability-duration"></span>
    <span class="cooldown-shade"><strong class="cooldown-value"></strong></span>
    ${circular ? '<span class="ability-lock hidden" aria-hidden="true">🔒 LOCKED IN CURRENT REALM</span>' : ""}
  </div>`;
}

function pdcrRow(label: string, key: string) {
  return `<div class="pdcr-row"><span>${label}</span><strong data-pdcr="${key}">—</strong></div>`;
}

function formatElapsed(elapsedMs: number) {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function difficultyMarkup(id: DifficultyId) {
  const difficulty = DIFFICULTY_SETTINGS[id];
  return `<button class="difficulty-option difficulty-${id.toLowerCase()}" type="button" data-difficulty="${id}">
    ${id === "EASY" ? '<span class="difficulty-recommended">RECOMMENDED</span>' : ""}
    <strong>${difficulty.label}</strong>
    <span>${difficulty.description}</span>
  </button>`;
}

function seconds(milliseconds: number) {
  return `${(Math.ceil(Math.max(0, milliseconds) / 100) / 10).toFixed(1)}s`;
}

function clockTime(milliseconds: number) {
  const totalSeconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const secondsPart = totalSeconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${secondsPart.toString().padStart(2, "0")}`;
}
