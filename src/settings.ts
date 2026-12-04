import * as SecureStore from 'expo-secure-store';

export interface AppSettings {
  cameraHost: string;
  cameraPort: string;
  apiKey: string;
  commandModel: string;
  autoModel: string;
  autoIntervalS: string;
  autoMaxShots: string;
  autoMaxMinutes: string;
  /** Transfert automatique des nouvelles photos vers le téléphone : off, display (taille écran) ou main (original). */
  autoTransfer: 'off' | 'display' | 'main';
  /** Live view en flux continu (expérimental), avec retour automatique au mode image par image. */
  smoothLiveView: '0' | '1';
  showHistogram: '0' | '1';
  showLevel: '0' | '1';
  /** Nombre de photos et vues du live view que l'IA garde en mémoire d'une commande à l'autre. */
  imagesKept: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  cameraHost: '',
  cameraPort: '8080',
  apiKey: '',
  commandModel: 'claude-sonnet-5-5',
  autoModel: 'claude-haiku-5-5',
  autoIntervalS: '3',
  autoMaxShots: '10',
  autoMaxMinutes: '10',
  autoTransfer: 'off',
  smoothLiveView: '0',
  showHistogram: '0',
  showLevel: '0',
  imagesKept: '6',
};

const KEY = 'declic.settings.v1';

export async function loadSettings(): Promise<AppSettings> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    // stockage illisible : on repart des valeurs par défaut
  }
  return DEFAULT_SETTINGS;
}

export async function saveSettings(s: AppSettings): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(s));
}

export function num(value: string, fallback: number, min: number, max: number): number {
  const n = parseFloat(value.replace(',', '.'));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
