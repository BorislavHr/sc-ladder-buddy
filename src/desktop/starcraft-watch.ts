// Tells when StarCraft starts, for "Open when StarCraft starts". Windows has no such event for an app without administrator
// rights, so it is looked for every few seconds.

const LOOK_MS = 5_000;

export class StarCraftWatch {
  private running = false;
  private misses = 0;
  private timer: NodeJS.Timeout | null = null;
  private on = false;

  constructor(private readonly isRunning: () => Promise<boolean>, private readonly onStart: () => void, private readonly lookMs = LOOK_MS) {}

  start(): void {
    if (this.on) return;
    this.on = true; this.running = false; this.misses = 0;
    void this.look();
  }

  stop(): void {
    this.on = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async look(): Promise<void> {
    const running = await this.isRunning().catch(() => false);
    if (!this.on) return;
    if (running) {
      this.misses = 0;
      if (!this.running) { this.running = true; this.onStart(); }
    } else if (this.running && ++this.misses >= 2) this.running = false; // Once can be Windows not answering, and would open a window you closed.
    this.timer = setTimeout(() => void this.look(), this.lookMs);
  }
}
