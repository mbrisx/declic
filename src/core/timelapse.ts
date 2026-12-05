import { sleep } from './base64';
import type { Ccapi } from './ccapi';
import { t } from '../i18n';

export interface TimelapseOptions {
  /** Secondes entre le début de deux photos. */
  intervalS: number;
  /** Nombre de photos (0 = jusqu'à la durée maximale ou l'arrêt). */
  count: number;
  /** Durée maximale en minutes. */
  maxMinutes: number;
  /** Pose longue par photo en secondes (boîtier en M, vitesse Bulb) ; 0 = déclenchement normal. */
  bulbS: number;
  /** Refaire l'autofocus à chaque photo. Désactivé par défaut pour garder la même mise au point. */
  af: boolean;
}

export interface TimelapseState {
  running: boolean;
  shots: number;
  count: number;
  intervalS: number;
  note: string;
}

const MAX_CONSECUTIVE_ERRORS = 3;

/** Intervallomètre : déclenche à intervalle régulier, sans appel à l'IA. */
export class Timelapse {
  private state: TimelapseState = { running: false, shots: 0, count: 0, intervalS: 0, note: '' };
  private runId = 0;

  constructor(
    private cam: Ccapi,
    private onState: (s: TimelapseState) => void,
    private onShot?: (n: number) => void,
  ) {}

  get current(): TimelapseState {
    return { ...this.state };
  }

  describe(): string {
    const s = this.state;
    return s.running ? t('actif, {0}{1} photos, une toutes les {2} s', s.shots, s.count ? `/${s.count}` : '', s.intervalS) : 'inactif';
  }

  private update(patch: Partial<TimelapseState>): void {
    this.state = { ...this.state, ...patch };
    this.onState(this.current);
  }

  start(opts: Partial<TimelapseOptions>): string {
    const o: TimelapseOptions = {
      intervalS: Math.min(3600, Math.max(1, opts.intervalS ?? 10)),
      count: Math.max(0, Math.round(opts.count ?? 0)),
      maxMinutes: Math.min(24 * 60, Math.max(1, opts.maxMinutes ?? 60)),
      bulbS: Math.max(0, opts.bulbS ?? 0),
      af: opts.af ?? false,
    };
    if (o.bulbS > 0 && o.bulbS >= o.intervalS) {
      throw new Error(t('La pose ({0} s) doit être plus courte que l\'intervalle ({1} s).', o.bulbS, o.intervalS));
    }
    const id = ++this.runId;
    this.update({ running: true, shots: 0, count: o.count, intervalS: o.intervalS, note: t('Démarrage') });
    void this.run(id, o);
    const limit = o.count ? `${o.count} photos` : `${o.maxMinutes} min`;
    return t('Time-lapse lancé : une photo toutes les {0} s{1}, arrêt après {2}.', o.intervalS, o.bulbS ? t(' (pose de {0} s)', o.bulbS) : '', limit);
  }

  stop(): string {
    if (!this.state.running) return t('Le time-lapse n\'était pas actif.');
    this.runId++;
    const shots = this.state.shots;
    this.update({ running: false, note: t('Arrêté') });
    return t('Time-lapse arrêté après {0} photo(s).', shots);
  }

  private end(id: number, note: string): void {
    if (id !== this.runId) return;
    this.runId++;
    this.update({ running: false, note });
  }

  private async run(id: number, o: TimelapseOptions): Promise<void> {
    const startedAt = Date.now();
    let errors = 0;
    const alive = () => id === this.runId;
    while (alive()) {
      if (Date.now() - startedAt > o.maxMinutes * 60000) return this.end(id, t('Terminé : durée maximale atteinte ({0} min)', o.maxMinutes));
      const tickStart = Date.now();
      try {
        if (o.bulbS > 0) await this.cam.bulb(o.bulbS, () => !alive());
        else await this.cam.shoot(o.af);
        if (!alive()) return;
        errors = 0;
        const shots = this.state.shots + 1;
        this.update({ shots, note: `Photo ${shots}${o.count ? `/${o.count}` : ''}` });
        this.onShot?.(shots);
        if (o.count && shots >= o.count) return this.end(id, t('Terminé : {0} photos', shots));
      } catch (e) {
        if (!alive()) return;
        errors++;
        const message = e instanceof Error ? e.message : String(e);
        if (errors >= MAX_CONSECUTIVE_ERRORS) return this.end(id, t('Arrêt après erreurs répétées : {0}', message));
        this.update({ note: `Erreur (${errors}) : ${message}` });
      }
      const wait = o.intervalS * 1000 - (Date.now() - tickStart);
      // Attente découpée pour que l'arrêt soit immédiat.
      const until = Date.now() + Math.max(0, wait);
      while (alive() && Date.now() < until) await sleep(Math.min(250, until - Date.now()));
    }
  }
}
