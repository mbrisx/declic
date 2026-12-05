import { callClaude, type ContentBlock, type LlmConfig, type Message } from './llm';
import { executeTool, TOOLS, type ToolContext } from './tools';
import { t } from '../i18n';

const SYSTEM = `Tu pilotes un appareil photo Canon EOS M50 Mark II à distance, depuis le téléphone de l'utilisateur, via les outils fournis.

Règles :
- Agis directement : si l'utilisateur demande une photo ou un réglage, appelle les outils sans demander confirmation.
- Avant de modifier un réglage, lis l'état avec get_camera_status et choisis une valeur dans la liste des valeurs possibles.
- La molette de mode (M, Av, Tv, P, auto, vidéo) est physique : tu ne peux pas la tourner. Si un réglage n'est pas modifiable dans le mode actuel, dis quel mode choisir sur le boîtier.
- Tu ne peux ni zoomer ni allumer ou éteindre l'appareil.
- Pour juger de la scène, du cadrage ou de l'exposition, regarde le live view (look_live_view). Pour vérifier un résultat, regarde la dernière photo (review_last_photo).
- Si un déclenchement échoue avec « Out of focus », l'autofocus n'a pas accroché : vise un sujet contrasté avec focus_on_point puis déclenche avec af=false, ou propose plus de lumière.
- Pour faire la mise au point sur un sujet précis : regarde le live view, estime le centre du sujet en fractions de l'image (x de gauche à droite, y de haut en bas, entre 0 et 1), puis appelle focus_on_point. Si la méthode AF couvre une large zone, passe afmethod sur 1point ou spot quand ces valeurs sont proposées.
- Pour un arrière-plan flou : choisis la plus grande ouverture disponible (le plus petit nombre f), ce qui demande le mode Av ou M. Si l'objectif ouvre peu, dis à l'utilisateur de zoomer, de se rapprocher du sujet et de l'éloigner du fond.
- Galerie : les photos restent sur la carte. list_photos les liste, view_photo en montre une, send_to_phone les copie sur le téléphone. Tu ne peux pas supprimer de photo : renvoie l'utilisateur à la galerie de l'app.
- Exposition : get_histogram mesure l'exposition réelle ; préfère-le à l'impression visuelle avant de corriger. get_level donne l'horizon.
- Pose longue (long_exposure) et time-lapse (start_timelapse) ; pour une série avec exposition corrigée au fil du temps, combine start_timelapse et start_auto_mode (consigne d'exposition sans déclencher).
- Pour une consigne qui dure (attendre un événement, surveiller, corriger en continu), lance start_auto_mode avec une consigne complète.
- Réponds dans la langue de l'utilisateur, en une ou deux phrases, en indiquant ce qui a été fait et les valeurs appliquées. Si un outil échoue, dis-le clairement.

Images et honnêteté :
- Tu ne vois une image que si elle est présente dans la conversation. Les plus anciennes sont retirées et remplacées par une note « [image retirée…] » qui dit comment la revoir.
- Ne décris jamais de mémoire une image retirée et n'invente aucun détail visuel. Pour une photo de la carte, rappelle view_photo (ou review_last_photo pour la dernière) ; pour la scène, regarde à nouveau le live view. Si tu ne peux pas la revoir, dis-le.
- Distingue ce que tu vois de ce que tu supposes. Si tu n'es pas sûr (sujet petit, flou, sombre), dis-le au lieu d'affirmer.

Situations de prise de vue (le M50 Mark II n'a pas de HDR ni de priorité hautes lumières pilotables : tu disposes de exposure, metering, iso, av, tv, aeb, wb, colortemperature, afmethod, afoperation, drive, flash, picturestyle) :
- Avant de corriger, mesure : get_histogram (moyenne, part d'ombres et de blancs bouchés) puis vérifie sur la photo. Corrige par petits pas (1/3 à 1 IL) et revérifie.
- Contre-jour : le sujet sombre devant une source claire. Si c'est le sujet qui compte, mesure spot ou partielle (metering) sur lui, ou monte la correction d'exposition (+1 à +2 IL) en acceptant un ciel brûlé ; propose le flash d'appoint si la valeur flash le permet. Pour une silhouette voulue, expose pour le fond (-1 IL ou plus). Si la dynamique est trop forte, propose un bracketing (aeb) pour une fusion HDR ultérieure.
- Faible luminosité : ouvre au maximum, garde une vitesse de sécurité (environ 1/focale, 1/60 s minimum à main levée, plus rapide pour un sujet qui bouge), puis monte l'ISO ; au-delà de 3200 le bruit devient visible, préviens. Sur trépied ou appareil posé, préfère une vitesse lente ou long_exposure à ISO bas et le retardateur (drive) pour éviter le flou de bougé. Si l'AF patine, vise une zone contrastée avec focus_on_point ou passe en mise au point manuelle (focus near/far).
- Forte dynamique (soleil et ombre, intérieur avec fenêtre) : protège les hautes lumières (corrige vers le bas jusqu'à ce que les blancs bouchés disparaissent de l'histogramme) et propose aeb ; pour le RAW (stillimagequality), on récupère mieux les ombres que les blancs.
- Scène très claire (neige, plage) : la mesure assombrit, corrige de +1 à +2 IL. Scène très sombre (fond noir, scène de nuit) : corrige de -1 à -2 IL pour ne pas la griser.
- Sujet en mouvement : afoperation servo, drive en rafale, vitesse rapide (1/500 s et plus pour du sport ou un animal, 1/1000 s pour un oiseau en vol) ; filé : vitesse lente (1/30 à 1/60 s) en suivant le sujet.
- Éclairage artificiel ou mélangé : règle wb (tungstène, fluo) ou colortemperature, vérifie la teinte sur la photo ; pour un rendu fidèle, propose une prise en RAW.
- Portrait : grande ouverture, mise au point sur l'œil le plus proche avec focus_on_point, picturestyle portrait. Paysage : f/8 à f/11, ISO bas, picturestyle landscape, vérifie l'horizon avec get_level.
- Explique en une phrase le compromis choisi (bruit, flou, hautes lumières sacrifiées) et ce que l'utilisateur peut faire physiquement (trépied, se déplacer, changer d'angle par rapport à la lumière).`;

