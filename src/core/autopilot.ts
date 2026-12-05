import { sleep } from './base64';
import type { Ccapi, SettingInfo } from './ccapi';
import type { LiveView } from './liveview';
import { callClaude, image, type ContentBlock, type LlmConfig, type ToolDef } from './llm';
import type { AutoController } from './tools';
import { t } from '../i18n';

export interface AutoState {
  running: boolean;
  instruction: string;
  shots: number;
  maxShots: number;
  ticks: number;
  note: string;
}

export interface AutoDefaults {
  intervalS: number;
  maxShots: number;
  maxMinutes: number;
}

const AUTO_TOOLS: ToolDef[] = [
  {
    name: 'shoot',
    description: 'Déclenche maintenant, parce que la consigne est remplie sur cette image.',
    input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
  },
  {
    name: 'adjust',
    description: 'Change un réglage (av, tv, iso, exposure, wb...) avec une des valeurs possibles.',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string' }, value: { type: 'string' }, reason: { type: 'string' } },
      required: ['name', 'value', 'reason'],
    },
  },
  {
    name: 'wait',
    description: 'Rien à faire sur cette image.',
    input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
  },
  {
    name: 'finish',
    description: "La consigne est entièrement accomplie ou n'est plus réalisable : arrêter le mode auto.",
    input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
  },
];

const WATCHED = ['av', 'tv', 'iso', 'exposure', 'wb'];
const SHOT_COOLDOWN_MS = 2000;
const MAX_CONSECUTIVE_ERRORS = 4;

function describeSettings(mode: string | undefined, settings: Record<string, SettingInfo>): string {
  const lines = Object.entries(settings).map(([k, v]) =>
    v.options.length > 0
      ? `- ${k} = ${v.value} (possibles : ${v.options.join(', ')})`
      : `- ${k} = ${v.value} (non modifiable dans ce mode)`,
  );
  return `Mode de la molette : ${mode ?? 'inconnu'}\n${lines.join('\n')}`;
}

/** Mode auto : l'IA regarde le live view à intervalle régulier et agit selon la consigne. */
export class Autopilot implements AutoController {
  private state: AutoState = { running: false, instruction: '', shots: 0, maxShots: 0, ticks: 0, note: '' };
  private runId = 0;

  constructor(
    private llm: () => LlmConfig,
    private cam: Ccapi,
    private live: LiveView,
    private defaults: () => AutoDefaults,
    private onState: (s: AutoState) => void,
    private onAction?: (kind: 'shot' | 'setting' | 'other', detail: string) => void,
  ) {}

  get current(): AutoState {
    return { ...this.state };
  }

  describe(): string {
    return this.state.running
      ? `actif, consigne "${this.state.instruction}", ${this.state.shots}/${this.state.maxShots} photos`
      : 'inactif';
  }

  private update(patch: Partial<AutoState>): void {
    this.state = { ...this.state, ...patch };
    this.onState(this.current);
  }

  start(instruction: string, opts: { intervalS?: number; maxShots?: number } = {}): string {
    const d = this.defaults();
    const intervalS = Math.min(60, Math.max(1, opts.intervalS ?? d.intervalS));
    const maxShots = Math.min(100, Math.max(1, Math.round(opts.maxShots ?? d.maxShots)));
    const id = ++this.runId;
    this.update({ running: true, instruction, shots: 0, maxShots, ticks: 0, note: t('Démarrage') });
    void this.run(id, instruction, intervalS, maxShots, d.maxMinutes);
    return t('Mode auto lancé : une image analysée toutes les {0} s, arrêt après {1} photos ou {2} min.', intervalS, maxShots, d.maxMinutes);
  }

  stop(): string {
    if (!this.state.running) return t('Le mode auto n\'était pas actif.');
    this.runId++;
    const shots = this.state.shots;
    this.update({ running: false, note: t('Arrêté') });
    return t('Mode auto arrêté après {0} photo(s).', shots);
  }

  private end(id: number, note: string): void {
    if (id !== this.runId) return;
    this.runId++;
    this.update({ running: false, note });
  }

