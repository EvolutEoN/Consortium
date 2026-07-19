import type { RealmName } from "./RealmManager";

export type AbilityHudMode = "ready" | "active" | "cooldown" | "disabled";

export class UIManager {
  private readonly realmLabel: HTMLElement;
  private readonly prompt: HTMLElement;
  private readonly debug: HTMLElement;
  private readonly message: HTMLElement;
  private readonly health: HTMLElement;
  private readonly shift: HTMLElement;
  private readonly blinkFx: HTMLElement;
  private readonly timeShiftFx: HTMLElement;
  private readonly collapse: HTMLElement;
  private readonly tornTimer: HTMLElement;
  private readonly tornTimerValue: HTMLElement;
  private readonly scanStatus: HTMLElement;
  private readonly cleanseStatus: HTMLElement;
  private readonly loading: HTMLElement;
  private readonly loadingMessage: HTMLElement;
  private readonly loadingPercent: HTMLElement;
  private readonly loadingFill: HTMLElement;
  private readonly objective: HTMLElement;
  private readonly stabilized: HTMLElement;
  private readonly completion: HTMLElement;
  readonly minimapCanvas: HTMLCanvasElement;
  private messageTimer = 0;
  private stabilizedTimer = 0;
  private shiftTimer = 0;
  private blinkFxTimer = 0;
  private collapseTimer = 0;
  private readonly abilityFlashTimers = new Map<string, number>();
  private readonly abilitySlots = new Map<string, HTMLElement>();
  private readonly abilityRenderSignatures = new Map<string, string>();

