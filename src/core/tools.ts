import { sleep } from './base64';
import { histogramStats, type CardFile, type Ccapi } from './ccapi';
import type { LiveView } from './liveview';
import { image, type ContentBlock, type ToolDef } from './llm';

export interface AutoController {
  start(instruction: string, opts?: { intervalS?: number; maxShots?: number }): string;
  stop(): string;
  describe(): string;
}

export interface TimelapseController {
  start(opts: { intervalS?: number; count?: number; maxMinutes?: number; bulbS?: number; af?: boolean }): string;
  stop(): string;
  describe(): string;
}

export interface ToolContext {
  cam: Ccapi;
  live: LiveView;
  auto: AutoController;
  timelapse?: TimelapseController;
  /** Copie un fichier de la carte dans la galerie du téléphone (absent hors de l'app). */
  saveToPhone?: (path: string, size: 'display' | 'main') => Promise<string>;
  /** Appelé après chaque action visible (photo prise, réglage changé) pour rafraîchir l'écran. */
  onAction?: (kind: 'shot' | 'setting' | 'other', detail: string) => void;
}

export type ToolOutput = string | ContentBlock[];

export const TOOLS: ToolDef[] = [
  {
    name: 'get_camera_status',
    description:
      "Lit l'état du boîtier : mode de la molette, batterie, objectif, et pour chaque réglage sa valeur actuelle et la liste exacte des valeurs acceptées. À appeler avant de modifier un réglage.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'set_setting',
    description:
      "Change un réglage du boîtier. name est le nom CCAPI (av = ouverture, tv = vitesse, iso, exposure = correction d'exposition, wb, colortemperature, afmethod, drive, metering, stillimagequality, picturestyle, aeb). value doit être une des valeurs listées par get_camera_status ; un réglage sans valeurs possibles n'est pas modifiable à distance.",
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string' }, value: { type: 'string' } },
      required: ['name', 'value'],
    },
  },
  {
    name: 'get_detail_settings',
    description:
      "Lit les réglages détaillés : décalage de balance des blancs (wbshift : ba bleu/ambre, mg magenta/vert), paramètres des styles d'image (picturestyle/<style> : netteté, contraste, saturation, teinte), qualité d'image (stillimagequality : raw, jpeg), sous-réglages du son. Donne pour chaque champ sa valeur et ses valeurs ou bornes possibles.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'set_detail_setting',
    description:
      "Change un champ d'un réglage détaillé lu avec get_detail_settings. path est le chemin (ex. wbshift, picturestyle/standard, stillimagequality, soundrecording/level), field le nom du champ (ex. mg, contrast, raw) ou null pour un réglage à valeur unique, value la nouvelle valeur.",
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        field: { type: ['string', 'null'] },
        value: { type: ['string', 'number'] },
      },
      required: ['path', 'value'],
    },
  },
  {
    name: 'take_photo',
    description:
      "Déclenche. count permet une rafale lente (1 à 10 photos), interval_s l'intervalle entre deux photos. af=false déclenche sans refaire la mise au point.",
    input_schema: {
      type: 'object',
      properties: {
        af: { type: 'boolean' },
        count: { type: 'integer', minimum: 1, maximum: 10 },
        interval_s: { type: 'number', minimum: 0, maximum: 60 },
      },
    },
  },
  {
    name: 'look_live_view',
    description:
      "Renvoie l'image actuelle du viseur (live view) pour juger du cadrage, de l'exposition ou de la scène.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'review_last_photo',
    description: 'Renvoie la dernière photo enregistrée sur la carte, pour la vérifier ou la critiquer.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'focus',
    description:
      "Mise au point. action 'auto' lance l'autofocus. 'near' ou 'far' déplace la mise au point manuellement, avec step de 1 (fin) à 3 (large).",
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['auto', 'near', 'far'] },
        step: { type: 'integer', minimum: 1, maximum: 3 },
      },
      required: ['action'],
    },
  },
  {
    name: 'focus_on_point',
    description:
      "Place le collimateur AF sur un point précis de l'image du live view puis lance l'autofocus. x va de 0 (bord gauche) à 1 (bord droit), y de 0 (haut) à 1 (bas). À utiliser après look_live_view pour viser un sujet précis (un visage, un animal, un objet).",
    input_schema: {
      type: 'object',
      properties: {
        x: { type: 'number', minimum: 0, maximum: 1 },
        y: { type: 'number', minimum: 0, maximum: 1 },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'record_video',
    description: "Démarre ou arrête l'enregistrement vidéo (le boîtier doit être en mode vidéo).",
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['start', 'stop'] } },
      required: ['action'],
    },
  },
  {
    name: 'list_photos',
    description:
      'Liste les fichiers de la carte, les plus récents d’abord (nom et type : jpeg, raw, video). limit : nombre maximal (20 par défaut).',
    input_schema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } },
  },
  {
    name: 'view_photo',
    description: "Renvoie l'image d'une photo JPEG de la carte (taille écran) d'après son nom de fichier, pour la juger ou la comparer.",
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'send_to_phone',
    description:
      "Copie des photos de la carte dans l'album « Déclic » du téléphone. size : 'display' (taille écran, rapide) ou 'main' (fichier d'origine, plus lent).",
    input_schema: {
      type: 'object',
      properties: {
        names: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 30 },
        size: { type: 'string', enum: ['display', 'main'] },
      },
      required: ['names'],
    },
  },
  {
    name: 'rate_photo',
    description: "Note une photo de la carte de 1 à 5 étoiles (ou 'off' pour retirer la note), et peut la protéger contre l'effacement.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        rating: { type: 'string', enum: ['off', '1', '2', '3', '4', '5'] },
        protect: { type: 'boolean' },
      },
      required: ['name'],
    },
  },
  {
    name: 'get_histogram',
    description:
      "Mesure l'exposition sur le live view : luminosité moyenne et médiane (0 à 255) et part des noirs bouchés et des blancs brûlés en %. Plus fiable que l'image pour régler l'exposition.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_level',
    description: "Niveau électronique : inclinaison gauche/droite (roulis) et avant/arrière (tangage) du boîtier, en degrés.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'shutter_half_press',
    description:
      "Appuie à mi-course : fait la mise au point (si af=true) et verrouille mise au point et exposition, jusqu'à take_photo avec af=false ou shutter_release. Utile pour viser un sujet puis recadrer.",
    input_schema: { type: 'object', properties: { af: { type: 'boolean' } } },
  },
  {
    name: 'shutter_release',
    description: 'Relâche le déclencheur (annule un appui à mi-course ou une pose en cours).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'long_exposure',
    description:
      'Pose longue de N secondes (1 à 900). Le boîtier doit être en M avec la vitesse sur Bulb : sinon, dis à l’utilisateur de le régler sur le boîtier.',
    input_schema: { type: 'object', properties: { seconds: { type: 'number', minimum: 1, maximum: 900 } }, required: ['seconds'] },
  },
  {
    name: 'start_timelapse',
    description:
      "Lance un time-lapse : une photo toutes les interval_s secondes, sans appel à l'IA par photo. count : nombre de photos (0 = jusqu'à max_minutes). bulb_s : pose longue par photo (boîtier en M et Bulb). af : refaire la mise au point à chaque photo (non par défaut). Pour corriger l'exposition pendant la série, lance aussi start_auto_mode avec une consigne d'exposition sans déclenchement.",
    input_schema: {
      type: 'object',
      properties: {
        interval_s: { type: 'number', minimum: 1, maximum: 3600 },
        count: { type: 'integer', minimum: 0, maximum: 10000 },
        max_minutes: { type: 'number', minimum: 1, maximum: 1440 },
        bulb_s: { type: 'number', minimum: 0, maximum: 900 },
        af: { type: 'boolean' },
      },
      required: ['interval_s'],
    },
  },
  {
    name: 'stop_timelapse',
    description: 'Arrête le time-lapse en cours.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'camera_function',
    description:
      "Fonctions du boîtier. action 'sync_time' : met le boîtier à l'heure du téléphone. 'set_name' : kind (author, copyright, ownername, nickname) et value, inscrits dans les photos. 'set' : name (beep, displayoff, autopoweroff) et value parmi les valeurs du boîtier. 'read' : lit ces fonctions.",
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['sync_time', 'set_name', 'set', 'read'] },
        kind: { type: 'string', enum: ['author', 'copyright', 'ownername', 'nickname'] },
        name: { type: 'string', enum: ['beep', 'displayoff', 'autopoweroff'] },
        value: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'start_auto_mode',
    description:
      "Lance le mode auto par vision : l'IA regarde le live view à intervalle régulier et applique la consigne (déclencher quand une condition est remplie, corriger l'exposition, etc.). instruction doit être autonome et précise. Le mode s'arrête seul après max_shots photos.",
    input_schema: {
      type: 'object',
      properties: {
        instruction: { type: 'string' },
        interval_s: { type: 'number', minimum: 1, maximum: 60 },
        max_shots: { type: 'integer', minimum: 1, maximum: 100 },
      },
      required: ['instruction'],
    },
  },
  {
    name: 'stop_auto_mode',
    description: 'Arrête le mode auto par vision.',
    input_schema: { type: 'object', properties: {} },
  },
];

