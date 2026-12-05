import { bytesToBase64, sleep } from './base64';
import { CcapiError, type Ccapi, type LiveViewInfo } from './ccapi';
import { t } from '../i18n';

export type LiveMode = 'flip' | 'stream';

export interface LiveStatus {
  mode: LiveMode;
  /** Message affiché quand le flux continu a été coupé automatiquement. */
  notice?: string;
}

/** Cherche une image JPEG complète (FFD8 … FFD9) dans le tampon ; renvoie l'image et la position après elle. */
export function extractJpeg(buf: Uint8Array, from = 0): { frame: Uint8Array; end: number } | null {
  let start = -1;
  for (let i = from; i < buf.length - 1; i++) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd8) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  for (let i = start + 2; i < buf.length - 1; i++) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd9) return { frame: buf.subarray(start, i + 2), end: i + 2 };
  }
  return null;
}

const STREAM_WATCHDOG_MS = 3000;
const STREAM_MAX_FPS = 12;
const TROUBLE_LIMIT = 2;
const TROUBLE_WINDOW_MS = 10000;

/**
 * Live view partagé entre l'écran, les commandes et le mode auto.
 *
 * Deux modes : "flip" (une image par requête, sûr) et "stream" (flux continu de la CCAPI, plus fluide,
 * expérimental). Le flux est coupé et l'app revient au mode "flip" si aucune image n'arrive pendant 3 s,
 * si le flux se termine ou échoue, ou si le boîtier refuse d'autres commandes pendant qu'il tourne.
 */
export class LiveView {
  private running = false;
  private last: { base64: string; at: number } | null = null;
  private listeners = new Set<(base64: string) => void>();
  private infoListeners = new Set<(info: LiveViewInfo) => void>();
  private statusListeners = new Set<(s: LiveStatus) => void>();
  private infoEveryMs = 0;
  private lastInfoAt = 0;
  private wantStream = false;
  private mode: LiveMode = 'flip';
  private streamAbort: AbortController | null = null;
  private generation = 0;
  private troubles: number[] = [];
  private unsubTrouble: () => void;

  constructor(
    private cam: Ccapi,
    private intervalMs = 200,
  ) {
    // Pendant le flux continu, des refus du boîtier sur d'autres commandes font revenir au mode sûr.
    this.unsubTrouble = cam.onTrouble((status, message) => {
      if (this.mode !== 'stream' || status !== 503 || /live ?view not started/i.test(message)) return;
      const now = Date.now();
      this.troubles = this.troubles.filter((t) => now - t < TROUBLE_WINDOW_MS);
      this.troubles.push(now);
      if (this.troubles.length >= TROUBLE_LIMIT) {
        this.fallback(t('Live view fluide coupé : le boîtier refusait les autres commandes pendant le flux.'));
      }
    });
  }

