import { base64ToBytes, responseToBase64, sleep } from './base64';
import { t } from '../i18n';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class CcapiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'CcapiError';
    this.status = status;
  }
}

export interface SettingInfo {
  value: string;
  /** Valeurs acceptées par le boîtier dans son état actuel (vide = non modifiable). */
  options: string[];
}

export interface SettingEntry extends SettingInfo {
  name: string;
}

export type FocusResult = 'ok' | 'failed' | 'unknown';

/** Un champ d'un réglage détaillé : liste de valeurs, plage numérique, ou valeur non modifiable. */
export type SettingField =
  | { key: string | null; kind: 'list'; value: string; options: string[] }
  | { key: string | null; kind: 'range'; value: number; min: number; max: number; step: number }
  | { key: string | null; kind: 'fixed'; value: string };

/** Réglage détaillé (sous-chemin ou valeur composée), par ex. "wbshift" ou "picturestyle/standard". */
export interface DetailSetting {
  path: string;
  fields: SettingField[];
}

function asRange(a: unknown): { min: number; max: number; step: number } | null {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const r = a as { min?: unknown; max?: unknown; step?: unknown };
  if (typeof r.min !== 'number' || typeof r.max !== 'number') return null;
  return { min: r.min, max: r.max, step: typeof r.step === 'number' && r.step > 0 ? r.step : 1 };
}

function asOptions(a: unknown): string[] | null {
  if (!Array.isArray(a)) return null;
  const list = a.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
  return list.length > 0 || a.length === 0 ? list : null;
}

function makeField(key: string | null, value: unknown, ability: unknown): SettingField {
  const range = asRange(ability);
  if (range && typeof value === 'number') return { key, kind: 'range', value, ...range };
  const options = asOptions(ability);
  if (options && options.length > 0 && (typeof value === 'string' || typeof value === 'number')) {
    return { key, kind: 'list', value: String(value), options };
  }
  return { key, kind: 'fixed', value: typeof value === 'object' ? JSON.stringify(value) : String(value) };
}

/** Lit un réglage au format CCAPI { value, ability }, simple ou composé. */
export function parseDetail(path: string, raw: unknown): DetailSetting | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { value?: unknown; ability?: unknown };
  if (r.value === undefined || r.value === null) return null;
  if (typeof r.value !== 'object') return { path, fields: [makeField(null, r.value, r.ability)] };
  const value = r.value as Record<string, unknown>;
  let ability: Record<string, unknown> = {};
  if (Array.isArray(r.ability)) {
    // Variante décrite par la référence : liste de combinaisons possibles → valeurs possibles par champ.
    for (const combo of r.ability) {
      if (!combo || typeof combo !== 'object') continue;
      for (const [k, v] of Object.entries(combo as Record<string, unknown>)) {
        const list = (ability[k] as string[] | undefined) ?? [];
        if (!list.includes(String(v))) list.push(String(v));
        ability[k] = list;
      }
    }
  } else if (r.ability && typeof r.ability === 'object') {
    ability = r.ability as Record<string, unknown>;
  }
  const fields = Object.keys(value).map((k) => makeField(k, value[k], ability[k]));
  return fields.length > 0 ? { path, fields } : null;
}

export interface CameraStatus {
  model?: string;
  firmware?: string;
  mode?: string;
  battery?: string;
  lens?: string;
  settings: Record<string, SettingInfo>;
}

/** Réglages exposés à l'IA. Les autres restent accessibles par leur nom CCAPI. */
export const MAIN_SETTINGS = [
  'av',
  'tv',
  'iso',
  'exposure',
  'wb',
  'colortemperature',
  'afoperation',
  'afmethod',
  'drive',
  'metering',
  'stillimagequality',
  'picturestyle',
  'aeb',
];

const DEFAULT_VERSION = 'ver100';

const TRANSIENT = /busy|during shooting|preparation|^HTTP 503$/i;

function explain(status: number, message: string): string {
  if (status === 401) {
    return t('Authentification refusée : un compte est activé dans le menu Camera Control API du boîtier, et cette app ne gère pas les comptes. Désactive-le dans ce menu.');
  }
  if (/out of focus/i.test(message)) return t('Mise au point impossible, photo non prise (Out of focus)');
  if (/mode not supported/i.test(message)) return t('Impossible dans le mode actuel du boîtier (Mode not supported)');
  if (/can not write to card/i.test(message)) return t('Écriture sur la carte impossible (Can not write to card)');
  return message;
}

export interface AfFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  selected: boolean;
  /** 'ok', 'failed' ou 'unknown' d'après l'état renvoyé par le boîtier. */
  focus: 'ok' | 'failed' | 'unknown';
}

export interface LiveViewInfo {
  /** Zone de l'image live view, en pixels de la photo grande taille. */
  image: { x: number; y: number; width: number; height: number };
  frames: AfFrame[];
  /** Histogrammes Y, R, G, B (256 valeurs chacun), si le boîtier les envoie. */
  histogram?: number[][];
  /** Niveau électronique en degrés, si la mesure d'angle est démarrée. */
  angle?: { roll: number; pitch: number; posture: number };
}

