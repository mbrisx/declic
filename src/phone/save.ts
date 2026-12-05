import { File, Paths } from 'expo-file-system';
import { Album, Asset, requestPermissionsAsync } from 'expo-media-library';

import type { Ccapi } from '../core/ccapi';
import { t } from '../i18n';

export type TransferSize = 'display' | 'main';

const ALBUM = 'Déclic';
let albumCache: Album | null = null;

async function ensurePermission(): Promise<void> {
  const { granted } = await requestPermissionsAsync(true, ['photo', 'video']);
  if (!granted) throw new Error(t('Accès à la galerie du téléphone refusé : autorise-le dans les réglages Android de l\'app.'));
}

/**
 * Copie un fichier de la carte dans l'album « Déclic » du téléphone.
 * size "display" : image écran (rapide, quelques centaines de Ko) ; "main" : fichier d'origine.
 * Les RAW (CR3/CR2) sont copiés en fichier d'origine, mais la galerie Android ne sait pas les afficher.
 */
export async function saveToPhone(cam: Ccapi, path: string, size: TransferSize): Promise<string> {
  await ensurePermission();
  const name = path.split('/').pop() ?? 'photo.jpg';
  const isJpeg = /\.jpe?g$/i.test(name);
  const effective: TransferSize = isJpeg ? size : 'main';
  const bytes = await cam.fileBytes(path, effective);
  const local = new File(Paths.cache, effective === 'display' ? name.replace(/\.(jpe?g)$/i, '_ecran.$1') : name);
  if (local.exists) local.delete();
  local.create();
  await local.write(bytes);
  try {
    const asset = await Asset.create(local.uri);
    if (!albumCache) albumCache = await Album.get(ALBUM);
    if (albumCache) await albumCache.add(asset);
    else albumCache = await Album.create(ALBUM, [asset]);
  } catch (e) {
    albumCache = null;
    throw e;
  } finally {
    if (local.exists) local.delete();
  }
  return name;
}
