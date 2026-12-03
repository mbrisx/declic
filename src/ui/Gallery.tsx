import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { CardFile, Ccapi } from '../core/ccapi';
import { colors } from './theme';

type Size = 'display' | 'main';

interface Props {
  visible: boolean;
  cam: Ccapi | null;
  /** Incrémenté quand une photo arrive sur la carte, pour rafraîchir la liste. */
  refreshKey: number;
  onClose: () => void;
  saveToPhone: (path: string, size: Size) => Promise<string>;
  onLog: (kind: 'action' | 'error', text: string) => void;
}

const COLUMNS = 3;

export function Gallery({ visible, cam, refreshKey, onClose, saveToPhone, onLog }: Props) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - 4 * (COLUMNS + 1)) / COLUMNS);
  const [files, setFiles] = useState<CardFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string | null>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewer, setViewer] = useState<CardFile | null>(null);
  const [viewerImage, setViewerImage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const wanted = useRef<string[]>([]);
  const loadingThumbs = useRef(false);
  const openRef = useRef(false);

  const load = useCallback(async () => {
    if (!cam) return;
    setLoading(true);
    setError(null);
    try {
      setFiles(await cam.listContents(500));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [cam]);

  // Nouvelle photo sur la carte pendant que la galerie est ouverte : on recharge la liste.
  useEffect(() => {
    if (openRef.current && refreshKey > 0) void load();
  }, [refreshKey, load]);

  const camRef = useRef(cam);
  useEffect(() => {
    camRef.current = cam;
  }, [cam]);

  /** Charge les vignettes visibles une par une (le boîtier n'aime pas les requêtes simultanées). */
  const [pumpThumbs] = useState(() => async () => {
    const c = camRef.current;
    if (!c || loadingThumbs.current) return;
    loadingThumbs.current = true;
    try {
      while (openRef.current && wanted.current.length > 0) {
        const path = wanted.current.shift()!;
        let data: string | null = null;
        try {
          data = await c.preview(path, 'thumbnail');
        } catch {
          data = null;
        }
        setThumbs((t) => ({ ...t, [path]: data }));
      }
    } finally {
      loadingThumbs.current = false;
    }
  });

  // FlatList exige une fonction stable pour onViewableItemsChanged.
  const [onViewable] = useState(() => ({ viewableItems }: { viewableItems: { item: CardFile }[] }) => {
    const paths = viewableItems.map((v) => v.item.path);
    wanted.current = [...paths, ...wanted.current.filter((p) => !paths.includes(p))].slice(0, 30);
    void pumpThumbs();
  });

  const onShow = () => {
    openRef.current = true;
    setSelected(new Set());
    void load();
  };

  const close = () => {
    openRef.current = false;
    wanted.current = [];
    setViewer(null);
    onClose();
  };

  const visibleThumb = (f: CardFile) => {
    if (!(f.path in thumbs) && !wanted.current.includes(f.path)) wanted.current.push(f.path);
    return thumbs[f.path];
  };

  const openViewer = async (f: CardFile) => {
    setViewer(f);
    setViewerImage(null);
    if (!cam || f.kind !== 'jpeg') return;
    try {
      setViewerImage(await cam.preview(f.path, 'display'));
    } catch (e) {
      onLog('error', e instanceof Error ? e.message : String(e));
    }
  };

  const download = async (list: CardFile[], size: Size) => {
    setBusy('download');
    let ok = 0;
    for (const f of list) {
      try {
        await saveToPhone(f.path, size);
        ok++;
      } catch (e) {
        onLog('error', `${f.name} : ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBusy(null);
    if (ok > 0) onLog('action', `${ok} fichier(s) copié(s) dans l'album Déclic du téléphone`);
    setSelected(new Set());
  };

  const remove = (f: CardFile) => {
    Alert.alert('Supprimer de la carte ?', `${f.name} sera effacé de la carte de l'appareil. Cette action est définitive.`, [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Supprimer',
        style: 'destructive',
        onPress: () =>
          void (async () => {
            if (!cam) return;
            setBusy('delete');
            try {
              await cam.deleteContent(f.path);
              onLog('action', `${f.name} supprimé de la carte`);
              setViewer(null);
              setFiles((list) => list.filter((x) => x.path !== f.path));
            } catch (e) {
              onLog('error', e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(null);
            }
          })(),
      },
    ]);
  };

  const modify = async (f: CardFile, action: 'rating' | 'protect', value: string, label: string) => {
    if (!cam) return;
    setBusy(action);
    try {
      await cam.modifyContent(f.path, action, value);
      onLog('action', `${f.name} : ${label}`);
    } catch (e) {
      onLog('error', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const toggle = (f: CardFile) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(f.path)) n.delete(f.path);
      else n.add(f.path);
      return n;
    });

  const selecting = selected.size > 0;
  const chosen = files.filter((f) => selected.has(f.path));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => (viewer ? setViewer(null) : close())} onShow={onShow}>
      <View style={[styles.root, { paddingTop: insets.top + 6, paddingBottom: insets.bottom }]}>
        <View style={styles.header}>
          {selecting ? (
            <>
              <Pressable onPress={() => setSelected(new Set())} hitSlop={10}>
                <Text style={styles.link}>Annuler</Text>
              </Pressable>
              <Text style={styles.title}>{selected.size} sélectionné(s)</Text>
              <View />
            </>
          ) : (
            <>
              <Text style={styles.title}>Carte de l’appareil</Text>
              <View style={styles.headerActions}>
                <Pressable onPress={() => void load()} hitSlop={10}>
                  <Text style={styles.link}>Actualiser</Text>
                </Pressable>
                <Pressable onPress={close} hitSlop={10}>
                  <Text style={styles.link}>Fermer</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {loading && files.length === 0 ? <ActivityIndicator color={colors.dim} style={styles.spinner} /> : null}
        {!loading && files.length === 0 && !error ? <Text style={styles.empty}>Aucune photo sur la carte.</Text> : null}

        <FlatList
          data={files}
          keyExtractor={(f) => f.path}
          numColumns={COLUMNS}
          contentContainerStyle={styles.grid}
          onViewableItemsChanged={onViewable}
          viewabilityConfig={{ itemVisiblePercentThreshold: 10 }}
          renderItem={({ item }) => {
            const thumb = visibleThumb(item);
            const isSel = selected.has(item.path);
            return (
              <Pressable
                style={[styles.tile, { width: tile, height: tile }, isSel && styles.tileSelected]}
                onPress={() => (selecting ? toggle(item) : void openViewer(item))}
                onLongPress={() => toggle(item)}
              >
                {thumb ? (
                  <Image source={{ uri: `data:image/jpeg;base64,${thumb}` }} style={StyleSheet.absoluteFill} resizeMode="cover" />
                ) : (
                  <Text style={styles.tileName}>{item.name}</Text>
                )}
                {item.kind !== 'jpeg' ? (
                  <Text style={styles.badge}>{item.kind === 'raw' ? 'RAW' : item.kind === 'video' ? 'VIDÉO' : '?'}</Text>
                ) : null}
                {isSel ? <Text style={styles.check}>✓</Text> : null}
              </Pressable>
            );
          }}
        />
        {!selecting && files.length > 0 ? (
          <Text style={styles.hint}>Appui long pour sélectionner plusieurs fichiers.</Text>
        ) : null}

        {selecting ? (
          <View style={styles.bottomBar}>
            <Action label="Copier (taille écran)" busy={busy === 'download'} onPress={() => void download(chosen, 'display')} />
            <Action label="Copier (original)" busy={busy === 'download'} onPress={() => void download(chosen, 'main')} />
          </View>
        ) : null}

        {viewer ? (
          <View style={[styles.viewer, { paddingTop: insets.top + 6, paddingBottom: insets.bottom + 10 }]}>
            <View style={styles.header}>
              <Text style={styles.title} numberOfLines={1}>
                {viewer.name}
              </Text>
              <Pressable onPress={() => setViewer(null)} hitSlop={10}>
                <Text style={styles.link}>Retour</Text>
              </Pressable>
            </View>
            <View style={styles.viewerImage}>
              {viewer.kind !== 'jpeg' ? (
                <Text style={styles.empty}>
                  {viewer.kind === 'raw' ? 'Fichier RAW : aperçu non disponible.' : 'Vidéo : aperçu non disponible.'}
                </Text>
              ) : viewerImage ? (
                <Image source={{ uri: `data:image/jpeg;base64,${viewerImage}` }} style={StyleSheet.absoluteFill} resizeMode="contain" />
              ) : (
                <ActivityIndicator color={colors.dim} />
              )}
            </View>
            <View style={styles.viewerActions}>
              {viewer.kind === 'jpeg' ? (
                <Action label="Copier (taille écran)" busy={busy === 'download'} onPress={() => void download([viewer], 'display')} />
              ) : null}
              <Action label="Copier (original)" busy={busy === 'download'} onPress={() => void download([viewer], 'main')} />
            </View>
            <View style={styles.viewerActions}>
              {['1', '2', '3', '4', '5'].map((n) => (
                <Pressable key={n} style={styles.star} onPress={() => void modify(viewer, 'rating', n, `${n} étoile(s)`)}>
                  <Text style={styles.starText}>{'★'.repeat(Number(n))}</Text>
                </Pressable>
              ))}
              <Pressable style={styles.star} onPress={() => void modify(viewer, 'rating', 'off', 'note retirée')}>
                <Text style={styles.starText}>✕</Text>
              </Pressable>
            </View>
            <View style={styles.viewerActions}>
              <Action label="Protéger" busy={busy === 'protect'} onPress={() => void modify(viewer, 'protect', 'enable', 'protégé')} />
              <Action label="Ôter la protection" onPress={() => void modify(viewer, 'protect', 'disable', 'protection retirée')} />
              <Action label="Supprimer" danger busy={busy === 'delete'} onPress={() => remove(viewer)} />
            </View>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

function Action(props: { label: string; onPress: () => void; busy?: boolean; danger?: boolean }) {
  return (
    <Pressable style={[styles.action, props.danger && styles.actionDanger]} onPress={props.onPress} disabled={props.busy}>
      {props.busy ? <ActivityIndicator size="small" color={colors.text} /> : <Text style={styles.actionText}>{props.label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingBottom: 8, gap: 12 },
  headerActions: { flexDirection: 'row', gap: 18 },
  title: { color: colors.text, fontSize: 18, fontWeight: '700', flexShrink: 1 },
  link: { color: colors.accent, fontSize: 15 },
  error: { color: colors.error, fontSize: 13, paddingHorizontal: 14, paddingBottom: 6 },
  empty: { color: colors.dim, fontSize: 14, textAlign: 'center', marginTop: 24 },
  spinner: { marginTop: 24 },
  hint: { color: colors.dim, fontSize: 12, textAlign: 'center', paddingVertical: 6 },
  grid: { padding: 4, gap: 4 },
  tile: { margin: 2, backgroundColor: colors.panel, borderRadius: 4, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  tileSelected: { borderWidth: 3, borderColor: colors.accent },
  tileName: { color: colors.dim, fontSize: 10 },
  badge: { position: 'absolute', left: 4, bottom: 4, backgroundColor: 'rgba(0,0,0,0.7)', color: '#fff', fontSize: 10, fontWeight: '700', paddingHorizontal: 5, paddingVertical: 2, borderRadius: 4 },
  check: { position: 'absolute', right: 6, top: 4, color: '#fff', fontSize: 18, fontWeight: '800' },
  bottomBar: { flexDirection: 'row', gap: 8, padding: 12, borderTopWidth: 1, borderTopColor: colors.border },
  viewer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.bg },
  viewerImage: { flex: 1, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  viewerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingTop: 10 },
  action: { flexGrow: 1, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, alignItems: 'center' },
  actionDanger: { borderColor: colors.error },
  actionText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  star: { backgroundColor: colors.panel, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 8, borderWidth: 1, borderColor: colors.border },
  starText: { color: '#e2b340', fontSize: 13 },
});
