import { base64ToBytes, responseToBase64, sleep } from './base64';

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
    return "Authentification refusée : un compte est activé dans le menu Camera Control API du boîtier, et cette app ne gère pas les comptes. Désactive-le";
  }
  if (/out of focus/i.test(message)) return 'Mise au point impossible, photo non prise (Out of focus)';
  if (/mode not supported/i.test(message)) return 'Impossible dans le mode actuel du boîtier (Mode not supported)';
  if (/can not write to card/i.test(message)) return 'Écriture sur la carte impossible (Can not write to card)';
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
  return { image: { x, y, width, height }, frames };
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

/**
 * Client de la Camera Control API Canon (HTTP sur le Wi-Fi du boîtier).
 * Les requêtes sont sérialisées : le boîtier répond "busy" quand on le sollicite en parallèle.
 */
export class Ccapi {
  readonly baseUrl: string;
  private fetchImpl: FetchLike;
  private timeoutMs: number;
  private routes = new Map<string, string>();
  private chain: Promise<unknown> = Promise.resolve();
  private lastAdded: string | null = null;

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
          ? `Le boîtier ne répond pas (${this.baseUrl}). Vérifie le Wi-Fi et l'écran CCAPI de l'appareil.`
          : `Connexion au boîtier impossible (${this.baseUrl}).`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private request<T>(
    method: string,
    path: string,
    opts: { body?: unknown; binary?: boolean; retries?: number; timeoutMs?: number } = {},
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
          // 503 couvre aussi des refus définitifs (mise au point ratée, mode incompatible) : on ne réessaie que l'occupation passagère.
          if (res.status === 503 && attempt < retries && TRANSIENT.test(message)) {
            await sleep(250 * (attempt + 1));
            continue;
          }
          throw new CcapiError(`${explain(res.status, message)} (${method} ${path})`, res.status);
        }
        if (opts.binary) return (await responseToBase64(res)) as T;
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

  /** Lit la liste des fonctions du boîtier et choisit la version d'API de chaque route. */
  async connect(): Promise<{ routes: number }> {
    const root = await this.request<Record<string, unknown>>('GET', '/ccapi', { retries: 1 });
    this.routes.clear();
    const versions = Object.keys(root)
      .filter((k) => /^ver\d+$/.test(k))
      .sort((a, b) => parseInt(a.slice(3), 10) - parseInt(b.slice(3), 10));
    for (const ver of versions) {
      const list = root[ver];
      if (!Array.isArray(list)) continue;
      for (const entry of list as { url?: string; path?: string }[]) {
        const full = entry?.path ?? entry?.url;
        if (typeof full !== 'string') continue;
        const i = full.indexOf(`/ccapi/${ver}/`);
        if (i < 0) continue;
        const suffix = full.slice(i + `/ccapi/${ver}/`.length);
        // La version la plus ancienne suffit : on ne remplace pas une route déjà connue.
        if (!this.routes.has(suffix)) this.routes.set(suffix, full.slice(i));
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
      if (info) out.push({ name, ...info });
    }
    return out;
  }

  /** Change un réglage après l'avoir validé contre les valeurs que le boîtier accepte. */
  async setSetting(name: string, value: string): Promise<string> {
    const key = name.trim().toLowerCase();
    const path = `${this.path('shooting/settings')}/${key}`;
    const current = toSettingInfo(await this.request<unknown>('GET', path));
    if (!current) throw new CcapiError(`Réglage inconnu du boîtier : ${key}`);
    if (current.options.length === 0) {
      throw new CcapiError(
        `"${key}" n'est pas modifiable dans le mode actuel (molette de mode physique). Valeur actuelle : ${current.value}.`,
      );
    }
    const exact = matchOption(String(value), current.options);
    if (exact === null) {
      throw new CcapiError(`Valeur "${value}" refusée pour ${key}. Valeurs possibles : ${current.options.join(', ')}`);
    }
    try {
      await this.request('PUT', path, { body: { value: exact }, retries: 1 });
    } catch (e) {
      // Un autofocus resté actif bloque les réglages ("During shooting or recording") : on le relâche et on réessaie.
      if (!(e instanceof CcapiError) || e.status !== 503 || !/during shooting/i.test(e.message)) throw e;
      await this.releaseControls();
      await this.request('PUT', path, { body: { value: exact } });
    }
    return exact;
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
  async liveViewInfo(): Promise<LiveViewInfo> {
    const b64 = await this.request<string>('GET', `${this.path('shooting/liveview/flipdetail')}?kind=info`, {
      binary: true,
      retries: 2,
    });
    const info = parseLiveViewInfo(base64ToBytes(b64));
    if (!info) throw new CcapiError('Informations du live view illisibles.');
    return info;
  }

  /**
   * Place le collimateur AF sur un point de l'image live view.
   * nx et ny vont de 0 à 1 (0,0 = coin haut gauche de l'image).
   */
  async setAfPoint(nx: number, ny: number): Promise<{ x: number; y: number }> {
    if (!this.supports('shooting/liveview/afframeposition')) {
      throw new CcapiError("Ce boîtier n'annonce pas le placement du collimateur AF.");
    }
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new CcapiError('Point de mise au point invalide.');
    const info = await this.liveViewInfo();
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

  /** Chemin CCAPI de la photo la plus récente sur la carte. */
  async lastPhotoPath(): Promise<string | null> {
    try {
      const ev = await this.request<{ addedcontents?: unknown }>('GET', `${this.path('event/polling')}?continue=off`, {
        retries: 1,
      });
      if (Array.isArray(ev.addedcontents)) {
        const jpgs = ev.addedcontents.filter((x): x is string => typeof x === 'string' && /\.jpe?g$/i.test(x));
        if (jpgs.length > 0) this.lastAdded = this.toPath(jpgs[jpgs.length - 1]);
      }
    } catch {
      // l'interrogation d'événements est facultative : on retombe sur le parcours de la carte
    }
    if (this.lastAdded) return this.lastAdded;

    const storages = Ccapi.urls(await this.request<unknown>('GET', this.path('contents')));
    for (const storage of storages.reverse()) {
      const dirs = Ccapi.urls(await this.request<unknown>('GET', this.toPath(storage)));
      for (const dir of dirs.reverse()) {
        const dirPath = this.toPath(dir);
        let page = 1;
        try {
          const n = await this.request<{ pagenumber?: number }>('GET', `${dirPath}?type=jpeg&kind=number`);
          if (typeof n.pagenumber === 'number' && n.pagenumber > 0) page = n.pagenumber;
        } catch {
          // boîtier sans pagination : la première page suffit
        }
        const files = Ccapi.urls(await this.request<unknown>('GET', `${dirPath}?type=jpeg&page=${page}`));
        if (files.length > 0) return this.toPath(files[files.length - 1]);
      }
    }
    return null;
  }

  /** Dernière photo en taille écran (JPEG base64), pour l'afficher ou la montrer à l'IA. */
  async lastPhoto(): Promise<{ path: string; base64: string } | null> {
    const path = await this.lastPhotoPath();
    if (!path) return null;
    const base64 = await this.request<string>('GET', `${path}?kind=display`, { binary: true, timeoutMs: 20000 });
    return { path, base64 };
  }
}
