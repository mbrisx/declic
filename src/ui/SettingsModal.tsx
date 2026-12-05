import { useCallback, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Ccapi } from '../core/ccapi';
import { listModels, type ModelInfo } from '../core/llm';
import { num, type AppSettings } from '../settings';
import { colors } from './theme';
import { t } from '../i18n';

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

function ModelPicker(props: {
  label: string;
  hint: string;
  value: string;
  models: ModelInfo[] | null;
  loading: boolean;
  error: string | null;
  onLoad: () => void;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = props.models?.find((m) => m.id === props.value);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{props.label}</Text>
      <Pressable
        style={styles.picker}
        onPress={() => {
          if (!props.models && !props.loading) props.onLoad();
          setOpen(!open);
        }}
      >
        <View style={styles.pickerText}>
          <Text style={styles.pickerName}>{current?.display_name ?? props.value}</Text>
          {current ? <Text style={styles.pickerId}>{current.id}</Text> : null}
        </View>
        <Text style={styles.pickerChevron}>{open ? '▴' : '▾'}</Text>
      </Pressable>
      <Text style={styles.hint}>{props.hint}</Text>
      {open ? (
        <View style={styles.pickerList}>
          {props.loading ? <ActivityIndicator color={colors.dim} style={styles.pickerLoading} /> : null}
          {props.error ? (
            <>
              <Text style={styles.pickerError}>{props.error}</Text>
              <TextInput
                style={styles.input}
                value={props.value}
                onChangeText={props.onChange}
                placeholder={t('identifiant du modèle')}
                placeholderTextColor={colors.dim}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </>
          ) : null}
          {(props.models ?? []).map((m) => {
            const selected = m.id === props.value;
            return (
              <Pressable
                key={m.id}
                style={[styles.pickerItem, selected && styles.pickerItemSelected]}
                onPress={() => {
                  props.onChange(m.id);
                  setOpen(false);
                }}
              >
                <Text style={[styles.pickerName, selected && styles.pickerNameSelected]}>{m.display_name}</Text>
                <Text style={styles.pickerId}>{m.id}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

export function SettingsModal({ visible, settings, onClose, onSave }: Props) {
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(settings);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const loadModels = useCallback(async (apiKey: string) => {
    if (!apiKey.trim()) {
      setModelsError(t('Saisis d\'abord la clé API pour charger la liste des modèles.'));
      return;
    }
    setModelsLoading(true);
    setModelsError(null);
    try {
      setModels(await listModels({ apiKey: apiKey.trim() }));
    } catch (e) {
      setModelsError(e instanceof Error ? e.message : String(e));
    } finally {
      setModelsLoading(false);
    }
  }, []);

  // Réinitialisé à chaque ouverture (onShow), pas dans un effet.
  const onShow = () => {
    setDraft(settings);
    setTestResult(null);
    if (settings.apiKey.trim()) void loadModels(settings.apiKey);
  };

  const set = (key: keyof AppSettings) => (value: string) => setDraft((d) => ({ ...d, [key]: value }));

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const cam = new Ccapi(draft.cameraHost, num(draft.cameraPort, 8080, 1, 65535), undefined, 5000);
      const { routes } = await cam.connect();
      const info = await cam.deviceInfo().catch(() => ({ model: undefined }));
      setTestResult({ ok: true, text: t('Connecté : {0}, {1} fonctions disponibles.', info.model ?? t('boîtier Canon'), routes) });
    } catch (e) {
      setTestResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} onShow={onShow}>
      <View style={[styles.root, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.header}>
          <Text style={styles.title}>{t('Réglages')}</Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={styles.close}>{t('Fermer')}</Text>
          </Pressable>
        </View>
        <KeyboardAwareScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content} bottomOffset={24}>
          <Text style={styles.section}>{t('Appareil')}</Text>
          <Field
            label={t('Adresse IP du boîtier')}
            value={draft.cameraHost}
            onChange={set('cameraHost')}
            placeholder="192.168.1.50"
            hint={t('Affichée sur l\'écran de l\'appareil une fois la connexion CCAPI établie.')}
            numeric
          />
          <Field label="Port" value={draft.cameraPort} onChange={set('cameraPort')} placeholder="8080" numeric />
          <Pressable style={styles.secondary} onPress={test} disabled={testing || !draft.cameraHost.trim()}>
            {testing ? <ActivityIndicator color={colors.text} /> : <Text style={styles.secondaryText}>{t('Tester la connexion')}</Text>}
          </Pressable>
          {testResult ? (
            <Text style={[styles.result, { color: testResult.ok ? colors.ok : colors.error }]}>{testResult.text}</Text>
          ) : null}

          <Text style={styles.section}>{t('IA')}</Text>
          <Field
            label={t('Clé API Anthropic')}
            value={draft.apiKey}
            onChange={set('apiKey')}
            placeholder="sk-ant-..."
            hint={t('Stockée chiffrée sur ce téléphone, envoyée uniquement à api.anthropic.com.')}
            secure
          />
          <ModelPicker
            label={t('Modèle pour les commandes')}
            hint={t('Un modèle plus capable comprend mieux les demandes complexes.')}
            value={draft.commandModel}
            models={models}
            loading={modelsLoading}
            error={modelsError}
            onLoad={() => void loadModels(draft.apiKey)}
            onChange={set('commandModel')}
          />
          <ModelPicker
            label={t('Modèle pour le mode auto')}
            hint={t('Appelé à chaque analyse : un modèle rapide et peu coûteux convient.')}
            value={draft.autoModel}
            models={models}
            loading={modelsLoading}
            error={modelsError}
            onLoad={() => void loadModels(draft.apiKey)}
            onChange={set('autoModel')}
          />

          <View style={styles.field}>
            <Text style={styles.label}>{t('Images gardées en mémoire par l’IA')}</Text>
            <View style={styles.segment}>
              {['2', '4', '6', '10', '20'].map((value) => (
                <Pressable
                  key={value}
                  style={[styles.segmentItem, draft.imagesKept === value && styles.segmentOn]}
                  onPress={() => setDraft((d) => ({ ...d, imagesKept: value }))}
                >
                  <Text style={[styles.segmentText, draft.imagesKept === value && styles.segmentTextOn]}>{value}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.hint}>
              {t('Photos et vues du live view que l’IA peut encore regarder à la commande suivante. Au-delà, elle les rouvre au besoin. Plus d’images : meilleure mémoire, mais plus de tokens à chaque commande.')}
            </Text>
          </View>

          <Text style={styles.section}>{t('Photos')}</Text>
          <View style={styles.field}>
            <Text style={styles.label}>{t('Transfert automatique vers le téléphone')}</Text>
            <View style={styles.segment}>
              {(
                [
                  ['off', t('Désactivé')],
                  ['display', t('Taille écran')],
                  ['main', 'Original'],
                ] as const
              ).map(([value, label]) => (
                <Pressable
                  key={value}
                  style={[styles.segmentItem, draft.autoTransfer === value && styles.segmentOn]}
                  onPress={() => setDraft((d) => ({ ...d, autoTransfer: value }))}
                >
                  <Text style={[styles.segmentText, draft.autoTransfer === value && styles.segmentTextOn]}>{label}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.hint}>
              {t('Chaque nouvelle photo est copiée dans l’album « Déclic ». Taille écran : rapide. Original : fichier complet, RAW compris, plus lent en Wi-Fi.')}
            </Text>
          </View>
          <Pressable
            style={styles.toggleRow}
            onPress={() => setDraft((d) => ({ ...d, smoothLiveView: d.smoothLiveView === '1' ? '0' : '1' }))}
          >
            <View style={styles.toggleText}>
              <Text style={styles.label}>{t('Live view fluide (expérimental)')}</Text>
              <Text style={styles.hint}>{t('Coupé automatiquement s’il se fige ou si le boîtier refuse les autres commandes.')}</Text>
            </View>
            <View style={[styles.switch, draft.smoothLiveView === '1' && styles.switchOn]}>
              <View style={[styles.knob, draft.smoothLiveView === '1' && styles.knobOn]} />
            </View>
          </Pressable>

          <Text style={styles.section}>{t('Mode auto')}</Text>
          <Field
            label={t('Intervalle entre deux analyses (s)')}
            value={draft.autoIntervalS}
            onChange={set('autoIntervalS')}
            numeric
          />
          <Field label={t('Nombre maximal de photos')} value={draft.autoMaxShots} onChange={set('autoMaxShots')} numeric />
          <Field label={t('Durée maximale (min)')} value={draft.autoMaxMinutes} onChange={set('autoMaxMinutes')} numeric />

          <Pressable style={styles.primary} onPress={() => onSave(draft)}>
            <Text style={styles.primaryText}>{t('Enregistrer')}</Text>
          </Pressable>
        </KeyboardAwareScrollView>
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
  segment: { flexDirection: 'row', borderRadius: 10, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  segmentItem: { flex: 1, paddingVertical: 10, alignItems: 'center', backgroundColor: colors.panel },
  segmentOn: { backgroundColor: colors.accent },
  segmentText: { color: colors.text, fontSize: 14 },
  segmentTextOn: { color: '#fff', fontWeight: '700' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 },
  toggleText: { flex: 1 },
  switch: { width: 44, height: 26, borderRadius: 13, backgroundColor: colors.border, padding: 3 },
  switchOn: { backgroundColor: colors.accent },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: '#fff' },
  knobOn: { transform: [{ translateX: 18 }] },
  picker: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.panel, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 10 },
  pickerText: { flex: 1 },
  pickerName: { color: colors.text, fontSize: 16 },
  pickerNameSelected: { color: colors.accent, fontWeight: '700' },
  pickerId: { color: colors.dim, fontSize: 12, marginTop: 2 },
  pickerChevron: { color: colors.dim, fontSize: 16, marginLeft: 8 },
  pickerList: { marginTop: 6, borderRadius: 10, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  pickerItem: { paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.bg },
  pickerItemSelected: { backgroundColor: colors.panel },
  pickerLoading: { marginVertical: 10 },
  pickerError: { color: colors.error, fontSize: 13, padding: 10 },
  secondary: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  secondaryText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  result: { fontSize: 13, marginTop: 8 },
  primary: { backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 24 },
  primaryText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