function clamp(n: unknown, min: number, max: number, fallback: number): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  return Math.min(max, Math.max(min, v));
}

export async function executeTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolOutput> {
  switch (name) {
    case 'get_camera_status': {
      const s = await ctx.cam.status();
      return JSON.stringify({
        modele: s.model,
        mode_molette: s.mode,
        batterie: s.battery,
        objectif: s.lens,
        mode_auto: ctx.auto.describe(),
        time_lapse: ctx.timelapse?.describe() ?? 'indisponible',
        carte: await ctx.cam.cardStatus().catch(() => ({})),
        reglages: Object.fromEntries(
          Object.entries(s.settings).map(([k, v]) => [k, { valeur: v.value, valeurs_possibles: v.options }]),
        ),
      });
    }
    case 'set_setting': {
      const applied = await ctx.cam.setSetting(String(input.name ?? ''), String(input.value ?? ''));
      const detail = `${String(input.name)} = ${applied}`;
      ctx.onAction?.('setting', detail);
      return `OK : ${detail}`;
    }
    case 'get_detail_settings': {
      const details = await ctx.cam.detailSettings();
      return JSON.stringify(
        details.map((d) => ({
          path: d.path,
          champs: d.fields.map((f) =>
            f.kind === 'range'
              ? { field: f.key, valeur: f.value, min: f.min, max: f.max, pas: f.step }
              : f.kind === 'list'
                ? { field: f.key, valeur: f.value, valeurs_possibles: f.options }
                : { field: f.key, valeur: f.value, modifiable: false },
          ),
        })),
      );
    }
    case 'set_detail_setting': {
      const path = String(input.path ?? '');
      const field = input.field === null || input.field === undefined || input.field === '' ? null : String(input.field);
      const raw = input.value;
      const value = typeof raw === 'number' ? raw : String(raw ?? '');
      const applied = await ctx.cam.setDetail(path, field, value);
      const detail = `${path}${field ? `.${field}` : ''} = ${applied}`;
      ctx.onAction?.('setting', detail);
      return `OK : ${detail}`;
    }
    case 'take_photo': {
      const count = Math.round(clamp(input.count, 1, 10, 1));
      const interval = clamp(input.interval_s, 0, 60, 0);
      const af = input.af !== false;
      for (let i = 0; i < count; i++) {
        if (i > 0 && interval > 0) await sleep(interval * 1000);
        await ctx.cam.shoot(af);
        ctx.onAction?.('shot', `photo ${i + 1}/${count}`);
      }
      return count === 1 ? 'Photo prise.' : `${count} photos prises.`;
    }
    case 'look_live_view': {
      const frame = await ctx.live.frame(800);
      return [{ type: 'text', text: 'Image actuelle du live view :' }, image(frame)];
    }
    case 'review_last_photo': {
      const photo = await ctx.cam.lastPhoto();
      if (!photo) return 'Aucune photo JPEG trouvée sur la carte.';
      return [{ type: 'text', text: `Dernière photo (${photo.path.split('/').pop()}) :` }, image(photo.base64)];
    }
    case 'focus': {
      if (input.action === 'auto') {
        const result = await ctx.cam.autofocus();
        return result === 'ok' ? 'Mise au point faite.' : result === 'failed' ? 'Mise au point échouée.' : 'Autofocus lancé, résultat inconnu.';
      }
      const dir = input.action === 'near' ? 'near' : 'far';
      const step = Math.round(clamp(input.step, 1, 3, 2)) as 1 | 2 | 3;
      await ctx.cam.driveFocus(dir, step);
      return `Mise au point déplacée (${dir}, pas ${step}).`;
    }
    case 'focus_on_point': {
      const x = clamp(input.x, 0, 1, 0.5);
      const y = clamp(input.y, 0, 1, 0.5);
      const pos = await ctx.cam.setAfPoint(x, y);
      const result = await ctx.cam.autofocus();
      const verdict =
        result === 'ok'
          ? 'mise au point confirmée par le boîtier'
          : result === 'failed'
            ? 'mise au point échouée (sujet peu contrasté ou trop sombre ?)'
            : 'résultat de la mise au point non communiqué par le boîtier';
      ctx.onAction?.('other', `collimateur AF en ${pos.x}, ${pos.y}`);
      return `Collimateur AF placé à ${Math.round(x * 100)} % en largeur et ${Math.round(y * 100)} % en hauteur ; ${verdict}. Pour déclencher sans refaire la mise au point, utilise take_photo avec af=false.`;
    }
    case 'record_video': {
      const action = input.action === 'stop' ? 'stop' : 'start';
      await ctx.cam.record(action);
      ctx.onAction?.('other', `vidéo ${action}`);
      return action === 'start' ? 'Enregistrement démarré.' : 'Enregistrement arrêté.';
    }
    case 'list_photos': {
      const limit = Math.round(clamp(input.limit, 1, 200, 20));
      const files = await ctx.cam.listContents(limit);
      return files.length === 0 ? 'Aucun fichier sur la carte.' : JSON.stringify(files.map((f) => ({ nom: f.name, type: f.kind })));
    }
    case 'view_photo': {
      const file = await findFile(ctx, String(input.name ?? ''));
      if (file.kind !== 'jpeg') return `${file.name} n'est pas un JPEG : impossible de l'afficher.`;
      return [{ type: 'text', text: `${file.name} :` }, image(await ctx.cam.preview(file.path, 'display'))];
    }
    case 'send_to_phone': {
      if (!ctx.saveToPhone) throw new Error("Transfert vers le téléphone indisponible.");
      const size = input.size === 'main' ? 'main' : 'display';
      const names = Array.isArray(input.names) ? input.names.map(String) : [];
      const files = await ctx.cam.listContents(500);
      const done: string[] = [];
      const failed: string[] = [];
      for (const name of names) {
        const file = files.find((f) => f.name.toLowerCase() === name.toLowerCase());
        if (!file) {
          failed.push(`${name} (introuvable)`);
          continue;
        }
        try {
          await ctx.saveToPhone(file.path, size);
          done.push(file.name);
        } catch (e) {
          failed.push(`${file.name} (${e instanceof Error ? e.message : String(e)})`);
        }
      }
      if (done.length) ctx.onAction?.('other', `${done.length} photo(s) envoyée(s) sur le téléphone`);
      return `Copiées dans l'album Déclic : ${done.join(', ') || 'aucune'}.${failed.length ? ` Échecs : ${failed.join(' ; ')}.` : ''}`;
    }
    case 'rate_photo': {
      const file = await findFile(ctx, String(input.name ?? ''));
      const parts: string[] = [];
      if (typeof input.rating === 'string') {
        await ctx.cam.modifyContent(file.path, 'rating', input.rating);
        parts.push(input.rating === 'off' ? 'note retirée' : `${input.rating} étoile(s)`);
      }
      if (typeof input.protect === 'boolean') {
        await ctx.cam.modifyContent(file.path, 'protect', input.protect ? 'enable' : 'disable');
        parts.push(input.protect ? 'protégée' : 'protection retirée');
      }
      return `${file.name} : ${parts.join(', ') || 'rien à changer'}.`;
    }
    case 'get_histogram': {
      const info = await ctx.live.info();
      const stats = info.histogram?.[0] ? histogramStats(info.histogram[0]) : null;
      if (!stats) return "Histogramme indisponible (live view arrêté ?).";
      return JSON.stringify({
        luminosite_moyenne: stats.mean,
        mediane: stats.median,
        noirs_bouches_pct: stats.shadowsClipped,
        blancs_brules_pct: stats.highlightsClipped,
      });
    }
    case 'get_level': {
      await ctx.cam.angleInformation('start').catch(() => undefined);
      await sleep(300);
      const info = await ctx.live.info();
      if (!info.angle) return 'Niveau électronique indisponible sur ce boîtier ou dans ce mode.';
      return JSON.stringify({ roulis_deg: info.angle.roll, tangage_deg: info.angle.pitch });
    }
    case 'shutter_half_press': {
      await ctx.cam.shutterButton('half_press', input.af !== false);
      return 'Déclencheur à mi-course : mise au point et exposition verrouillées.';
    }
    case 'shutter_release': {
      await ctx.cam.shutterButton('release', false);
      return 'Déclencheur relâché.';
    }
    case 'long_exposure': {
      const seconds = clamp(input.seconds, 1, 900, 1);
      await ctx.cam.bulb(seconds);
      ctx.onAction?.('shot', `pose longue de ${seconds} s`);
      return `Pose longue de ${seconds} s terminée.`;
    }
    case 'start_timelapse': {
      if (!ctx.timelapse) throw new Error('Time-lapse indisponible.');
      return ctx.timelapse.start({
        intervalS: typeof input.interval_s === 'number' ? input.interval_s : undefined,
        count: typeof input.count === 'number' ? input.count : undefined,
        maxMinutes: typeof input.max_minutes === 'number' ? input.max_minutes : undefined,
        bulbS: typeof input.bulb_s === 'number' ? input.bulb_s : undefined,
        af: typeof input.af === 'boolean' ? input.af : undefined,
      });
    }
    case 'stop_timelapse': {
      if (!ctx.timelapse) throw new Error('Time-lapse indisponible.');
      return ctx.timelapse.stop();
    }
    case 'camera_function': {
      switch (input.action) {
        case 'sync_time':
          return `Boîtier mis à l'heure : ${await ctx.cam.syncDateTime()}.`;
        case 'set_name': {
          const kind = String(input.kind ?? '') as 'author' | 'copyright' | 'ownername' | 'nickname';
          if (!['author', 'copyright', 'ownername', 'nickname'].includes(kind)) throw new Error('kind manquant.');
          await ctx.cam.setRegisteredName(kind, String(input.value ?? ''));
          return `${kind} = ${String(input.value ?? '')}`;
        }
        case 'set': {
          const name = String(input.name ?? '') as 'beep' | 'displayoff' | 'autopoweroff';
          if (!['beep', 'displayoff', 'autopoweroff'].includes(name)) throw new Error('name manquant.');
          return `${name} = ${await ctx.cam.setFunctionSetting(name, String(input.value ?? ''))}`;
        }
        default: {
          const out: Record<string, unknown> = {};
          for (const name of ['beep', 'displayoff', 'autopoweroff'] as const) {
            out[name] = await ctx.cam.functionSetting(name).catch(() => null);
          }
          for (const kind of ['author', 'copyright'] as const) {
            out[kind] = await ctx.cam.registeredName(kind).catch(() => null);
          }
          return JSON.stringify(out);
        }
      }
    }
    case 'start_auto_mode': {
      const instruction = String(input.instruction ?? '').trim();
      if (!instruction) throw new Error('Consigne vide.');
      return ctx.auto.start(instruction, {
        intervalS: typeof input.interval_s === 'number' ? input.interval_s : undefined,
        maxShots: typeof input.max_shots === 'number' ? input.max_shots : undefined,
      });
    }
    case 'stop_auto_mode':
      return ctx.auto.stop();
    default:
      throw new Error(`Outil inconnu : ${name}`);
  }
}

async function findFile(ctx: ToolContext, name: string): Promise<CardFile> {
  const wanted = name.trim().toLowerCase();
  if (!wanted) throw new Error('Nom de fichier manquant.');
  const files = await ctx.cam.listContents(500);
  const file = files.find((f) => f.name.toLowerCase() === wanted) ?? files.find((f) => f.name.toLowerCase().startsWith(wanted));
  if (!file) throw new Error(`Fichier introuvable sur la carte : ${name}`);
  return file;
}