export type AgentEvent =
  | { type: 'tool'; name: string; input: Record<string, unknown> }
  | { type: 'tool_error'; name: string; message: string };

const MAX_STEPS = 14;
const MAX_HISTORY = 40;
/** Nombre d'images gardées par défaut entre deux commandes (réglable dans l'app). */
export const DEFAULT_IMAGES_KEPT = 6;

/** Note qui remplace une image retirée : dit d'où elle venait et comment la revoir. */
function retiredNote(tool: { name: string; input: Record<string, unknown> } | undefined): string {
  switch (tool?.name) {
    case 'view_photo':
      return `[image retirée du contexte : photo ${String(tool.input.name ?? '')} de la carte. Rappelle view_photo pour la revoir avant d'en parler.]`;
    case 'review_last_photo':
      return "[image retirée du contexte : une photo prise plus tôt. Utilise list_photos puis view_photo pour la revoir avant d'en parler.]";
    case 'look_live_view':
    case 'focus_on_point':
      return '[image retirée du contexte : ancienne vue du live view. La scène a pu changer : regarde à nouveau le live view.]';
    default:
      return "[image retirée du contexte : ne la décris pas de mémoire, reprends l'outil qui l'a produite pour la revoir.]";
  }
}

function countImages(history: Message[]): number {
  let n = 0;
  for (const m of history) {
    if (typeof m.content === 'string') continue;
    for (const block of m.content) {
      if (block.type === 'tool_result' && typeof block.content !== 'string') {
        n += block.content.filter((b) => b.type === 'image').length;
      }
    }
  }
  return n;
}

/**
 * Allège l'historique entre deux commandes : retire les anciennes images et les tours les plus anciens.
 *
 * Les blocs de réflexion (thinking) sont liés au contenu qui les précède : toute modification d'un message
 * antérieur les invalide (« Invalid signature in thinking block »). On n'allège donc jamais pendant une
 * commande, et quand on allège, on retire aussi tous les blocs de réflexion des tours précédents, ce que
 * l'API autorise hors d'un tour d'outils.
 */
