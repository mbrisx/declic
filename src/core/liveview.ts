import { sleep } from './base64';
import type { Ccapi } from './ccapi';

/** Boucle de live view partagée entre l'écran, les commandes et le mode auto. */
export class LiveView {
  private running = false;
  private last: { base64: string; at: number } | null = null;
  private listeners = new Set<(base64: string) => void>();

  constructor(
    private cam: Ccapi,
    private intervalMs = 200,
  ) {}

  subscribe(fn: (base64: string) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  get active(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.cam.startLiveView('small');
    } catch (e) {
      this.running = false;
      throw e;
    }
    void this.loop();
  }

  stop(): void {
    this.running = false;
  }

  private async loop(): Promise<void> {
    let fails = 0;
    while (this.running) {
      try {
        const base64 = await this.cam.liveViewFrame();
        this.last = { base64, at: Date.now() };
        this.listeners.forEach((l) => l(base64));
        fails = 0;
      } catch {
        fails++;
        // Le flux se coupe après une prise de vue ou un changement de mode : on le relance.
        if (fails % 8 === 0 && this.running) {
          try {
            await this.cam.startLiveView('small');
          } catch {
            // nouvelle tentative au prochain tour
          }
        }
        await sleep(Math.min(2000, 200 * fails));
      }
      await sleep(this.intervalMs);
    }
  }

  /** Image récente du live view (celle de la boucle si elle a moins de maxAgeMs). */
  async frame(maxAgeMs = 1500): Promise<string> {
    if (this.last && Date.now() - this.last.at < maxAgeMs) return this.last.base64;
    if (!this.running) await this.cam.startLiveView('small');
    const base64 = await this.cam.liveViewFrame();
    this.last = { base64, at: Date.now() };
    return base64;
  }
}
