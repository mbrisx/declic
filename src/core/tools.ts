import { sleep } from './base64';
import type { Ccapi } from './ccapi';
import type { LiveView } from './liveview';
import { image, type ContentBlock, type ToolDef } from './llm';

export interface AutoController {
  start(instruction: string, opts?: { intervalS?: number; maxShots?: number }): string;
  stop(): string;
  describe(): string;
}

export interface ToolContext {
  cam: Ccapi;
  live: LiveView;
  auto: AutoController;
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