  constructor(private readonly root: HTMLElement) {
    this.root.innerHTML = `
      <div class="loading" aria-live="polite"><div class="loading-card"><div class="loading-title">CONSORTIUM</div><div class="loading-message">Preparing game startup...</div><div class="loading-track"><div class="loading-fill"></div></div><div class="loading-percent">0%</div></div></div>
      <div class="shift"></div><div class="ability-screen-fx blink-screen-fx"></div><div class="ability-screen-fx time-shift-screen-fx"></div><div class="realm-collapse hidden"><span>TORN REALM COLLAPSE</span></div><div class="realm-name">MAIN REALM</div><div class="message"></div>
      <div class="objective">OBJECTIVE: CLEANSE THE FIVE ANCIENT TREES</div>
      <div class="health">HEALTH <span>100</span></div><div class="prompt">Press <b>F</b> to Shift Realm</div>
      <div class="torn-timer hidden"><span>REALM COLLAPSE</span><strong>00:30</strong></div>
      <div class="royal-arts"><div><b>1</b><span>— SCAN</span><span class="royal-status" data-art="scan">READY</span></div><div><b>2</b><span>— CLEANSE CHARGE</span><span class="royal-status" data-art="cleanse">READY</span></div><div class="locked"><b>3</b><span>— LOCKED</span></div></div>
      <div class="debug hidden"></div>
      <canvas class="minimap hidden" width="200" height="260" role="img" aria-label="Level minimap, Main Realm, north up"></canvas>
      <div class="stabilized hidden"><h1>FOREST STABILIZED</h1><p>THE EXIT PLATE IS NOW ACTIVE</p></div>
      <div class="completion hidden"><h1>LEVEL COMPLETE</h1><p>THE EXIT HAS BEEN REACHED</p></div>
      <div class="ability-bar" aria-label="Abilities">
        ${abilityMarkup("Q", "Damage", "✦", "Available after combat integration.", true)}
        ${abilityMarkup("W", "Blink", "◎", "Teleport to a visible location within range.")}
        ${abilityMarkup("E", "Time Shift", "↶", "Hold to rewind your position by up to five seconds.")}
        ${abilityMarkup("R", "Ultimate", "◆", "Available after combat integration.", true)}
      </div>`;
    this.realmLabel = this.require(".realm-name"); this.prompt = this.require(".prompt"); this.debug = this.require(".debug"); this.message = this.require(".message"); this.health = this.require(".health span"); this.shift = this.require(".shift"); this.blinkFx = this.require(".blink-screen-fx"); this.timeShiftFx = this.require(".time-shift-screen-fx"); this.collapse = this.require(".realm-collapse"); this.tornTimer = this.require(".torn-timer"); this.tornTimerValue = this.require(".torn-timer strong"); this.scanStatus = this.require('[data-art="scan"]'); this.cleanseStatus = this.require('[data-art="cleanse"]'); this.loading = this.require(".loading"); this.loadingMessage = this.require(".loading-message"); this.loadingPercent = this.require(".loading-percent"); this.loadingFill = this.require(".loading-fill"); this.objective = this.require(".objective"); this.stabilized = this.require(".stabilized"); this.completion = this.require(".completion");
    this.minimapCanvas = this.require(".minimap") as HTMLCanvasElement;
    for (const slot of this.root.querySelectorAll<HTMLElement>(".ability")) {
      const key = slot.dataset.key;
      if (key) this.abilitySlots.set(key, slot);
    }
    this.setAbilityHud("Q", "disabled", 0, 0);
    this.setAbilityHud("W", "ready", 0, 0);
    this.setAbilityHud("E", "ready", 0, 0);
    this.setAbilityHud("R", "disabled", 0, 0);
  }
  setLoading(text: string) { this.setLoadingProgress(0, text); }
  setLoadingProgress(percent: number, text: string) {
    const clamped = Math.max(0, Math.min(100, Math.floor(percent)));
    this.loadingMessage.textContent = text;
    this.loadingPercent.textContent = `${clamped}%`;
    this.loadingFill.style.width = `${clamped}%`;
    this.loading.classList.remove("hidden", "error");
  }
  hideLoading() {
    // Startup is a full-screen singleton. Clearing every loading overlay also
    // handles a stale UI reference after a development hot reload.
    document.querySelectorAll<HTMLElement>(".loading").forEach((element) => element.classList.add("hidden"));
  }
  showLoadError(text: string) { this.loading.textContent = text; this.loading.classList.add("error"); this.loading.classList.remove("hidden"); }
  setObjective(text: string) { this.objective.textContent = text; }
  setRealm(realm: RealmName) { this.realmLabel.textContent = `${realm} REALM`; this.realmLabel.style.borderColor = realm === "MAIN" ? "#91ad82aa" : "#e98cffaa"; }
  setPrompt(show: boolean, splitCooldownRemainingMs = 0) {
    const recharging = splitCooldownRemainingMs > 0;
    this.prompt.classList.toggle("visible", show);
    this.prompt.classList.toggle("recharging", recharging);
    this.prompt.innerHTML = recharging
      ? `REALM SHIFT RECHARGING — <strong>${seconds(splitCooldownRemainingMs)}</strong>`
      : "SHIFT READY";
  }
  setHealth(value: number) { this.health.textContent = `${Math.ceil(value)}`; }
  toggleDebug() { this.debug.classList.toggle("hidden"); }
  setDebug(text: string) { this.debug.textContent = text; }
  showMessage(text: string, durationMs = 1000) {
    window.clearTimeout(this.messageTimer);
    this.message.textContent = text;
    this.message.classList.add("visible");
    this.messageTimer = window.setTimeout(() => {
      this.message.classList.remove("visible");
      this.messageTimer = 0;
    }, durationMs);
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
  setAbilityHud(key: string, mode: AbilityHudMode, remainingSeconds: number, totalSeconds: number, durationSeconds: number | null = null) {
    const slot = this.abilitySlots.get(key);
    if (!slot) return;
    const roundedRemaining = Math.max(0, remainingSeconds);
    const signature = `${mode}:${roundedRemaining.toFixed(1)}:${durationSeconds?.toFixed(1) ?? "-"}`;
    if (this.abilityRenderSignatures.get(key) === signature) return;
    this.abilityRenderSignatures.set(key, signature);
    slot.classList.toggle("active", mode === "active");
    slot.classList.toggle("cooldown", mode === "cooldown");
    slot.classList.toggle("disabled", mode === "disabled");
    slot.dataset.state = mode;
    const status = slot.querySelector<HTMLElement>(".ability-status");
    const cooldown = slot.querySelector<HTMLElement>(".cooldown-value");
    const duration = slot.querySelector<HTMLElement>(".ability-duration");
    if (status) status.textContent = mode === "disabled"
      ? "LOCKED"
      : mode === "active"
        ? (key === "W" ? "TARGETING" : "REWINDING")
        : mode === "cooldown" ? "RECHARGING" : "READY";
    if (cooldown) cooldown.textContent = mode === "cooldown" ? `${roundedRemaining.toFixed(1)}s` : "";
    const ratio = totalSeconds > 0 ? Math.max(0, Math.min(1, roundedRemaining / totalSeconds)) : 0;
    slot.style.setProperty("--cooldown-progress", `${ratio * 100}%`);
    if (duration) {
      duration.textContent = durationSeconds === null ? "" : `${durationSeconds.toFixed(1)} / 5.0s`;
      duration.classList.toggle("visible", durationSeconds !== null);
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
  setTimeShiftEffect(active: boolean) {
    this.timeShiftFx.classList.toggle("active", active);
  }
  setTornTimer(remainingMs: number | null) {
    const visible = remainingMs !== null;
    const remaining = Math.max(0, remainingMs ?? 0);
    this.tornTimer.classList.toggle("hidden", !visible);
    this.tornTimer.classList.toggle("urgent", visible && remaining <= 10_000);
    this.tornTimer.classList.toggle("critical", visible && remaining <= 5_000);
    this.tornTimerValue.textContent = visible ? clockTime(remaining) : "00:30";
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
  setRoyalArtStatus(scan: string, cleanse: string) { this.scanStatus.textContent = scan; this.cleanseStatus.textContent = cleanse; }
  containsScreenPoint(x: number, y: number) {
    const selectors = [
      ".loading:not(.hidden)",
      ".realm-name",
      ".objective",
      ".health",
      ".prompt.visible",
      ".torn-timer:not(.hidden)",
      ".royal-arts",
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
    }, 2800);
  }
  showLevelComplete() {
    this.clearOwnedTimers();
    this.hideTransientEffects();
    this.setPrompt(false);
    this.setTornTimer(null);
    this.completion.classList.remove("hidden");
  }
  dispose() {
    this.clearOwnedTimers();
    this.hideTransientEffects();
    this.setPrompt(false);
    this.setTornTimer(null);
  }
  private clearOwnedTimers() {
    window.clearTimeout(this.messageTimer);
    window.clearTimeout(this.stabilizedTimer);
    window.clearTimeout(this.shiftTimer);
    window.clearTimeout(this.blinkFxTimer);
    window.clearTimeout(this.collapseTimer);
    for (const timer of this.abilityFlashTimers.values()) window.clearTimeout(timer);
    this.abilityFlashTimers.clear();
    this.abilityRenderSignatures.clear();
    this.messageTimer = 0;
    this.stabilizedTimer = 0;
    this.shiftTimer = 0;
    this.blinkFxTimer = 0;
    this.collapseTimer = 0;
  }
  private hideTransientEffects() {
    this.message.classList.remove("visible");
    this.stabilized.classList.add("hidden");
    this.shift.classList.remove("active");
    this.blinkFx.classList.remove("active");
    this.timeShiftFx.classList.remove("active");
    this.collapse.classList.remove("active");
    this.collapse.classList.add("hidden");
    for (const slot of this.root.querySelectorAll<HTMLElement>(".ability.flash")) slot.classList.remove("flash");
  }
  private require(selector: string) { const element = this.root.querySelector<HTMLElement>(selector); if (!element) throw new Error(`Missing UI element ${selector}`); return element; }
}

function abilityMarkup(key: string, label: string, icon: string, tooltip: string, disabled = false) {
  return `<div class="ability${disabled ? " disabled" : ""}" data-key="${key}" title="${tooltip}" aria-label="${key} — ${label}. ${tooltip}">
    <div class="ability-top"><span class="key">${key}</span><span class="ability-status">${disabled ? "LOCKED" : "READY"}</span></div>
    <span class="ability-icon" aria-hidden="true">${icon}</span>
    <span class="label">${label}</span>
    <span class="ability-duration"></span>
    <span class="cooldown-shade"><strong class="cooldown-value"></strong></span>
    ${disabled ? '<span class="ability-lock" aria-hidden="true">LOCK</span>' : ""}
  </div>`;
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
