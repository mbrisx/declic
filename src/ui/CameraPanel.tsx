import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Ccapi, SettingEntry } from '../core/ccapi';
import { colors } from './theme';

const LABELS: Record<string, string> = {
  shootingmodedial: 'Mode (molette)',
  shootingmode: 'Mode',
  av: 'Ouverture',
  tv: 'Vitesse',
  iso: 'ISO',
  exposure: "Correction d'exposition",
  wb: 'Balance des blancs',
  colortemperature: 'Température de couleur',
  afoperation: 'Mode AF',
  afmethod: 'Méthode AF',
  stillimageaspectratio: "Format d'image",
  flash: 'Flash',
  metering: 'Mesure',
  drive: 'Acquisition',
  aeb: "Bracketing d'exposition",
  colorspace: 'Espace couleur',
  picturestyle: "Style d'image",
  moviequality: 'Qualité vidéo',
  soundrecording: 'Son',
};

/** Les réglages les plus utilisés d'abord, les autres ensuite dans l'ordre du boîtier. */
const ORDER = ['av', 'tv', 'iso', 'exposure', 'wb', 'colortemperature', 'afmethod', 'afoperation', 'drive', 'metering'];

function sortEntries(list: SettingEntry[]): SettingEntry[] {
  const rank = (n: string) => {
    const i = ORDER.indexOf(n);
    return i < 0 ? ORDER.length : i;
  };
  return [...list].sort((a, b) => rank(a.name) - rank(b.name));
}

interface Props {
  visible: boolean;
  cam: Ccapi | null;
  onClose: () => void;
  /** Appelé après chaque action réussie, pour rafraîchir l'écran principal et le journal. */
  onChanged: (detail: string) => void;
}