export interface HistogramStats {
  /** Luminosité moyenne de 0 (noir) à 255 (blanc). */
  mean: number;
  /** Part des pixels écrasés dans les noirs et brûlés dans les blancs, en %. */
  shadowsClipped: number;
  highlightsClipped: number;
  /** Médiane de luminosité. */
  median: number;
}

/** Résume l'histogramme de luminance pour l'IA et l'écran. */
export function histogramStats(lum: number[]): HistogramStats | null {
  const total = lum.reduce((a, b) => a + b, 0);
  if (!total) return null;
  let sum = 0;
  let acc = 0;
  let median = 0;
  for (let i = 0; i < lum.length; i++) {
    sum += i * lum[i];
    if (acc < total / 2) {
      acc += lum[i];
      median = i;
    }
  }
  const low = lum.slice(0, 3).reduce((a, b) => a + b, 0);
  const high = lum.slice(-3).reduce((a, b) => a + b, 0);
  const pct = (n: number) => Math.round((1000 * n) / total) / 10;
  return { mean: Math.round(sum / total), median, shadowsClipped: pct(low), highlightsClipped: pct(high) };
}

function field(obj: string, name: string): number | null {
  const m = new RegExp(`"${name}"\\s*:\\s*(-?\\d+)`).exec(obj);
  return m ? parseInt(m[1], 10) : null;
}

/** Lit les informations annexes du live view (format binaire Canon enveloppant du JSON). */
export function parseLiveViewInfo(bytes: Uint8Array): LiveViewInfo | null {
  let text = '';
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const json = text.slice(start, end + 1);
  const img = /"image"\s*:\s*\{([^{}]*)\}/.exec(json);
  if (!img) return null;
  const x = field(img[1], 'positionx');
  const y = field(img[1], 'positiony');
  const width = field(img[1], 'positionwidth');
  const height = field(img[1], 'positionheight');
  if (x === null || y === null || !width || !height) return null;
  const frames: AfFrame[] = [];
  const list = /"afframe"\s*:\s*\[([^\]]*)\]/.exec(json);
  if (list) {
    for (const m of list[1].matchAll(/\{([^{}]*)\}/g)) {
      const fx = field(m[1], 'x');
      const fy = field(m[1], 'y');
      const fw = field(m[1], 'width');
      const fh = field(m[1], 'height');
      if (fx === null || fy === null || fw === null || fh === null) continue;
      const status = field(m[1], 'status') ?? 0;
      frames.push({
        x: fx,
        y: fy,
        width: fw,
        height: fh,
        selected: field(m[1], 'select') === 1,
        focus: status === 1 ? 'ok' : status === 2 ? 'failed' : 'unknown',
      });
    }
  }
  const info: LiveViewInfo = { image: { x, y, width, height }, frames };
  const hist = /"histogram"\s*:\s*(\[\s*\[[\s\S]*?\]\s*\])/.exec(json);
  if (hist) {
    try {
      const parsed = JSON.parse(hist[1].replace(/,\s*\]/g, ']')) as unknown;
      if (Array.isArray(parsed) && parsed.every((row) => Array.isArray(row))) info.histogram = parsed as number[][];
    } catch {
      // histogramme illisible : ignoré
    }
  }
  const ang = /"angleinformation"\s*:\s*\{([^{}]*)\}/.exec(json);
  if (ang) {
    const roll = field(ang[1], 'rolling');
    const pitch = field(ang[1], 'pitching');
    if (roll !== null && pitch !== null) {
      info.angle = { roll: roll / 100, pitch: pitch / 100, posture: field(ang[1], 'cameraposture') ?? 0 };
    }
  }
  return info;
}

function normalize(v: unknown): string {
  return String(v).toLowerCase().replace(/\s+/g, '').replace(/^f\/?/, '');
}

function isPlainNumber(s: string): boolean {
  return /^[+-]?\d+(\.\d+)?$/.test(s);
}

/** Retrouve la valeur exacte attendue par le boîtier ("2.8" -> "f2.8", "ISO 400" -> "400"). */
export function matchOption(wanted: string, options: string[]): string | null {
  if (options.includes(wanted)) return wanted;
  const w = normalize(wanted).replace(/^iso/, '');
  const byNorm = options.find((o) => normalize(o) === w);
  if (byNorm !== undefined) return byNorm;
  if (isPlainNumber(w)) {
    const byNum = options.find((o) => {
      const n = normalize(o);
      return isPlainNumber(n) && parseFloat(n) === parseFloat(w);
    });
    if (byNum !== undefined) return byNum;
  }
  return null;
}