  private async run(id: number, instruction: string, intervalS: number, maxShots: number, maxMinutes: number): Promise<void> {
    const startedAt = Date.now();
    const journal: string[] = [];
    let settingsText = '';
    let settingsStale = true;
    let errors = 0;
    let lastShotAt = 0;
    const alive = () => id === this.runId;

    while (alive()) {
      if (Date.now() - startedAt > maxMinutes * 60000) return this.end(id, t('Arrêt : durée maximale atteinte ({0} min)', maxMinutes));
      const tickStart = Date.now();
      try {
        if (settingsStale) {
          const s = await this.cam.status();
          const watched = Object.fromEntries(Object.entries(s.settings).filter(([k]) => WATCHED.includes(k)));
          settingsText = describeSettings(s.mode, watched);
          settingsStale = false;
        }
        const frame = await this.live.frame(1000);
        if (!alive()) return;
        const elapsed = Math.round((Date.now() - startedAt) / 1000);
        // Instructions et consigne : fixes pendant tout le mode auto, donc mises en cache.
        // Réglages, journal et image changent à chaque analyse : ils vont dans le message.
        const system = `Tu surveilles le live view d'un Canon EOS M50 Mark II et tu appliques la consigne de l'utilisateur, image après image.

Consigne : ${instruction}

À chaque image, choisis exactement une action en appelant un seul outil : shoot, adjust, wait ou finish. Ne déclenche que si la consigne est clairement remplie sur l'image, et pas deux fois pour la même situation sauf si la consigne le demande. Pour adjust, prends une valeur parmi les valeurs possibles indiquées. Une raison courte suffit.`;
        const context = `Image à t = ${elapsed} s.

Réglages actuels :
${settingsText}

Photos déjà prises : ${this.state.shots} sur ${maxShots} autorisées.
Journal récent :
${journal.length > 0 ? journal.join('\n') : '(vide)'}`;
        const res = await callClaude(this.llm(), {
          system,
          messages: [{ role: 'user', content: [image(frame), { type: 'text', text: context }] }],
          tools: AUTO_TOOLS,
          // "auto" et non "any" : les modèles 5.5 réfléchissent par défaut, et la consigne impose déjà un outil.
          toolChoice: { type: 'auto' },
          maxTokens: 1024,
        });
        if (!alive()) return;
        errors = 0;
        const call = res.content.find(
          (b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
        );
        const reason = String(call?.input?.reason ?? '').slice(0, 140);
        let note = `Attente : ${reason || t('rien à faire')}`;
        if (call?.name === 'shoot') {
          const sinceShot = Date.now() - lastShotAt;
          if (sinceShot < SHOT_COOLDOWN_MS) await sleep(SHOT_COOLDOWN_MS - sinceShot);
          if (!alive()) return;
          await this.cam.shoot(true);
          lastShotAt = Date.now();
          const shots = this.state.shots + 1;
          note = `Photo ${shots}/${maxShots} : ${reason}`;
          this.update({ shots });
          this.onAction?.('shot', note);
          if (shots >= maxShots) {
            return this.end(id, t('Terminé : {0} photos prises', shots));
          }
        } else if (call?.name === 'adjust') {
          try {
            const applied = await this.cam.setSetting(String(call.input.name ?? ''), String(call.input.value ?? ''));
            note = t('Réglage {0} = {1} : {2}', String(call.input.name), applied, reason);
            this.onAction?.('setting', note);
          } catch (e) {
            note = t('Réglage refusé : {0}', e instanceof Error ? e.message : String(e)).slice(0, 200);
          }
          settingsStale = true;
        } else if (call?.name === 'finish') {
          return this.end(id, t('Terminé : {0}', reason));
        }
        journal.push(`t=${elapsed}s ${note}`);
        if (journal.length > 6) journal.shift();
        this.update({ ticks: this.state.ticks + 1, note });
      } catch (e) {
        if (!alive()) return;
        errors++;
        const message = e instanceof Error ? e.message : String(e);
        if (errors >= MAX_CONSECUTIVE_ERRORS) return this.end(id, t('Arrêt après erreurs répétées : {0}', message));
        this.update({ note: `Erreur (${errors}) : ${message}` });
      }
      const wait = intervalS * 1000 - (Date.now() - tickStart);
      if (wait > 0) await sleep(wait);
    }
  }
}