export function CameraPanel({ visible, cam, onClose, onChanged }: Props) {
  const insets = useSafeAreaInsets();
  const [entries, setEntries] = useState<SettingEntry[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);

  const load = useCallback(async () => {
    if (!cam) return;
    setLoading(true);
    try {
      setEntries(sortEntries(await cam.allSettings()));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [cam]);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  const run = async (key: string, job: () => Promise<string>) => {
    if (pending) return;
    setPending(key);
    setError(null);
    try {
      const detail = await job();
      onChanged(detail);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(null);
    }
  };

  const choose = (name: string, value: string) =>
    run(`${name}=${value}`, async () => {
      if (!cam) throw new Error("L'appareil n'est pas connecté.");
      const applied = await cam.setSetting(name, value);
      return `${LABELS[name] ?? name} : ${applied}`;
    });

  const focus = (direction: 'near' | 'far', step: 1 | 3) =>
    run(`focus-${direction}${step}`, async () => {
      if (!cam) throw new Error("L'appareil n'est pas connecté.");
      await cam.driveFocus(direction, step);
      return `Mise au point manuelle : ${direction === 'near' ? 'plus près' : 'plus loin'}`;
    });

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.header}>
          <Text style={styles.title}>Réglages de l'appareil</Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={styles.close}>Fermer</Text>
          </Pressable>
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.section}>Commandes</Text>
          <View style={styles.actions}>
            <Action
              label="Autofocus"
              busy={pending === 'af'}
              onPress={() =>
                run('af', async () => {
                  if (!cam) throw new Error("L'appareil n'est pas connecté.");
                  const r = await cam.autofocus();
                  return r === 'ok' ? 'Mise au point faite' : r === 'failed' ? 'Mise au point échouée' : 'Autofocus lancé';
                })
              }
            />
            <Action
              label={recording ? 'Arrêter la vidéo' : 'Filmer'}
              busy={pending === 'rec'}
              danger={recording}
              onPress={() =>
                run('rec', async () => {
                  if (!cam) throw new Error("L'appareil n'est pas connecté.");
                  await cam.record(recording ? 'stop' : 'start');
                  setRecording(!recording);
                  return recording ? 'Vidéo arrêtée' : 'Vidéo démarrée';
                })
              }
            />
          </View>
          <Text style={styles.hint}>Mise au point manuelle (objectif en AF)</Text>
          <View style={styles.actions}>
            <Action label="« Près" busy={pending === 'focus-near3'} onPress={() => focus('near', 3)} />
            <Action label="‹ Près" busy={pending === 'focus-near1'} onPress={() => focus('near', 1)} />
            <Action label="Loin ›" busy={pending === 'focus-far1'} onPress={() => focus('far', 1)} />
            <Action label="Loin »" busy={pending === 'focus-far3'} onPress={() => focus('far', 3)} />
          </View>
          <Text style={styles.hint}>Touche le live view pour faire la mise au point à cet endroit.</Text>

          <Text style={styles.section}>Prise de vue</Text>
          {loading && entries.length === 0 ? <ActivityIndicator color={colors.dim} style={styles.spinner} /> : null}
          {entries.map((e) => {
            const editable = e.options.length > 0;
            const expanded = open === e.name;
            return (
              <View key={e.name} style={styles.row}>
                <Pressable
                  style={styles.rowHead}
                  onPress={() => (editable ? setOpen(expanded ? null : e.name) : undefined)}
                  disabled={!editable}
                >
                  <Text style={styles.rowLabel}>{LABELS[e.name] ?? e.name}</Text>
                  <Text style={[styles.rowValue, !editable && styles.rowLocked]}>
                    {e.value}
                    {editable ? '' : '  · fixe'}
                  </Text>
                </Pressable>
                {expanded ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
                    {e.options.map((o) => {
                      const selected = o === e.value;
                      const busy = pending === `${e.name}=${o}`;
                      return (
                        <Pressable
                          key={o}
                          style={[styles.option, selected && styles.optionSelected]}
                          onPress={() => (selected ? undefined : void choose(e.name, o))}
                        >
                          {busy ? (
                            <ActivityIndicator size="small" color={colors.text} />
                          ) : (
                            <Text style={[styles.optionText, selected && styles.optionTextSelected]}>{o}</Text>
                          )}
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                ) : null}
              </View>
            );
          })}
          <Text style={styles.hint}>
            Les réglages marqués « fixe » dépendent de la molette de mode du boîtier, qui ne se tourne pas à distance.
          </Text>
        </ScrollView>
      </View>
    </Modal>
  );
}

function Action(props: { label: string; onPress: () => void; busy?: boolean; danger?: boolean }) {
  return (
    <Pressable style={[styles.action, props.danger && styles.actionDanger]} onPress={props.onPress}>
      {props.busy ? <ActivityIndicator size="small" color={colors.text} /> : <Text style={styles.actionText}>{props.label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { maxHeight: '82%', backgroundColor: colors.bg, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderTopWidth: 1, borderColor: colors.border },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  title: { color: colors.text, fontSize: 18, fontWeight: '700' },
  close: { color: colors.accent, fontSize: 16 },
  error: { color: colors.error, fontSize: 13, paddingHorizontal: 16, paddingBottom: 4 },
  content: { paddingHorizontal: 16, paddingBottom: 16 },
  section: { color: colors.dim, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', marginTop: 14, marginBottom: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6 },
  action: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, minWidth: 72, alignItems: 'center' },
  actionDanger: { borderColor: colors.accent },
  actionText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  hint: { color: colors.dim, fontSize: 12, marginTop: 4, marginBottom: 6 },
  spinner: { marginVertical: 12 },
  row: { borderBottomWidth: 1, borderBottomColor: colors.border },
  rowHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12 },
  rowLabel: { color: colors.text, fontSize: 15 },
  rowValue: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  rowLocked: { color: colors.dim, fontWeight: '400' },
  options: { gap: 6, paddingBottom: 12 },
  option: { backgroundColor: colors.panel, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: colors.border, minWidth: 48, alignItems: 'center' },
  optionSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  optionText: { color: colors.text, fontSize: 14 },
  optionTextSelected: { color: '#fff', fontWeight: '700' },
});