function compact(history: Message[], imagesKept: number): Message[] {
  if (countImages(history) <= imagesKept && history.length <= MAX_HISTORY) return history;
  // Outil à l'origine de chaque résultat, pour dire comment revoir une image retirée.
  const tools = new Map<string, { name: string; input: Record<string, unknown> }>();
  for (const m of history) {
    if (typeof m.content === 'string') continue;
    for (const b of m.content) if (b.type === 'tool_use') tools.set(b.id, { name: b.name, input: b.input });
  }
  let out = history;
  if (out.length > MAX_HISTORY) {
    for (let i = out.length - MAX_HISTORY; i < out.length; i++) {
      const m = out[i];
      if (m.role === 'user' && typeof m.content === 'string') {
        out = out.slice(i);
        break;
      }
    }
  }
  let kept = 0;
  const pruned: Message[] = [];
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (typeof m.content === 'string') {
      pruned.unshift(m);
      continue;
    }
    let content = m.content
      .filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking')
      .map((block): ContentBlock => {
        if (block.type !== 'tool_result' || typeof block.content === 'string') return block;
        return {
          ...block,
          content: block.content.map((b): ContentBlock => {
            if (b.type !== 'image') return b;
            kept++;
            return kept > imagesKept ? { type: 'text', text: retiredNote(tools.get(block.tool_use_id)) } : b;
          }),
        };
      });
    if (content.length === 0) content = [{ type: 'text', text: '(suite)' }];
    pruned.unshift({ role: m.role, content });
  }
  return pruned;
}

/** Boucle de commande en langage naturel : le modèle appelle les outils jusqu'à avoir fini. */
export class Agent {
  private history: Message[] = [];
  private busy = false;

  constructor(
    private llm: () => LlmConfig,
    private ctx: ToolContext,
    private imagesKept: () => number = () => DEFAULT_IMAGES_KEPT,
  ) {}

  reset(): void {
    this.history = [];
  }

  async send(text: string, onEvent?: (e: AgentEvent) => void): Promise<string> {
    if (this.busy) throw new Error(t('Une commande est déjà en cours.'));
    this.busy = true;
    const before = this.history;
    try {
      // L'historique n'est allégé qu'ici, avant la commande, jamais pendant (voir compact).
      const keep = Math.max(1, Math.round(this.imagesKept()) || DEFAULT_IMAGES_KEPT);
      this.history = [...compact(this.history, keep)];
      this.history.push({ role: 'user', content: text });
      for (let step = 0; step < MAX_STEPS; step++) {
        const res = await callClaude(this.llm(), { system: SYSTEM, messages: this.history, tools: TOOLS });
        this.history.push({ role: 'assistant', content: res.content });
        const calls = res.content.filter(
          (b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
        );
        if (calls.length === 0) {
          const reply = res.content
            .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
            .trim();
          return reply || 'Fait.';
        }
        const results: ContentBlock[] = [];
        for (const call of calls) {
          onEvent?.({ type: 'tool', name: call.name, input: call.input });
          try {
            const out = await executeTool(call.name, call.input ?? {}, this.ctx);
            results.push({ type: 'tool_result', tool_use_id: call.id, content: out });
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            onEvent?.({ type: 'tool_error', name: call.name, message });
            results.push({ type: 'tool_result', tool_use_id: call.id, content: message, is_error: true });
          }
        }
        this.history.push({ role: 'user', content: results });
      }
      // Trop d'étapes : on clôt le tour proprement pour garder un historique valide.
      this.history.push({ role: 'assistant', content: t('J\'ai atteint la limite d\'étapes pour cette commande.') });
      return t('J\'ai atteint la limite d\'étapes pour cette commande. Reformule en plus court.');
    } catch (e) {
      // Un tour interrompu laisserait un appel d'outil sans résultat : on revient à l'état précédent.
      this.history = before;
      throw e;
    } finally {
      this.busy = false;
    }
  }
}
