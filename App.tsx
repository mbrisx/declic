import { useKeepAwake } from 'expo-keep-awake';
import { StatusBar } from 'expo-status-bar';
import { memo, useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  AppState,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardAvoidingView, KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Agent, type AgentEvent } from './src/core/agent';
import { Autopilot, type AutoState } from './src/core/autopilot';
import { Ccapi, type CameraStatus } from './src/core/ccapi';
import { LiveView } from './src/core/liveview';
import { DEFAULT_SETTINGS, loadSettings, num, saveSettings, type AppSettings } from './src/settings';
import { CameraPanel } from './src/ui/CameraPanel';
import { SettingsModal } from './src/ui/SettingsModal';
import { colors } from './src/ui/theme';

type LogKind = 'user' | 'ai' | 'action' | 'error' | 'info';
interface LogLine {
  id: number;
  kind: LogKind;
  text: string;
}
type Conn = 'off' | 'connecting' | 'on';

interface Session {
  cam: Ccapi;
  live: LiveView;
  auto: Autopilot;
  agent: Agent;
}

const BATTERY: Record<string, string> = { full: 'pleine', high: 'haute', half: 'à moitié', quarter: 'faible', low: 'très faible' };

const SUGGESTIONS = [
  'Prends une photo',
  "Regarde la scène et corrige l'exposition",
  'Déclenche dès que quelqu’un sourit, 5 photos max',
];

function describeTool(e: AgentEvent): string {
  if (e.type === 'tool_error') return `Échec : ${e.message}`;
  const i = e.input ?? {};
  switch (e.name) {
    case 'get_camera_status':
      return "Lecture de l'état du boîtier";
    case 'set_setting':
      return `Réglage ${String(i.name)} → ${String(i.value)}`;
    case 'get_detail_settings':
      return 'Lecture des réglages détaillés';
    case 'set_detail_setting':
      return `Réglage ${String(i.path)}${i.field ? `.${String(i.field)}` : ''} → ${String(i.value)}`;
    case 'take_photo':
      return typeof i.count === 'number' && i.count > 1 ? `Déclenchement × ${i.count}` : 'Déclenchement';
    case 'look_live_view':
      return 'Analyse du live view';
    case 'review_last_photo':
      return 'Analyse de la dernière photo';
    case 'focus':
      return `Mise au point (${String(i.action)})`;
    case 'focus_on_point':
      return 'Mise au point sur le sujet';
    case 'record_video':
      return `Vidéo : ${String(i.action)}`;
    case 'start_auto_mode':
      return `Mode auto : ${String(i.instruction)}`;
    case 'stop_auto_mode':
      return 'Arrêt du mode auto';
    default:
      return e.name;
  }
}

type FocusMark = { x: number; y: number; state: 'pending' | 'ok' | 'failed' | 'unknown' } | null;