  subscribe(fn: (base64: string) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Informations du live view (histogramme, niveau) ; everyMs = 0 pour arrêter de les lire. */
  subscribeInfo(fn: (info: LiveViewInfo) => void, everyMs = 1000): () => void {
    this.infoListeners.add(fn);
    this.infoEveryMs = everyMs;
    return () => {
      this.infoListeners.delete(fn);
      if (this.infoListeners.size === 0) this.infoEveryMs = 0;
    };
  }

  onStatus(fn: (s: LiveStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => {
      this.statusListeners.delete(fn);
    };
  }

  get active(): boolean {
    return this.running;
  }

  get currentMode(): LiveMode {
    return this.mode;
  }

  private emitStatus(notice?: string): void {
    const s: LiveStatus = { mode: this.mode, notice };
    this.statusListeners.forEach((l) => l(s));
  }

  /** Active ou désactive le flux continu. Sans effet sur l'affichage si le live view est arrêté. */
  setSmooth(on: boolean): void {
    this.wantStream = on;
    if (!this.running) return;
    if (on && this.mode === 'flip') this.restart();
    if (!on && this.mode === 'stream') this.fallback();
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
    this.restart();
  }

  stop(): void {
    this.running = false;
    this.generation++;
    this.stopStream();
  }

  dispose(): void {
    this.stop();
    this.unsubTrouble();
  }

  private restart(): void {
    const gen = ++this.generation;
    this.troubles = [];
    if (this.wantStream && this.cam.supports('shooting/liveview/scroll')) {
      this.mode = 'stream';
      this.emitStatus();
      void this.streamLoop(gen);
    } else {
      this.mode = 'flip';
      this.emitStatus();
      void this.flipLoop(gen);
    }
  }

  /** Coupe le flux continu et repart en mode image par image. */
  private fallback(notice?: string): void {
    if (this.mode !== 'stream') return;
    this.wantStream = notice ? false : this.wantStream;
    this.stopStream();
    if (!this.running) return;
    const gen = ++this.generation;
    this.mode = 'flip';
    this.emitStatus(notice);
    void this.flipLoop(gen);
  }

  private stopStream(): void {
    const ctrl = this.streamAbort;
    this.streamAbort = null;
    if (ctrl) {
      ctrl.abort();
      void this.cam.stopLiveStream().catch(() => undefined);
    }
  }

  private publish(base64: string): void {
    this.last = { base64, at: Date.now() };
    this.listeners.forEach((l) => l(base64));
  }

  private async maybeInfo(): Promise<void> {
    if (!this.infoEveryMs || Date.now() - this.lastInfoAt < this.infoEveryMs) return;
    this.lastInfoAt = Date.now();
    try {
      const info = await this.cam.liveViewInfo();
      this.infoListeners.forEach((l) => l(info));
    } catch {
      // informations facultatives
    }
  }

  private async flipLoop(gen: number): Promise<void> {
    let fails = 0;
    while (this.running && gen === this.generation) {
      try {
        const base64 = await this.cam.liveViewFrame();
        if (gen !== this.generation) return;
        this.publish(base64);
        fails = 0;
        await this.maybeInfo();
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

  private async streamLoop(gen: number): Promise<void> {
    const ctrl = new AbortController();
    this.streamAbort = ctrl;
    let lastFrameAt = Date.now();
    let lastEmitAt = 0;
    const watchdog = setInterval(() => {
      if (gen !== this.generation) return clearInterval(watchdog);
      if (Date.now() - lastFrameAt > STREAM_WATCHDOG_MS) {
        clearInterval(watchdog);
        this.fallback(t('Live view fluide coupé : plus d\'image reçue. Retour au mode image par image.'));
      }
    }, 500);
    try {
      const reader = await this.cam.openLiveStream(ctrl.signal);
      let buf = new Uint8Array(0);
      while (gen === this.generation) {
        const { done, value } = await reader.read();
        if (done) throw new CcapiError(t('Flux terminé par le boîtier.'));
        if (!value || value.length === 0) continue;
        const merged = new Uint8Array(buf.length + value.length);
        merged.set(buf);
        merged.set(value, buf.length);
        buf = merged;
        let latest: Uint8Array | null = null;
        let pos = 0;
        for (let found = extractJpeg(buf, pos); found; found = extractJpeg(buf, pos)) {
          latest = found.frame;
          pos = found.end;
        }
        if (latest) {
          lastFrameAt = Date.now();
          // Seule l'image la plus récente est décodée, avec un débit plafonné pour ménager le téléphone.
          if (lastFrameAt - lastEmitAt >= 1000 / STREAM_MAX_FPS) {
            lastEmitAt = lastFrameAt;
            this.publish(bytesToBase64(latest));
          }
          buf = buf.slice(pos);
        } else if (buf.length > 4_000_000) {
          throw new CcapiError('Flux illisible.');
        }
        void this.maybeInfo();
      }
    } catch (e) {
      if (gen === this.generation) {
        const message = e instanceof Error ? e.message : String(e);
        this.fallback(t('Live view fluide indisponible ({0}). Retour au mode image par image.', message));
      }
    } finally {
      clearInterval(watchdog);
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

  /** Informations du live view à la demande (histogramme, niveau), pour l'IA. */
  info(): Promise<LiveViewInfo> {
    return this.cam.liveViewInfo();
  }
}