function toSettingInfo(raw: unknown): SettingInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { value?: unknown; ability?: unknown };
  if (r.value === undefined || (typeof r.value === 'object' && r.value !== null)) return null;
  const options = Array.isArray(r.ability)
    ? r.ability.filter((x) => typeof x === 'string' || typeof x === 'number').map(String)
    : [];
  return { value: String(r.value), options };
}

function safeParse(v: string): unknown {
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/**
 * Client de la Camera Control API Canon (HTTP sur le Wi-Fi du boîtier).
 * Les requêtes sont sérialisées : le boîtier répond "busy" quand on le sollicite en parallèle.
 */
export class Ccapi {
  readonly baseUrl: string;
  private fetchImpl: FetchLike;
  private timeoutMs: number;
  private routes = new Map<string, string>();
  private writable = new Set<string>();
  private troubleListeners = new Set<(status: number, message: string) => void>();
  private chain: Promise<unknown> = Promise.resolve();
  private lastAdded: string | null = null;
  /** Dernières informations du live view lues : la position de l'image change rarement. */
  private lastInfo: { at: number; info: LiveViewInfo } | null = null;

  constructor(host: string, port = 8080, fetchImpl?: FetchLike, timeoutMs = 8000) {
    const clean = host.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    this.baseUrl = clean.includes(':') ? `http://${clean}` : `http://${clean}:${port}`;
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
    this.timeoutMs = timeoutMs;
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async raw(method: string, path: string, body: unknown, timeoutMs: number): Promise<Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await this.fetchImpl(this.baseUrl + path, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      const aborted = (e as { name?: string })?.name === 'AbortError';
      throw new CcapiError(
        aborted
          ? t('Le boîtier ne répond pas ({0}). Vérifie le Wi-Fi et l\'écran CCAPI de l\'appareil.', this.baseUrl)
          : t('Connexion au boîtier impossible ({0}).', this.baseUrl),
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private request<T>(
    method: string,
    path: string,
    opts: { body?: unknown; binary?: boolean; bytes?: boolean; retries?: number; timeoutMs?: number } = {},
  ): Promise<T> {
    return this.enqueue(async () => {
      const retries = opts.retries ?? 4;
      for (let attempt = 0; ; attempt++) {
        const res = await this.raw(method, path, opts.body, opts.timeoutMs ?? this.timeoutMs);
        if (!res.ok) {
          let message = `HTTP ${res.status}`;
          try {
            const j = (await res.json()) as { message?: string };
            if (j?.message) message = j.message;
          } catch {
            // corps non JSON : on garde le code HTTP
          }
          // Chaque refus est signalé, y compris ceux qu'on va réessayer (surveillance du flux continu).
          this.troubleListeners.forEach((l) => l(res.status, message));
          // 503 couvre aussi des refus définitifs (mise au point ratée, mode incompatible) : on ne réessaie que l'occupation passagère.
          if (res.status === 503 && attempt < retries && TRANSIENT.test(message)) {
            await sleep(250 * (attempt + 1));
            continue;
          }
          throw new CcapiError(`${explain(res.status, message)} (${method} ${path})`, res.status);
        }
        if (opts.binary) return (await responseToBase64(res)) as T;
        if (opts.bytes) return new Uint8Array(await res.arrayBuffer()) as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }
    });
  }

  /** Chemin complet d'une fonction ("shooting/settings" -> "/ccapi/ver100/shooting/settings"). */
  path(suffix: string): string {
    return this.routes.get(suffix) ?? `/ccapi/${DEFAULT_VERSION}/${suffix}`;
  }

  /** Vrai si le boîtier annonce cette fonction (toujours vrai tant que la liste n'a pas été lue). */
  supports(suffix: string): boolean {
    return this.routes.size === 0 || this.routes.has(suffix);
  }

  /**
   * Vérifie que le boîtier répond encore. Hors de la file d'attente : une commande longue (pose longue,
   * téléchargement) ne doit pas faire croire à une déconnexion. Toute réponse HTTP, même 503, compte.
   */
  async ping(timeoutMs = 3000): Promise<boolean> {
    try {
      await this.raw('GET', this.path('devicestatus/battery'), undefined, timeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  /** Lit la liste des fonctions du boîtier et choisit la version d'API de chaque route. */
  async connect(): Promise<{ routes: number }> {
    const root = await this.request<Record<string, unknown>>('GET', '/ccapi', { retries: 1, timeoutMs: 4000 });
    this.routes.clear();
    this.writable.clear();
    const versions = Object.keys(root)
      .filter((k) => /^ver\d+$/.test(k))
      .sort((a, b) => parseInt(a.slice(3), 10) - parseInt(b.slice(3), 10));
    for (const ver of versions) {
      const list = root[ver];
      if (!Array.isArray(list)) continue;
      for (const entry of list as { url?: string; path?: string; put?: boolean }[]) {
        const full = entry?.path ?? entry?.url;
        if (typeof full !== 'string') continue;
        const i = full.indexOf(`/ccapi/${ver}/`);
        if (i < 0) continue;
        const suffix = full.slice(i + `/ccapi/${ver}/`.length);
        // La version la plus ancienne suffit : on ne remplace pas une route déjà connue.
        if (!this.routes.has(suffix)) this.routes.set(suffix, full.slice(i));
        if (entry.put === true) this.writable.add(suffix);
      }
    }
    return { routes: this.routes.size };
  }

  async deviceInfo(): Promise<{ model?: string; firmware?: string }> {
    const j = await this.request<{ productname?: string; firmwareversion?: string }>('GET', this.path('deviceinformation'));
    return { model: j.productname, firmware: j.firmwareversion };
  }

  async settings(names: string[] = MAIN_SETTINGS): Promise<Record<string, SettingInfo>> {
    const all = await this.request<Record<string, unknown>>('GET', this.path('shooting/settings'));
    const out: Record<string, SettingInfo> = {};
    for (const name of names) {
      const info = toSettingInfo(all[name]);
      if (info) out[name] = info;
    }
    return out;
  }

  async mode(): Promise<string | undefined> {
    const all = await this.request<Record<string, unknown>>('GET', this.path('shooting/settings'));
    return toSettingInfo(all['shootingmodedial'])?.value ?? toSettingInfo(all['shootingmode'])?.value;
  }

  async status(): Promise<CameraStatus> {
    const all = await this.request<Record<string, unknown>>('GET', this.path('shooting/settings'));
    const settings: Record<string, SettingInfo> = {};
    for (const name of MAIN_SETTINGS) {
      const info = toSettingInfo(all[name]);
      if (info) settings[name] = info;
    }
    const status: CameraStatus = {
      settings,
      mode: toSettingInfo(all['shootingmodedial'])?.value ?? toSettingInfo(all['shootingmode'])?.value,
    };
    try {
      const info = await this.deviceInfo();
      status.model = info.model;
      status.firmware = info.firmware;
    } catch {
      // information facultative
    }
    try {
      const b = await this.request<{ level?: string; kind?: string }>('GET', this.path('devicestatus/battery'));
      status.battery = b.level;
    } catch {
      // information facultative
    }
    try {
      const l = await this.request<{ name?: string }>('GET', this.path('devicestatus/lens'));
      status.lens = l.name;
    } catch {
      // information facultative
    }
    return status;
  }

  /** Tous les réglages simples du boîtier (valeur texte et liste de valeurs), dans l'ordre renvoyé. */
  async allSettings(): Promise<SettingEntry[]> {
    const all = await this.request<Record<string, unknown>>('GET', this.path('shooting/settings'));
    const out: SettingEntry[] = [];
    for (const [name, raw] of Object.entries(all)) {
      const info = toSettingInfo(raw);
      // Les réglages à plage numérique (ex. température de couleur) passent par detailSettings.
      if (info && asOptions((raw as { ability?: unknown }).ability) !== null) out.push({ name, ...info });
    }
    return out;
  }

  /** Change un réglage après l'avoir validé contre les valeurs que le boîtier accepte. */
  async setSetting(name: string, value: string): Promise<string> {
    const key = name.trim().toLowerCase();
    const path = `${this.path('shooting/settings')}/${key}`;
    const current = toSettingInfo(await this.request<unknown>('GET', path));
    if (!current) throw new CcapiError(t('Réglage inconnu du boîtier : {0}', key));
    if (current.options.length === 0) {
      throw new CcapiError(
        t('"{0}" n\'est pas modifiable dans le mode actuel (molette de mode physique). Valeur actuelle : {1}.', key, current.value),
      );
    }
    const exact = matchOption(String(value), current.options);
    if (exact === null) {
      throw new CcapiError(t('Valeur "{0}" refusée pour {1}. Valeurs possibles : {2}', value, key, current.options.join(', ')));
    }
    await this.put(path, exact);
    return exact;
  }

  /** Écrit une valeur ; un autofocus resté actif ("During shooting or recording") est relâché puis on réessaie. */
  private async put(path: string, value: unknown): Promise<void> {
    try {
      await this.request('PUT', path, { body: { value }, retries: 1 });
    } catch (e) {
      if (!(e instanceof CcapiError) || e.status !== 503 || !/during shooting/i.test(e.message)) throw e;
      await this.releaseControls();
      await this.request('PUT', path, { body: { value } });
    }
  }

  /**
   * Réglages détaillés : valeurs composées (décalage de balance des blancs, paramètres des styles d'image,
   * qualité d'image) et sous-réglages (son, base des styles utilisateur). Un appel par réglage.
   */
  async detailSettings(): Promise<DetailSetting[]> {
    const prefix = 'shooting/settings/';
    const all = await this.request<Record<string, unknown>>('GET', this.path('shooting/settings'));
    const simple = new Set(Object.keys(all).filter((k) => toSettingInfo(all[k]) !== null && asOptions((all[k] as { ability?: unknown }).ability) !== null));
    const out: DetailSetting[] = [];
    for (const suffix of this.routes.keys()) {
      if (!suffix.startsWith(prefix) || !this.writable.has(suffix)) continue;
      const name = suffix.slice(prefix.length);
      if (simple.has(name)) continue;
      try {
        const detail = parseDetail(name, await this.request<unknown>('GET', this.path(suffix), { retries: 1 }));
        if (detail) out.push(detail);
      } catch {
        // réglage indisponible dans le mode actuel : on l'ignore
      }
    }
    return out;
  }

  /** Change un champ d'un réglage détaillé (field = null pour un réglage à valeur unique). */
  async setDetail(path: string, field: string | null, value: string | number): Promise<string> {
    const full = this.path(`shooting/settings/${path}`);
    const current = parseDetail(path, await this.request<unknown>('GET', full));
    if (!current) throw new CcapiError(t('Réglage inconnu du boîtier : {0}', path));
    const target = current.fields.find((f) => f.key === field);
    if (!target) throw new CcapiError(t('Champ inconnu pour {0} : {1}', path, field));
    let next: string | number;
    if (target.kind === 'range') {
      const n = typeof value === 'number' ? value : parseFloat(String(value));
      if (!Number.isFinite(n) || n < target.min || n > target.max) {
        throw new CcapiError(t('Valeur hors plage pour {0}{1} : de {2} à {3}.', path, field ? `.${field}` : '', target.min, target.max));
      }
      next = Math.round((n - target.min) / target.step) * target.step + target.min;
    } else if (target.kind === 'list') {
      const exact = matchOption(String(value), target.options);
      if (exact === null) throw new CcapiError(t('Valeur "{0}" refusée. Valeurs possibles : {1}', value, target.options.join(', ')));
      next = exact;
    } else {
      throw new CcapiError(t('{0}{1} n\'est pas modifiable.', path, field ? `.${field}` : ''));
    }
    if (field === null) {
      await this.put(full, next);
    } else {
      const whole: Record<string, unknown> = {};
      for (const f of current.fields) {
        if (f.key === null) continue;
        whole[f.key] = f.kind === 'fixed' ? safeParse(f.value) : f.value;
      }
      whole[field] = next;
      await this.put(full, whole);
    }
    return String(next);
  }

  /** Arrête un autofocus en cours et relâche le déclencheur, en ignorant les refus. */
  async releaseControls(): Promise<void> {
    const quiet = { retries: 0 };
    await this.request('POST', this.path('shooting/control/af'), { body: { action: 'stop' }, ...quiet }).catch(() => undefined);
    if (this.supports('shooting/control/shutterbutton/manual')) {
      await this.request('POST', this.path('shooting/control/shutterbutton/manual'), {
        body: { action: 'release', af: false },
        ...quiet,
      }).catch(() => undefined);
    }
    await sleep(300);
  }

  async shoot(af = true): Promise<void> {
    await this.request('POST', this.path('shooting/control/shutterbutton'), { body: { af }, timeoutMs: 20000 });
  }

  /**
   * Autofocus : démarre, attend le verdict du boîtier (via les informations du live view), puis arrête.
   * Sans l'arrêt, le boîtier reste en mise au point et refuse tout changement de réglage.
   */
  async autofocus(timeoutMs = 3000): Promise<FocusResult> {
    await this.request('POST', this.path('shooting/control/af'), { body: { action: 'start' } });
    let result: FocusResult = 'unknown';
    try {
      const end = Date.now() + timeoutMs;
      await sleep(400);
      while (Date.now() < end) {
        try {
          const info = await this.liveViewInfo();
          const frame = info.frames.find((f) => f.selected) ?? info.frames[0];
          if (frame && frame.focus !== 'unknown') {
            result = frame.focus;
            break;
          }
        } catch {
          // live view indisponible : on attend la fin du délai
        }
        await sleep(300);
      }
    } finally {
      await this.request('POST', this.path('shooting/control/af'), { body: { action: 'stop' }, retries: 1 }).catch(
        () => undefined,
      );
    }
    return result;
  }

  /** Mise au point manuelle : direction "near" ou "far", pas de 1 (fin) à 3 (large). */
  async driveFocus(direction: 'near' | 'far', step: 1 | 2 | 3): Promise<void> {
    await this.request('POST', this.path('shooting/control/drivefocus'), { body: { value: `${direction}${step}` } });
  }

  async record(action: 'start' | 'stop'): Promise<void> {
    if (action === 'start' && this.supports('shooting/control/moviemode')) {
      const mode = await this.request<{ status?: string }>('GET', this.path('shooting/control/moviemode'));
      if (mode.status === 'off') {
        await this.request('POST', this.path('shooting/control/moviemode'), { body: { action: 'on' } });
      }
    }
    await this.request('POST', this.path('shooting/control/recbutton'), { body: { action } });
  }

  /** Position de l'image live view et collimateurs AF, en pixels de la photo grande taille. */
  async liveViewInfo(retries = 2): Promise<LiveViewInfo> {
    const b64 = await this.request<string>('GET', `${this.path('shooting/liveview/flipdetail')}?kind=info`, {
      binary: true,
      retries,
    });
    const info = parseLiveViewInfo(base64ToBytes(b64));
    if (!info) throw new CcapiError(t('Informations du live view illisibles.'));
    this.lastInfo = { at: Date.now(), info };
    return info;
  }

  /**
   * Place le collimateur AF sur un point de l'image live view.
   * nx et ny vont de 0 à 1 (0,0 = coin haut gauche de l'image).
   */
  async setAfPoint(nx: number, ny: number): Promise<{ x: number; y: number }> {
    if (!this.supports('shooting/liveview/afframeposition')) {
      throw new CcapiError(t('Ce boîtier n\'annonce pas le placement du collimateur AF.'));
    }
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new CcapiError(t('Point de mise au point invalide.'));
    // Juste après une photo, le boîtier écrit sur la carte et répond "Device busy" pendant 1 à 3 s :
    // on patiente plus longtemps, puis on se rabat sur la position d'image connue (elle ne change qu'avec le zoom).
    let info: LiveViewInfo;
    try {
      info = await this.liveViewInfo(6);
    } catch (e) {
      if (!this.lastInfo || Date.now() - this.lastInfo.at > 10 * 60_000) throw e;
      info = this.lastInfo.info;
    }
    const cx = Math.min(1, Math.max(0, nx));
    const cy = Math.min(1, Math.max(0, ny));
    const x = Math.round(info.image.x + cx * info.image.width);
    const y = Math.round(info.image.y + cy * info.image.height);
    await this.request('PUT', this.path('shooting/liveview/afframeposition'), {
      body: { positionx: x, positiony: y },
    });
    return { x, y };
  }

  async startLiveView(size: 'small' | 'medium' = 'small'): Promise<void> {
    await this.request('POST', this.path('shooting/liveview'), {
      body: { liveviewsize: size, cameradisplay: 'on' },
    });
  }

  async stopLiveView(): Promise<void> {
    await this.request('POST', this.path('shooting/liveview'), {
      body: { liveviewsize: 'off', cameradisplay: 'on' },
      retries: 0,
    });
  }

  /** Prévient des refus du boîtier (code HTTP et message), par ex. pour surveiller le flux continu. */
  onTrouble(fn: (status: number, message: string) => void): () => void {
    this.troubleListeners.add(fn);
    return () => {
      this.troubleListeners.delete(fn);
    };
  }

  /**
   * Ouvre le flux continu du live view (images JPEG à la suite sur une seule connexion).
   * Hors de la file des requêtes : il dure tant qu'on ne l'interrompt pas avec le signal.
   */
  async openLiveStream(signal: AbortSignal): Promise<{ read(): Promise<{ done: boolean; value?: Uint8Array }> }> {
    const res = await this.fetchImpl(this.baseUrl + this.path('shooting/liveview/scroll'), { signal });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const j = (await res.json()) as { message?: string };
        if (j?.message) message = j.message;
      } catch {
        // corps non JSON
      }
      throw new CcapiError(message, res.status);
    }
    const body = res.body as ReadableStream<Uint8Array> | null;
    if (!body || typeof body.getReader !== 'function') {
      throw new CcapiError(t('lecture en flux non prise en charge sur ce téléphone'));
    }
    return body.getReader();
  }

  /** Arrête le flux continu côté boîtier. */
  async stopLiveStream(): Promise<void> {
    await this.request('DELETE', this.path('shooting/liveview/scroll'), { retries: 0 });
  }

  /** Dernière image du live view, en JPEG base64. */
  liveViewFrame(): Promise<string> {
    return this.request<string>('GET', this.path('shooting/liveview/flip'), { binary: true, retries: 1 });
  }

  private static urls(j: unknown): string[] {
    const o = j as { url?: unknown; path?: unknown };
    const list = Array.isArray(o?.url) ? o.url : Array.isArray(o?.path) ? o.path : [];
    return (list as unknown[]).filter((x): x is string => typeof x === 'string');
  }

  private toPath(url: string): string {
    const i = url.indexOf('/ccapi/');
    return i >= 0 ? url.slice(i) : url;
  }

  // ---------- Événements ----------

  private eventListeners = new Set<(ev: CameraEvent) => void>();

  onEvent(fn: (ev: CameraEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => {
      this.eventListeners.delete(fn);
    };
  }

  /**
   * Relève les changements depuis le dernier appel (photos ajoutées ou supprimées, réglages, batterie…)
   * et prévient les abonnés. Sans attente côté boîtier (continue=off) pour ne pas bloquer les autres requêtes.
   */
  async pollEvents(): Promise<CameraEvent> {
    const raw = await this.request<Record<string, unknown>>('GET', `${this.path('event/polling')}?continue=off`, {
      retries: 1,
    });
    const files = (key: string) =>
      Array.isArray(raw[key])
        ? (raw[key] as unknown[])
            .filter((x): x is string => typeof x === 'string')
            .map((u) => this.toPath(u))
            .filter((p) => /\.[a-z0-9]{3,4}$/i.test(p))
        : [];
    const ev: CameraEvent = {
      added: files('addedcontents'),
      deleted: Array.isArray(raw.deletedcontents) ? (raw.deletedcontents as string[]).map((u) => this.toPath(String(u))) : [],
      changed: Object.keys(raw).filter((k) => !k.endsWith('contents')),
      battery: (raw.battery as { level?: string } | undefined)?.level,
    };
    const jpgs = ev.added.filter((p) => /\.jpe?g$/i.test(p));
    if (jpgs.length > 0) this.lastAdded = jpgs[jpgs.length - 1];
    if (ev.added.length || ev.deleted.length || ev.changed.length) this.eventListeners.forEach((l) => l(ev));
    return ev;
  }

  // ---------- Contenu de la carte ----------

  /** Photos et vidéos de la carte, les plus récentes d'abord. */
  async listContents(limit = 300): Promise<CardFile[]> {
    const out: CardFile[] = [];
    const storages = Ccapi.urls(await this.request<unknown>('GET', this.path('contents')));
    for (const storage of storages.reverse()) {
      const dirs = Ccapi.urls(await this.request<unknown>('GET', this.toPath(storage)));
      for (const dir of dirs.reverse()) {
        const dirPath = this.toPath(dir);
        let pages = 1;
        try {
          const n = await this.request<{ pagenumber?: number }>('GET', `${dirPath}?kind=number`);
          if (typeof n.pagenumber === 'number' && n.pagenumber > 0) pages = n.pagenumber;
        } catch {
          // boîtier sans pagination : une seule page
        }
        for (let page = pages; page >= 1; page--) {
          const urls = Ccapi.urls(await this.request<unknown>('GET', `${dirPath}?page=${page}`));
          for (const u of urls.reverse()) {
            const path = this.toPath(u);
            const name = path.split('/').pop() ?? path;
            out.push({ path, name, kind: fileKind(name) });
            if (out.length >= limit) return out;
          }
        }
      }
    }
    return out;
  }

  /** Vignette (petite) ou image écran (moyenne) d'une photo, en JPEG base64. */
  preview(path: string, size: 'thumbnail' | 'display'): Promise<string> {
    return this.request<string>('GET', `${path}?kind=${size}`, { binary: true, timeoutMs: 20000, retries: 2 });
  }

  /** Fichier complet (ou image écran) en octets, pour l'enregistrer sur le téléphone. */
  fileBytes(path: string, size: 'main' | 'display'): Promise<Uint8Array> {
    return this.request<Uint8Array>('GET', size === 'main' ? path : `${path}?kind=display`, {
      bytes: true,
      timeoutMs: 120000,
      retries: 2,
    });
  }

  async deleteContent(path: string): Promise<void> {
    await this.request('DELETE', path);
  }

  /** Note (off, 1 à 5), protection (enable/disable) ou rotation (0, 90, 180, 270) d'un fichier. */
  async modifyContent(path: string, action: 'rating' | 'protect' | 'rotate', value: string): Promise<void> {
    await this.request('PUT', path, { body: { action, value } });
  }

  // ---------- État du boîtier ----------

  async cardStatus(): Promise<CardStatus> {
    const out: CardStatus = {};
    try {
      const s = await this.request<{ storagelist?: { maxsize?: number; spacesize?: number; contentsnumber?: number }[] }>(
        'GET',
        this.path('devicestatus/storage'),
      );
      const card = s.storagelist?.[0];
      if (card) {
        out.capacityBytes = card.maxsize;
        out.freeBytes = card.spacesize;
        out.files = card.contentsnumber;
      }
    } catch {
      // carte absente ou information indisponible
    }
    try {
      const r = await this.request<{ recordableshots?: number; remainingtime?: number }>(
        'GET',
        this.path('shooting/information/recordable'),
      );
      out.shotsLeft = r.recordableshots;
      out.videoSecondsLeft = r.remainingtime;
    } catch {
      // information indisponible
    }
    try {
      const t = await this.request<{ status?: string }>('GET', this.path('devicestatus/temperature'));
      out.temperature = t.status;
    } catch {
      // information indisponible
    }
    return out;
  }

  // ---------- Fonctions du boîtier ----------

  /** Réglages "fonctions" à liste de valeurs : bips, extinction de l'écran, mise en veille. */
  async functionSetting(name: 'beep' | 'displayoff' | 'autopoweroff'): Promise<SettingInfo | null> {
    return toSettingInfo(await this.request<unknown>('GET', this.path(`functions/${name}`)));
  }

  async setFunctionSetting(name: 'beep' | 'displayoff' | 'autopoweroff', value: string): Promise<string> {
    const current = await this.functionSetting(name);
    if (!current) throw new CcapiError(`Fonction indisponible : ${name}`);
    const exact = matchOption(value, current.options);
    if (exact === null) throw new CcapiError(t('Valeur "{0}" refusée. Valeurs possibles : {1}', value, current.options.join(', ')));
    await this.request('PUT', this.path(`functions/${name}`), { body: { value: exact } });
    return exact;
  }

  /** Nom inscrit dans les métadonnées des photos (auteur, copyright, propriétaire) ou surnom du boîtier. */
  async registeredName(kind: RegisteredName): Promise<string> {
    const j = await this.request<Record<string, unknown>>('GET', this.path(`functions/registeredname/${kind}`));
    return typeof j[kind] === 'string' ? (j[kind] as string) : '';
  }

  async setRegisteredName(kind: RegisteredName, value: string): Promise<void> {
    await this.request('PUT', this.path(`functions/registeredname/${kind}`), { body: { [kind]: value } });
  }

  /** Met le boîtier à l'heure du téléphone. */
  async syncDateTime(now = new Date()): Promise<string> {
    const value = rfc1123WithOffset(now);
    await this.request('PUT', this.path('functions/datetime'), { body: { datetime: value, dst: false } });
    return value;
  }

  // ---------- Déclencheur manuel ----------

  /** Appui mi-course (verrouille mise au point et exposition), appui complet, ou relâchement. */
  async shutterButton(action: 'half_press' | 'full_press' | 'release', af = true): Promise<void> {
    await this.request('POST', this.path('shooting/control/shutterbutton/manual'), {
      body: { action, af },
      timeoutMs: 20000,
    });
  }

  /**
   * Pose longue : le boîtier doit être en M avec la vitesse sur "bulb". Le déclencheur est tenu enfoncé
   * pendant la durée demandée, puis relâché, même en cas d'erreur.
   */
  async bulb(seconds: number, shouldStop: () => boolean = () => false): Promise<void> {
    const all = await this.request<Record<string, unknown>>('GET', this.path('shooting/settings'));
    const tv = toSettingInfo(all['tv'])?.value;
    if (tv !== 'bulb') {
      throw new CcapiError(t('Pose longue impossible : la vitesse est {0}. Mets le boîtier en M et la vitesse sur Bulb.', tv ?? 'inconnue'));
    }
    await this.shutterButton('full_press', false);
    try {
      const end = Date.now() + seconds * 1000;
      while (Date.now() < end && !shouldStop()) await sleep(Math.min(250, end - Date.now()));
    } finally {
      await this.shutterButton('release', false).catch(() => this.releaseControls());
    }
  }

  // ---------- Niveau électronique ----------

  async angleInformation(action: 'start' | 'stop'): Promise<void> {
    await this.request('POST', this.path('shooting/liveview/angleinformation'), { body: { action }, retries: 1 });
  }

  /** Chemin CCAPI de la photo la plus récente sur la carte. */
  async lastPhotoPath(): Promise<string | null> {
    try {
      await this.pollEvents();
    } catch {
      // l'interrogation d'événements est facultative : on retombe sur le parcours de la carte
    }
    if (this.lastAdded) return this.lastAdded;
    const files = await this.listContents(20);
    return files.find((f) => f.kind === 'jpeg')?.path ?? null;
  }

  /** Dernière photo en taille écran (JPEG base64), pour l'afficher ou la montrer à l'IA. */
  async lastPhoto(): Promise<{ path: string; base64: string } | null> {
    const path = await this.lastPhotoPath();
    if (!path) return null;
    const base64 = await this.request<string>('GET', `${path}?kind=display`, { binary: true, timeoutMs: 20000 });
    return { path, base64 };
  }
}

export interface CameraEvent {
  /** Fichiers ajoutés sur la carte (chemins CCAPI). */
  added: string[];
  deleted: string[];
  /** Noms des éléments signalés comme changés (réglages, batterie, live view…). */
  changed: string[];
  battery?: string;
}

export type FileKind = 'jpeg' | 'raw' | 'video' | 'other';

export interface CardFile {
  path: string;
  name: string;
  kind: FileKind;
}

export interface CardStatus {
  capacityBytes?: number;
  freeBytes?: number;
  files?: number;
  shotsLeft?: number;
  videoSecondsLeft?: number;
  temperature?: string;
}

export type RegisteredName = 'author' | 'copyright' | 'ownername' | 'nickname';

export function fileKind(name: string): FileKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg';
  if (ext === 'cr3' || ext === 'cr2') return 'raw';
  if (ext === 'mp4' || ext === 'mov') return 'video';
  return 'other';
}

/** Format attendu par le boîtier : "Tue, 01 Jan 2019 01:23:45 +0900" (heure locale du téléphone). */
export function rfc1123WithOffset(d: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${days[d.getDay()]}, ${p(d.getDate())} ${months[d.getMonth()]} ${d.getFullYear()} ${p(d.getHours())}:${p(
    d.getMinutes(),
  )}:${p(d.getSeconds())} ${sign}${p(Math.floor(abs / 60))}${p(abs % 60)}`;
}