/** Image du live view, isolée pour ne pas redessiner tout l'écran à chaque image. Un appui fait la mise au point. */
const LiveImage = memo(function LiveImage({
  live,
  mark,
  onTap,
}: {
  live: LiveView | null;
  mark: FocusMark;
  onTap: (nx: number, ny: number) => void;
}) {
  // Double tampon : l'image suivante se décode dans un calque caché, puis prend la place de la précédente.
  // Remplacer la source d'une seule <Image> la vide le temps du décodage, d'où le scintillement.
  const [layers, setLayers] = useState<[string | null, string | null]>([null, null]);
  const [front, setFront] = useState<0 | 1>(0);
  const frontRef = useRef<0 | 1>(0);
  const loading = useRef(false);
  const pending = useRef<string | null>(null);
  const [size, setSize] = useState({ w: 1, h: 1 });
  const box = useRef<ComponentRef<typeof View>>(null);
  const origin = useRef({ x: 0, y: 0 });

  const loadIntoBack = useCallback((frame: string) => {
    loading.current = true;
    const back = frontRef.current === 0 ? 1 : 0;
    setLayers((l) => (back === 0 ? [`data:image/jpeg;base64,${frame}`, l[1]] : [l[0], `data:image/jpeg;base64,${frame}`]));
  }, []);

  const onLayerLoad = useCallback(
    (index: 0 | 1) => {
      if (index === frontRef.current) return;
      frontRef.current = index;
      setFront(index);
      loading.current = false;
      const next = pending.current;
      pending.current = null;
      if (next) loadIntoBack(next);
    },
    [loadIntoBack],
  );

  useEffect(() => {
    setLayers([null, null]);
    loading.current = false;
    pending.current = null;
    if (!live) return;
    return live.subscribe((frame) => {
      if (loading.current) pending.current = frame;
      else loadIntoBack(frame);
    });
  }, [live, loadIntoBack]);

  const hasFrame = layers[0] !== null || layers[1] !== null;
  const markColor =
    mark?.state === 'ok' ? colors.ok : mark?.state === 'failed' ? colors.error : mark?.state === 'pending' ? '#ffffff' : '#e2b340';
  return (
    <Pressable
      ref={box}
      style={styles.viewfinder}
      onLayout={(e) => {
        setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
        box.current?.measureInWindow((x: number, y: number) => {
          origin.current = { x, y };
        });
      }}
      onPress={(e) => {
        if (!live) return;
        const { locationX, locationY, pageX, pageY } = e.nativeEvent;
        // locationX manque sur certaines plateformes : on retombe sur la position dans la fenêtre.
        const x = Number.isFinite(locationX) ? locationX : pageX - origin.current.x;
        const y = Number.isFinite(locationY) ? locationY : pageY - origin.current.y;
        if (Number.isFinite(x) && Number.isFinite(y)) onTap(x / size.w, y / size.h);
      }}
    >
      {hasFrame ? (
        ([0, 1] as const).map((i) =>
          layers[i] ? (
            <Image
              key={i}
              source={{ uri: layers[i]! }}
              style={[StyleSheet.absoluteFill, { opacity: i === front ? 1 : 0, zIndex: i === front ? 1 : 0 }]}
              resizeMode="contain"
              fadeDuration={0}
              onLoad={() => onLayerLoad(i)}
              onError={() => {
                loading.current = false;
              }}
            />
          ) : null,
        )
      ) : (
        <Text style={styles.viewfinderText}>{live ? 'En attente du live view…' : 'Appareil non connecté'}</Text>
      )}
      {mark ? (
        <View
          pointerEvents="none"
          style={[styles.focusMark, { left: mark.x * size.w - 28, top: mark.y * size.h - 28, borderColor: markColor }]}
        />
      ) : null}
    </Pressable>
  );
});

function Chip({ label, value, onPress }: { label: string; value?: string; onPress?: () => void }) {
  if (!value) return null;
  return (
    <Pressable style={styles.chip} onPress={onPress}>
      <Text style={styles.chipLabel}>{label}</Text>
      <Text style={styles.chipValue}>{value}</Text>
    </Pressable>
  );
}

