import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Ccapi } from '../core/ccapi';
import { num, type AppSettings } from '../settings';
import { colors } from './theme';

interface Props {
  visible: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSave: (s: AppSettings) => void;
}

function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
  secure?: boolean;
  numeric?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{props.label}</Text>
      <TextInput
        style={styles.input}
        value={props.value}
        onChangeText={props.onChange}
        placeholder={props.placeholder}
        placeholderTextColor={colors.dim}
        secureTextEntry={props.secure}
        keyboardType={props.numeric ? 'numeric' : 'default'}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {props.hint ? <Text style={styles.hint}>{props.hint}</Text> : null}
    </View>
  );
}

export function SettingsModal({ visible, settings, onClose, onSave }: Props) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(settings);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (visible) {
      setDraft(settings);
      setTestResult(null);
    }
  }, [visible, settings]);

  const set = (key: keyof AppSettings) => (value: string) => setDraft((d) => ({ ...d, [key]: value }));

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const cam = new Ccapi(draft.cameraHost, num(draft.cameraPort, 8080, 1, 65535), undefined, 5000);
      const { routes } = await cam.connect();
      const info = await cam.deviceInfo().catch(() => ({ model: undefined }));
      setTestResult({ ok: true, text: `Connecté : ${info.model ?? 'boîtier Canon'}, ${routes} fonctions disponibles.` });
    } catch (e) {
      setTestResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.header}>
          <Text style={styles.title}>Réglages</Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={styles.close}>Fermer</Text>
          </Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <Text style={styles.section}>Appareil</Text>
          <Field
            label="Adresse IP du boîtier"
            value={draft.cameraHost}
            onChange={set('cameraHost')}
            placeholder="192.168.1.50"
            hint="Affichée sur l'écran de l'appareil une fois la connexion CCAPI établie."
            numeric
          />
          <Field label="Port" value={draft.cameraPort} onChange={set('cameraPort')} placeholder="8080" numeric />
          <Pressable style={styles.secondary} onPress={test} disabled={testing || !draft.cameraHost.trim()}>
            {testing ? <ActivityIndicator color={colors.text} /> : <Text style={styles.secondaryText}>Tester la connexion</Text>}
          </Pressable>
          {testResult ? (
            <Text style={[styles.result, { color: testResult.ok ? colors.ok : colors.error }]}>{testResult.text}</Text>
          ) : null}

          <Text style={styles.section}>IA</Text>
          <Field
            label="Clé API Anthropic"
            value={draft.apiKey}
            onChange={set('apiKey')}
            placeholder="sk-ant-..."
            hint="Stockée chiffrée sur ce téléphone, envoyée uniquement à api.anthropic.com."
            secure
          />
          <Field label="Modèle pour les commandes" value={draft.commandModel} onChange={set('commandModel')} />
          <Field label="Modèle pour le mode auto" value={draft.autoModel} onChange={set('autoModel')} />

          <Text style={styles.section}>Mode auto</Text>
          <Field
            label="Intervalle entre deux analyses (s)"
            value={draft.autoIntervalS}
            onChange={set('autoIntervalS')}
            numeric
          />
          <Field label="Nombre maximal de photos" value={draft.autoMaxShots} onChange={set('autoMaxShots')} numeric />
          <Field label="Durée maximale (min)" value={draft.autoMaxMinutes} onChange={set('autoMaxMinutes')} numeric />

          <Pressable style={styles.primary} onPress={() => onSave(draft)}>
            <Text style={styles.primaryText}>Enregistrer</Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  close: { color: colors.accent, fontSize: 16 },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  section: { color: colors.dim, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', marginTop: 20, marginBottom: 8 },
  field: { marginBottom: 12 },
  label: { color: colors.text, fontSize: 14, marginBottom: 6 },
  input: { backgroundColor: colors.panel, color: colors.text, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, borderWidth: 1, borderColor: colors.border },
  hint: { color: colors.dim, fontSize: 12, marginTop: 4 },
  secondary: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  secondaryText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  result: { fontSize: 13, marginTop: 8 },
  primary: { backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 24 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
