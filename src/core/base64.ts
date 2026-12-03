const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Encodage base64 en JS pur (pas de Buffer ni de btoa garantis sous React Native). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const n = bytes.length;
  for (let i = 0; i < n; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < n ? bytes[i + 1] : 0;
    const b2 = i + 2 < n ? bytes[i + 2] : 0;
    out += ALPHABET[b0 >> 2];
    out += ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < n ? ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < n ? ALPHABET[b2 & 63] : '=';
  }
  return out;
}

/** Décodage base64 en JS pur. */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = ALPHABET.indexOf(clean[i]);
    const c1 = ALPHABET.indexOf(clean[i + 1] ?? 'A');
    const c2 = i + 2 < clean.length ? ALPHABET.indexOf(clean[i + 2]) : -1;
    const c3 = i + 3 < clean.length ? ALPHABET.indexOf(clean[i + 3]) : -1;
    out[o++] = (c0 << 2) | (c1 >> 4);
    if (c2 >= 0) out[o++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (c3 >= 0) out[o++] = ((c2 & 3) << 6) | c3;
  }
  return out.subarray(0, o);
}

/** Lit le corps binaire d'une réponse HTTP en base64, sous React Native comme sous Node. */
export async function responseToBase64(res: Response): Promise<string> {
  const FR = (globalThis as { FileReader?: typeof FileReader }).FileReader;
  if (FR) {
    const blob = await res.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FR();
      reader.onerror = () => reject(new Error('Lecture du flux image impossible'));
      reader.onloadend = () => {
        const s = String(reader.result ?? '');
        const i = s.indexOf(',');
        resolve(i >= 0 ? s.slice(i + 1) : s);
      };
      reader.readAsDataURL(blob);
    });
  }
  return bytesToBase64(new Uint8Array(await res.arrayBuffer()));
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