function Main() {
  useKeepAwake();
  const insets = useSafeAreaInsets();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const settingsRef = useRef(settings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [focusMark, setFocusMark] = useState<FocusMark>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [conn, setConn] = useState<Conn>('off');
  const [session, setSession] = useState<Session | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const [status, setStatus] = useState<CameraStatus | null>(null);
  const [auto, setAuto] = useState<AutoState | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);
  const autoRunning = useRef(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);

  const push = useCallback((kind: LogKind, text: string) => {
    setLog((l) => [...l.slice(-80), { id: nextId.current++, kind, text }]);
  }, []);

  const refreshStatus = useCallback(async () => {
    const s = sessionRef.current;
    if (!s) return;
    try {
      setStatus(await s.cam.status());
    } catch {
      // l'état se rafraîchira à la prochaine action
    }
  }, []);

  const disconnect = useCallback(() => {
    const s = sessionRef.current;
    if (s) {
      s.auto.stop();
      s.live.stop();
      void s.cam.stopLiveView().catch(() => undefined);
    }
    sessionRef.current = null;
    setSession(null);
    setStatus(null);
    setAuto(null);
    setConn('off');
  }, []);

  const connect = useCallback(
    async (cfg: AppSettings) => {
      if (!cfg.cameraHost.trim()) {
        setSettingsOpen(true);
        return;
      }
      disconnect();
      setConn('connecting');
      try {
        const cam = new Ccapi(cfg.cameraHost, num(cfg.cameraPort, 8080, 1, 65535));
        await cam.connect();
        const live = new LiveView(cam);
        const onAgentAction = (kind: 'shot' | 'setting' | 'other') => {
          if (kind === 'setting') void refreshStatus();
        };
        const onAutoAction = (kind: 'shot' | 'setting' | 'other', detail: string) => {
          if (kind === 'setting') void refreshStatus();
          push('action', detail);
        };
        const autopilot = new Autopilot(
          () => ({ apiKey: settingsRef.current.apiKey.trim(), model: settingsRef.current.autoModel.trim() }),
          cam,
          live,
          () => ({
            intervalS: num(settingsRef.current.autoIntervalS, 3, 1, 60),
            maxShots: num(settingsRef.current.autoMaxShots, 10, 1, 100),
            maxMinutes: num(settingsRef.current.autoMaxMinutes, 10, 1, 120),
          }),
          (s) => {
            if (autoRunning.current && !s.running) push('info', `Mode auto : ${s.note}`);
            autoRunning.current = s.running;
            setAuto(s);
          },
          onAutoAction,
        );
        const agent = new Agent(
          () => ({ apiKey: settingsRef.current.apiKey.trim(), model: settingsRef.current.commandModel.trim() }),
          { cam, live, auto: autopilot, onAction: onAgentAction },
        );
        const s: Session = { cam, live, auto: autopilot, agent };
        sessionRef.current = s;
        setSession(s);
        setConn('on');
        push('info', 'Appareil connecté.');
        try {
          await live.start();
        } catch (e) {
          push('error', `Live view indisponible : ${e instanceof Error ? e.message : String(e)}`);
        }
        void refreshStatus();
      } catch (e) {
        setConn('off');
        push('error', e instanceof Error ? e.message : String(e));
      }
    },
    [disconnect, push, refreshStatus],
  );

  useEffect(() => {
    void loadSettings().then((s) => {
      settingsRef.current = s;
      setSettings(s);
      if (s.cameraHost.trim()) void connect(s);
      else setSettingsOpen(true);
    });
    // Chargement initial uniquement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      const s = sessionRef.current;
      if (!s) return;
      if (state === 'active') void s.live.start().catch(() => undefined);
      else if (!s.auto.current.running) s.live.stop();
    });
    return () => sub.remove();
  }, []);

  const onSaveSettings = (s: AppSettings) => {
    const cameraChanged = s.cameraHost !== settings.cameraHost || s.cameraPort !== settings.cameraPort;
    settingsRef.current = s;
    setSettings(s);
    setSettingsOpen(false);
    void saveSettings(s).catch(() => push('error', "Les réglages n'ont pas pu être enregistrés."));
    if (cameraChanged || conn === 'off') void connect(s);
  };

  const send = async (text: string) => {
    const message = text.trim();
    const s = sessionRef.current;
    if (!message || busy) return;
    setInput('');
    push('user', message);
    if (!s) {
      push('error', "L'appareil n'est pas connecté.");
      return;
    }
    setBusy(true);
    try {
      const reply = await s.agent.send(message, (e) => push(e.type === 'tool_error' ? 'error' : 'action', describeTool(e)));
      push('ai', reply);
    } catch (e) {
      push('error', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      void refreshStatus();
    }
  };

  const tapToFocus = useCallback(
    async (nx: number, ny: number) => {
      const s = sessionRef.current;
      if (!s) return;
      if (focusTimer.current) clearTimeout(focusTimer.current);
      setFocusMark({ x: nx, y: ny, state: 'pending' });
      try {
        await s.cam.setAfPoint(nx, ny);
        const result = await s.cam.autofocus();
        setFocusMark({ x: nx, y: ny, state: result });
        if (result === 'failed') push('error', 'Mise au point échouée à cet endroit.');
      } catch (e) {
        setFocusMark(null);
        push('error', e instanceof Error ? e.message : String(e));
        return;
      }
      focusTimer.current = setTimeout(() => setFocusMark(null), 2500);
    },
    [push],
  );

  const shutter = async () => {
    const s = sessionRef.current;
    if (!s) return;
    try {
      await s.cam.shoot(true);
      push('action', 'Déclenchement');
    } catch (e) {
      push('error', e instanceof Error ? e.message : String(e));
    }
  };

  const st = status?.settings;
  return (
    <KeyboardAvoidingView style={[styles.root, { paddingTop: insets.top }]} behavior="padding">
      <StatusBar style="light" />
      <View style={styles.header}>
        <Pressable style={styles.conn} onPress={() => (conn === 'on' ? disconnect() : void connect(settings))}>
          <View style={[styles.dot, { backgroundColor: conn === 'on' ? colors.ok : conn === 'connecting' ? '#e2b340' : colors.dim }]} />
          <Text style={styles.connText}>
            {conn === 'on' ? (status?.model ?? 'Connecté') : conn === 'connecting' ? 'Connexion…' : 'Se connecter'}
            {conn === 'on' && status?.battery ? <Text style={styles.battery}>{`  ·  batterie ${BATTERY[status.battery] ?? status.battery}`}</Text> : null}
          </Text>
        </Pressable>
        <Pressable onPress={() => setSettingsOpen(true)} hitSlop={12}>
          <Text style={styles.settingsLink}>Réglages</Text>
        </Pressable>
      </View>

      <LiveImage live={session?.live ?? null} mark={focusMark} onTap={(x, y) => void tapToFocus(x, y)} />

      <View style={styles.bar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips}>
          <Chip label="Mode" value={status?.mode} onPress={() => setPanelOpen(true)} />
          <Chip label="Av" value={st?.av?.value} onPress={() => setPanelOpen(true)} />
          <Chip label="Tv" value={st?.tv?.value} onPress={() => setPanelOpen(true)} />
          <Chip label="ISO" value={st?.iso?.value} onPress={() => setPanelOpen(true)} />
          <Chip label="Exp" value={st?.exposure?.value} onPress={() => setPanelOpen(true)} />
        </ScrollView>
        {conn === 'on' ? (
          <Pressable style={styles.menuBtn} onPress={() => setPanelOpen(true)} accessibilityLabel="Tous les réglages">
            <Text style={styles.menuBtnIcon}>☰</Text>
          </Pressable>
        ) : null}
        <Pressable
          style={({ pressed }) => [styles.shutter, (pressed || conn !== 'on') && styles.shutterPressed]}
          onPress={shutter}
          disabled={conn !== 'on'}
          accessibilityLabel="Déclencher"
        >
          <View style={styles.shutterInner} />
        </Pressable>
      </View>

      {auto?.running ? (
        <View style={styles.autoBanner}>
          <View style={styles.autoTextBox}>
            <Text style={styles.autoTitle}>
              Mode auto · {auto.shots}/{auto.maxShots} photos
            </Text>
            <Text style={styles.autoNote} numberOfLines={2}>
              {auto.note}
            </Text>
          </View>
          <Pressable style={styles.stop} onPress={() => session?.auto.stop()}>
            <Text style={styles.stopText}>Stop</Text>
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        ref={scroll}
        style={styles.log}
        contentContainerStyle={styles.logContent}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
        keyboardShouldPersistTaps="handled"
      >
        {log.length === 0
          ? SUGGESTIONS.map((s) => (
              <Pressable key={s} style={styles.suggestion} onPress={() => void send(s)}>
                <Text style={styles.suggestionText}>{s}</Text>
              </Pressable>
            ))
          : log.map((l) => (
              <Text
                key={l.id}
                style={[
                  styles.line,
                  l.kind === 'user' && styles.lineUser,
                  l.kind === 'ai' && styles.lineAi,
                  l.kind === 'action' && styles.lineAction,
                  l.kind === 'info' && styles.lineAction,
                  l.kind === 'error' && styles.lineError,
                ]}
              >
                {l.kind === 'action' ? `· ${l.text}` : l.text}
              </Text>
            ))}
        {busy ? <ActivityIndicator color={colors.dim} style={styles.spinner} /> : null}
      </ScrollView>

      <View style={[styles.inputRow, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder="Dis-moi quoi faire…"
          placeholderTextColor={colors.dim}
          onSubmitEditing={() => void send(input)}
          returnKeyType="send"
          editable={!busy}
          multiline={false}
        />
        <Pressable style={[styles.send, (busy || !input.trim()) && styles.sendOff]} onPress={() => void send(input)} disabled={busy || !input.trim()}>
          <Text style={styles.sendText}>Envoyer</Text>
        </Pressable>
      </View>

      <CameraPanel
        visible={panelOpen}
        cam={session?.cam ?? null}
        onClose={() => setPanelOpen(false)}
        onChanged={(detail) => {
          push('action', detail);
          void refreshStatus();
        }}
      />
      <SettingsModal visible={settingsOpen} settings={settings} onClose={() => setSettingsOpen(false)} onSave={onSaveSettings} />
    </KeyboardAvoidingView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      {/* Android edge-to-edge : la fenêtre ne se redimensionne plus pour le clavier. Le KeyboardAvoidingView
          de React Native se trompe alors de hauteur et le champ de saisie passe sous le clavier. */}
      <KeyboardProvider>
        <Main />
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10 },
  conn: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  connText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  settingsLink: { color: colors.dim, fontSize: 15 },
  viewfinder: { width: '100%', aspectRatio: 3 / 2, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  viewfinderText: { color: colors.dim, fontSize: 14 },
  focusMark: { position: 'absolute', width: 56, height: 56, borderWidth: 2, borderRadius: 6, zIndex: 2 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 10, gap: 8 },
  chips: { flex: 1 },
  chip: { backgroundColor: colors.panel, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, marginRight: 5, alignItems: 'center' },
  menuBtn: { width: 42, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panel },
  menuBtnIcon: { color: colors.text, fontSize: 20 },
  battery: { color: colors.dim, fontSize: 13, fontWeight: '400' },
  chipLabel: { color: colors.dim, fontSize: 10, fontWeight: '700' },
  chipValue: { color: colors.text, fontSize: 14, fontWeight: '600' },
  shutter: { width: 58, height: 58, borderRadius: 29, borderWidth: 3, borderColor: colors.text, alignItems: 'center', justifyContent: 'center' },
  shutterPressed: { opacity: 0.4 },
  shutterInner: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.accent },
  autoBanner: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#2b1a17', borderColor: colors.accent, borderWidth: 1, borderRadius: 10, marginHorizontal: 12, marginBottom: 6, padding: 10, gap: 10 },
  autoTextBox: { flex: 1 },
  autoTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
  autoNote: { color: colors.dim, fontSize: 12, marginTop: 2 },
  stop: { backgroundColor: colors.accent, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10 },
  stopText: { color: '#fff', fontWeight: '700' },
  log: { flex: 1 },
  logContent: { paddingHorizontal: 12, paddingVertical: 6 },
  line: { color: colors.text, fontSize: 15, marginBottom: 6, lineHeight: 20 },
  lineUser: { alignSelf: 'flex-end', backgroundColor: colors.user, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, overflow: 'hidden' },
  lineAi: { alignSelf: 'flex-start', backgroundColor: colors.panel, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, overflow: 'hidden' },
  lineAction: { color: colors.dim, fontSize: 13, marginBottom: 3 },
  lineError: { color: colors.error, fontSize: 13 },
  suggestion: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 8 },
  suggestionText: { color: colors.text, fontSize: 14 },
  spinner: { alignSelf: 'flex-start', marginVertical: 6 },
  inputRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingTop: 8, gap: 8, borderTopWidth: 1, borderTopColor: colors.border },
  input: { flex: 1, backgroundColor: colors.panel, color: colors.text, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, fontSize: 16 },
  send: { backgroundColor: colors.accent, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 11 },
  sendOff: { opacity: 0.4 },
  sendText: { color: '#fff', fontWeight: '700' },
});
