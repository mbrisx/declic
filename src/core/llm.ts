import type { FetchLike } from './ccapi';
import { t } from '../i18n';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string | ContentBlock[]; is_error?: boolean }
  // Blocs de réflexion renvoyés par le modèle : à repasser tels quels pendant un tour d'outils.
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string };

export interface Message {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface LlmConfig {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

export interface LlmRequest {
  /** Partie fixe des instructions, mise en cache. */
  system: string;
  messages: Message[];
  tools?: ToolDef[];
  toolChoice?: { type: 'auto' | 'any' };
  maxTokens?: number;
}

export interface LlmUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface LlmResponse {
  content: ContentBlock[];
  stop_reason: string;
  usage?: LlmUsage;
}

export interface ModelInfo {
  id: string;
  display_name: string;
  line?: string | null;
  lifecycle?: string;
  created_at?: string;
}

const EPHEMERAL = { type: 'ephemeral' } as const;

export class LlmError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
  }
}

export const image = (base64: string): ContentBlock => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: base64 },
});

/** Appel direct à l'API Messages d'Anthropic depuis le téléphone. */
export async function callClaude(cfg: LlmConfig, req: LlmRequest): Promise<LlmResponse> {
  if (!cfg.apiKey) throw new LlmError(t('Clé API manquante : ajoute-la dans les réglages de l\'app.'));
  const doFetch: FetchLike = cfg.fetchImpl ?? ((input, init) => fetch(input, init));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  let res: Response;
  try {
    res = await doFetch(`${cfg.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: req.maxTokens ?? 1024,
        // Cache de prompt : outils et instructions sont identiques d'un appel à l'autre (point de cache explicite),
        // et le cache automatique avance avec la conversation (relu à 5 % du prix sur les modèles 5.5).
        cache_control: EPHEMERAL,
        system: [{ type: 'text', text: req.system, cache_control: EPHEMERAL }],
        messages: req.messages,
        ...(req.tools
          ? {
              tools: req.tools.map((t, i) => (i === req.tools!.length - 1 ? { ...t, cache_control: EPHEMERAL } : t)),
            }
          : {}),
        ...(req.toolChoice ? { tool_choice: req.toolChoice } : {}),
      }),
      signal: ctrl.signal,
    });
  } catch {
    throw new LlmError(t('L\'IA est injoignable : le téléphone a-t-il Internet en plus du Wi-Fi de l\'appareil ?'));
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: { message?: string } };
      if (j?.error?.message) message = j.error.message;
    } catch {
      // corps non JSON : on garde le code HTTP
    }
    throw new LlmError(`Erreur de l'IA : ${message}`, res.status);
  }
  return (await res.json()) as LlmResponse;
}

/** Modèles disponibles pour cette clé API, les plus récents d'abord. */
export async function listModels(cfg: { apiKey: string; baseUrl?: string; fetchImpl?: FetchLike }): Promise<ModelInfo[]> {
  if (!cfg.apiKey) throw new LlmError(t('Saisis d\'abord la clé API.'));
  const doFetch: FetchLike = cfg.fetchImpl ?? ((input, init) => fetch(input, init));
  const out: ModelInfo[] = [];
  let after: string | undefined;
  for (let page = 0; page < 5; page++) {
    let res: Response;
    try {
      res = await doFetch(
        `${cfg.baseUrl ?? 'https://api.anthropic.com'}/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`,
        { headers: { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' } },
      );
    } catch {
      throw new LlmError(t('Liste des modèles injoignable : le téléphone a-t-il Internet ?'));
    }
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const j = (await res.json()) as { error?: { message?: string } };
        if (j?.error?.message) message = j.error.message;
      } catch {
        // corps non JSON
      }
      throw new LlmError(t('Liste des modèles : {0}', message), res.status);
    }
    const j = (await res.json()) as { data?: ModelInfo[]; has_more?: boolean; last_id?: string };
    out.push(...(j.data ?? []).filter((m) => !m.lifecycle || m.lifecycle === 'active'));
    if (!j.has_more || !j.last_id) break;
    after = j.last_id;
  }
  return out;
}
