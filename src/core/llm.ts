import type { FetchLike } from './ccapi';

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string | ContentBlock[]; is_error?: boolean };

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
  system: string;
  messages: Message[];
  tools?: ToolDef[];
  toolChoice?: { type: 'auto' | 'any' };
  maxTokens?: number;
}

export interface LlmResponse {
  content: ContentBlock[];
  stop_reason: string;
}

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
  if (!cfg.apiKey) throw new LlmError("Clé API manquante : ajoute-la dans les réglages de l'app.");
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
        system: req.system,
        messages: req.messages,
        ...(req.tools ? { tools: req.tools } : {}),
        ...(req.toolChoice ? { tool_choice: req.toolChoice } : {}),
      }),
      signal: ctrl.signal,
    });
  } catch {
    throw new LlmError("L'IA est injoignable : le téléphone a-t-il Internet en plus du Wi-Fi de l'appareil ?");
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
