import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { CardStatus, Ccapi, DetailSetting, SettingEntry, SettingField, SettingInfo } from '../core/ccapi';
import type { Timelapse } from '../core/timelapse';
import { colors } from './theme';
import { t } from '../i18n';

const LABELS: Record<string, string> = {
  shootingmodedial: t('Mode (molette)'),
  shootingmode: 'Mode',
  av: t('Ouverture'),
  tv: t('Vitesse'),
  iso: 'ISO',
  exposure: t('Correction d\'exposition'),
  aeb: t('Bracketing d\'exposition'),
  metering: t('Mesure'),
  afmethod: t('Méthode AF'),
  afoperation: t('Mode AF'),
  drive: t('Acquisition'),
  wb: t('Balance des blancs'),
  colortemperature: t('Température de couleur'),
  wbshift: t('Décalage de balance des blancs'),
  wbbracket: t('Bracketing de balance des blancs'),
  colorspace: t('Espace couleur'),
  picturestyle: t('Style d\'image'),
  stillimagequality: t('Qualité d\'image'),
  stillimageaspectratio: t('Format d\'image'),
  flash: 'Flash',
  moviequality: t('Qualité vidéo'),
  soundrecording: t('Son'),
  'soundrecording/level': t('Niveau d\'enregistrement'),
  'soundrecording/windfilter': t('Filtre anti-vent'),
  'soundrecording/attenuator': t('Atténuateur'),
};

const STYLE_NAMES: Record<string, string> = {
  auto: 'Auto',
  standard: 'Standard',
  portrait: 'Portrait',
  landscape: t('Paysage'),
  finedetail: t('Détails fins'),
  neutral: t('Neutre'),
  faithful: t('Fidèle'),
  monochrome: 'Monochrome',
  userdef1: t('Utilisateur 1'),
  userdef2: t('Utilisateur 2'),
  userdef3: t('Utilisateur 3'),
};

const FIELD_LABELS: Record<string, string> = {
  ba: t('Bleu (−) / Ambre (+)'),
  mg: t('Magenta (−) / Vert (+)'),
  sharpness_strength: t('Netteté : force'),
  sharpness_fineness: t('Netteté : finesse'),
  sharpness_threshold: t('Netteté : seuil'),
  contrast: t('Contraste'),
  saturation: 'Saturation',
  colortone: t('Teinte'),
  filtereffect: t('Effet de filtre'),
  toningeffect: t('Virage'),
  raw: 'RAW',
  jpeg: 'JPEG',
};

function labelFor(path: string): string {
  if (LABELS[path]) return LABELS[path];
  const style = /^picturestyle\/([^/]+)$/.exec(path);
  if (style) return t('Style {0} : paramètres', STYLE_NAMES[style[1]] ?? style[1]);
  const base = /^picturestyle\/([^/]+)\/basepicturestyle$/.exec(path);
  if (base) return t('Style {0} : style de base', STYLE_NAMES[base[1]] ?? base[1]);
  return path;
}

type Section = 'expo' | 'focus' | 'color' | 'image' | 'movie' | 'other';
const SECTIONS: { id: Section; title: string }[] = [
  { id: 'expo', title: t('Exposition') },
  { id: 'focus', title: t('Mise au point et acquisition') },
  { id: 'color', title: t('Couleur et style') },
  { id: 'image', title: 'Image' },
  { id: 'movie', title: t('Vidéo et son') },
  { id: 'other', title: t('Autres') },
];

function sectionOf(path: string): Section {
  const root = path.split('/')[0];
  if (['shootingmodedial', 'shootingmode', 'av', 'tv', 'iso', 'exposure', 'aeb', 'metering'].includes(root)) return 'expo';
  if (['afmethod', 'afoperation', 'drive'].includes(root)) return 'focus';
  if (['wb', 'colortemperature', 'wbshift', 'wbbracket', 'colorspace', 'picturestyle'].includes(root)) return 'color';
  if (['stillimagequality', 'stillimageaspectratio', 'flash'].includes(root)) return 'image';
  if (root.startsWith('movie') || root.startsWith('sound')) return 'movie';
  return 'other';
}

const ORDER = ['shootingmodedial', 'av', 'tv', 'iso', 'exposure', 'metering', 'aeb', 'afmethod', 'afoperation', 'drive', 'wb', 'colortemperature', 'wbshift', 'wbbracket', 'picturestyle', 'colorspace'];
function rank(path: string): number {
  const i = ORDER.indexOf(path);
  return i < 0 ? ORDER.length : i;
}

type Row = { kind: 'simple'; path: string; entry: SettingEntry } | { kind: 'detail'; path: string; detail: DetailSetting };

const SHORT: Record<string, string> = {
  ba: 'BA',
  mg: 'MG',
  sharpness_strength: t('Force'),
  sharpness_fineness: t('Finesse'),
  sharpness_threshold: t('Seuil'),
  contrast: t('Contraste'),
  saturation: 'Saturation',
  colortone: t('Teinte'),
  filtereffect: t('Filtre'),
  toningeffect: t('Virage'),
  raw: 'RAW',
  jpeg: 'JPEG',
};

function summary(detail: DetailSetting): string {
  return detail.fields.map((f) => (f.key ? `${SHORT[f.key] ?? f.key} ${f.value}` : String(f.value))).join(' · ');
}

type DisplayKey = 'smoothLiveView' | 'showHistogram' | 'showLevel';

const FUNCTION_LABELS: Record<'beep' | 'displayoff' | 'autopoweroff', string> = {
  beep: t('Bips'),
  displayoff: t('Extinction de l\'écran (s)'),
  autopoweroff: t('Mise en veille (s)'),
};

function formatBytes(n?: number): string {
  if (n === undefined) return '?';
  return n >= 1e9 ? t('{0} Go', (n / 1e9).toFixed(1)) : t('{0} Mo', Math.round(n / 1e6));
}

interface Props {
  visible: boolean;
  cam: Ccapi | null;
  timelapse: Timelapse | null;
  timelapseRunning: boolean;
  display: { smooth: boolean; histogram: boolean; level: boolean };
  onToggleDisplay: (key: DisplayKey) => void;
  onClose: () => void;
  /** Appelé après chaque action réussie, pour rafraîchir l'écran principal et le journal. */
  onChanged: (detail: string) => void;
}

export function CameraPanel({ visible, cam, timelapse, timelapseRunning, display, onToggleDisplay, onClose, onChanged }: Props) {
  const insets = useSafeAreaInsets();
  const [entries, setEntries] = useState<SettingEntry[]>([]);
  const [details, setDetails] = useState<DetailSetting[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [allStyles, setAllStyles] = useState(false);
  const [card, setCard] = useState<CardStatus | null>(null);
  const [functions, setFunctions] = useState<Partial<Record<'beep' | 'displayoff' | 'autopoweroff', SettingInfo>>>({});
  const [author, setAuthor] = useState('');
  const [copyright, setCopyright] = useState('');
  const [tlInterval, setTlInterval] = useState(10);
  const [tlCount, setTlCount] = useState(60);

  const loadDevice = useCallback(async () => {
    if (!cam) return;
    setCard(await cam.cardStatus());
    const f: Partial<Record<'beep' | 'displayoff' | 'autopoweroff', SettingInfo>> = {};
    for (const name of ['beep', 'displayoff', 'autopoweroff'] as const) {
      const info = await cam.functionSetting(name).catch(() => null);
      if (info) f[name] = info;
    }
    setFunctions(f);
    setAuthor(await cam.registeredName('author').catch(() => ''));
    setCopyright(await cam.registeredName('copyright').catch(() => ''));
  }, [cam]);

  const loadSimple = useCallback(async () => {
    if (!cam) return;
    setEntries(await cam.allSettings());
  }, [cam]);

  const loadDetails = useCallback(async () => {
    if (!cam) return;
    setDetails(await cam.detailSettings());
  }, [cam]);

  // Chargé à l'ouverture du panneau (onShow), pas dans un effet.
  const reload = () => {
    if (!cam) return;
    setLoading(true);
    setError(null);
    setDetails(null);
    loadSimple()
      .then(loadDetails)
      .then(loadDevice)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  };

  const currentStyle = entries.find((e) => e.name === 'picturestyle')?.value;

  const rows = useMemo(() => {
    const list: Row[] = [
      ...entries.map((entry): Row => ({ kind: 'simple', path: entry.name, entry })),
      ...(details ?? [])
        .filter((d) => {
          // Paramètres des styles : celui du style choisi, les autres sur demande.
          const m = /^picturestyle\/([^/]+)(\/basepicturestyle)?$/.exec(d.path);
          return !m || allStyles || m[1] === currentStyle;
        })
        .map((detail): Row => ({ kind: 'detail', path: detail.path, detail })),
    ];
    return list.sort((a, b) => rank(a.path.split('/')[0]) - rank(b.path.split('/')[0]) || a.path.localeCompare(b.path));
  }, [entries, details, allStyles, currentStyle]);

  const run = async (key: string, job: () => Promise<string>, reload: 'simple' | 'details' | 'both' | 'none') => {
    if (pending) return;
    setPending(key);
    setError(null);
    try {
      onChanged(await job());
      if (reload === 'none') return;
      if (reload !== 'details') await loadSimple();
      if (reload !== 'simple') await loadDetails();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(null);
    }
  };

  const need = (): Ccapi => {
    if (!cam) throw new Error(t('L\'appareil n\'est pas connecté.'));
    return cam;
  };

  const chooseSimple = (name: string, value: string) =>
    run(`${name}=${value}`, async () => t('{0} : {1}', labelFor(name), await need().setSetting(name, value)), name === 'picturestyle' ? 'both' : 'simple');

  const chooseDetail = (path: string, field: SettingField, value: string | number) =>
    run(
      `${path}.${field.key}=${value}`,
      async () => {
        const applied = await need().setDetail(path, field.key, value);
        return t('{0} : {1}', `${labelFor(path)}${field.key ? ` · ${FIELD_LABELS[field.key] ?? field.key}` : ''}`, applied);
      },
      'details',
    );

  const focus = (direction: 'near' | 'far', step: 1 | 3) =>
    run(
      `focus-${direction}${step}`,
      async () => {
        await need().driveFocus(direction, step);
        return t('Mise au point manuelle : {0}', direction === 'near' ? t('plus près') : t('plus loin'));
      },
      'simple',
    );

  const renderField = (path: string, f: SettingField) => {
    if (f.kind === 'fixed') {
      return <Text style={styles.fixedValue}>{f.value} {t('· non modifiable')}</Text>;
    }
    if (f.kind === 'range') {
      const busyKey = (v: number) => `${path}.${f.key}=${v}`;
      const busy = pending === busyKey(f.value - f.step) || pending === busyKey(f.value + f.step);
      return (
        <View style={styles.stepper}>
          <Pressable
            style={[styles.stepBtn, f.value <= f.min && styles.stepOff]}
            disabled={f.value <= f.min}
            onPress={() => void chooseDetail(path, f, f.value - f.step)}
          >
            <Text style={styles.stepText}>−</Text>
          </Pressable>
          <View style={styles.stepValue}>
            {busy ? <ActivityIndicator size="small" color={colors.text} /> : <Text style={styles.stepValueText}>{f.value}</Text>}
            <Text style={styles.stepRange}>
              {f.min} à {f.max}
            </Text>
          </View>
          <Pressable
            style={[styles.stepBtn, f.value >= f.max && styles.stepOff]}
            disabled={f.value >= f.max}
            onPress={() => void chooseDetail(path, f, f.value + f.step)}
          >
            <Text style={styles.stepText}>+</Text>
          </Pressable>
        </View>
      );
    }
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
        {f.options.map((o) => (
          <Option
            key={o}
            label={o}
            selected={o === f.value}
            busy={pending === `${path}.${f.key}=${o}`}
            onPress={() => void chooseDetail(path, f, o)}
          />
        ))}
      </ScrollView>
    );
  };

  const renderRow = (row: Row) => {
    const expanded = open === row.path;
    if (row.kind === 'simple') {
      const e = row.entry;
      const editable = e.options.length > 0;
      return (
        <View key={row.path} style={styles.row}>
          <Pressable style={styles.rowHead} onPress={() => editable && setOpen(expanded ? null : row.path)} disabled={!editable}>
            <Text style={styles.rowLabel}>{labelFor(e.name)}</Text>
            <Text style={[styles.rowValue, !editable && styles.rowLocked]}>
              {e.name === 'picturestyle' ? (STYLE_NAMES[e.value] ?? e.value) : e.value}
              {editable ? '' : t('  · fixe')}
            </Text>
          </Pressable>
          {expanded ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
              {e.options.map((o) => (
                <Option
                  key={o}
                  label={e.name === 'picturestyle' ? (STYLE_NAMES[o] ?? o) : o}
                  selected={o === e.value}
                  busy={pending === `${e.name}=${o}`}
                  onPress={() => void chooseSimple(e.name, o)}
                />
              ))}
            </ScrollView>
          ) : null}
        </View>
      );
    }
    const d = row.detail;
    const editable = d.fields.some((f) => f.kind !== 'fixed');
    return (
      <View key={row.path} style={styles.row}>
        <Pressable style={styles.rowHead} onPress={() => setOpen(expanded ? null : row.path)}>
          <Text style={[styles.rowLabel, styles.rowLabelDetail]}>{labelFor(d.path)}</Text>
          <Text style={[styles.rowValue, styles.rowSummary, !editable && styles.rowLocked]} numberOfLines={1}>
            {summary(d)}
          </Text>
        </Pressable>
        {expanded ? (
          <View style={styles.fields}>
            {d.fields.map((f) => (
              <View key={f.key ?? 'value'} style={styles.field}>
                {f.key ? <Text style={styles.fieldLabel}>{FIELD_LABELS[f.key] ?? f.key}</Text> : null}
                {renderField(d.path, f)}
              </View>
            ))}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose} onShow={reload}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.header}>
          <Text style={styles.title}>{t('Réglages de l’appareil')}</Text>
          <Pressable onPress={onClose} hitSlop={12}>
            <Text style={styles.close}>{t('Fermer')}</Text>
          </Pressable>
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}

        <KeyboardAwareScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" bottomOffset={24}>
          <Text style={styles.section}>{t('Affichage')}</Text>
          <Toggle label={t('Histogramme')} on={display.histogram} onPress={() => onToggleDisplay('showHistogram')} />
          <Toggle label={t('Niveau électronique')} on={display.level} onPress={() => onToggleDisplay('showLevel')} />
          <Toggle
            label={t('Live view fluide (expérimental)')}
            hint={t('Flux continu du boîtier. Coupé automatiquement s\'il se fige ou gêne les autres commandes.')}
            on={display.smooth}
            onPress={() => onToggleDisplay('smoothLiveView')}
          />

          <Text style={styles.section}>{t('Commandes')}</Text>
          <View style={styles.actions}>
            <Action
              label="Autofocus"
              busy={pending === 'af'}
              onPress={() =>
                run(
                  'af',
                  async () => {
                    const r = await need().autofocus();
                    return r === 'ok' ? t('Mise au point faite') : r === 'failed' ? t('Mise au point échouée') : t('Autofocus lancé');
                  },
                  'simple',
                )
              }
            />
            <Action
              label={recording ? t('Arrêter la vidéo') : t('Filmer')}
              busy={pending === 'rec'}
              danger={recording}
              onPress={() =>
                run(
                  'rec',
                  async () => {
                    await need().record(recording ? 'stop' : 'start');
                    setRecording(!recording);
                    return recording ? t('Vidéo arrêtée') : t('Vidéo démarrée');
                  },
                  'simple',
                )
              }
            />
          </View>
          <Text style={styles.hint}>{t('Mise au point manuelle (objectif en AF)')}</Text>
          <View style={styles.actions}>
            <Action label={t('« Près')} busy={pending === 'focus-near3'} onPress={() => focus('near', 3)} />
            <Action label={t('‹ Près')} busy={pending === 'focus-near1'} onPress={() => focus('near', 1)} />
            <Action label={t('Loin ›')} busy={pending === 'focus-far1'} onPress={() => focus('far', 1)} />
            <Action label={t('Loin »')} busy={pending === 'focus-far3'} onPress={() => focus('far', 3)} />
          </View>
          <Text style={styles.hint}>{t('Touche le live view pour faire la mise au point à cet endroit.')}</Text>
          <Text style={styles.hint}>{t('Déclencheur')}</Text>
          <View style={styles.actions}>
            <Action
              label={t('Mi-course (verrouiller)')}
              busy={pending === 'half'}
              onPress={() =>
                run(
                  'half',
                  async () => {
                    await need().shutterButton('half_press', true);
                    return t('Mise au point et exposition verrouillées (mi-course)');
                  },
                  'none',
                )
              }
            />
            <Action
              label={t('Relâcher')}
              busy={pending === 'release'}
              onPress={() =>
                run(
                  'release',
                  async () => {
                    await need().shutterButton('release', false);
                    return t('Déclencheur relâché');
                  },
                  'none',
                )
              }
            />
          </View>

          <Text style={styles.section}>{t('Pose longue et time-lapse')}</Text>
          <Text style={styles.hint}>{t('Pose longue : boîtier en M, vitesse sur Bulb.')}</Text>
          <View style={styles.actions}>
            {[5, 10, 30, 60, 120].map((sec) => (
              <Action
                key={sec}
                label={sec >= 60 ? `${sec / 60} min` : `${sec} s`}
                busy={pending === `bulb${sec}`}
                onPress={() =>
                  run(
                    `bulb${sec}`,
                    async () => {
                      await need().bulb(sec);
                      return t('Pose longue de {0} s terminée', sec);
                    },
                    'none',
                  )
                }
              />
            ))}
          </View>
          <Text style={styles.hint}>{t('Time-lapse : intervalle')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
            {[2, 5, 10, 30, 60, 300].map((v) => (
              <Option key={v} label={v >= 60 ? `${v / 60} min` : `${v} s`} selected={tlInterval === v} busy={false} onPress={() => setTlInterval(v)} />
            ))}
          </ScrollView>
          <Text style={styles.hint}>{t('Nombre de photos')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
            {[10, 30, 60, 120, 300, 0].map((v) => (
              <Option key={v} label={v === 0 ? t('Illimité (1 h max)') : String(v)} selected={tlCount === v} busy={false} onPress={() => setTlCount(v)} />
            ))}
          </ScrollView>
          <View style={styles.actions}>
            <Action
              label={timelapseRunning ? t('Arrêter le time-lapse') : t('Lancer le time-lapse')}
              danger={timelapseRunning}
              onPress={() =>
                run(
                  'tl',
                  async () => {
                    if (!timelapse) throw new Error(t('L\'appareil n\'est pas connecté.'));
                    return timelapse.current.running
                      ? timelapse.stop()
                      : timelapse.start({ intervalS: tlInterval, count: tlCount, maxMinutes: 60 });
                  },
                  'none',
                )
              }
            />
          </View>

          {loading && entries.length === 0 ? <ActivityIndicator color={colors.dim} style={styles.spinner} /> : null}
          {SECTIONS.map((sec) => {
            const list = rows.filter((r) => sectionOf(r.path) === sec.id);
            if (list.length === 0 && !(sec.id === 'color' && details === null && entries.length > 0)) return null;
            return (
              <View key={sec.id}>
                <Text style={styles.section}>{sec.title}</Text>
                {list.map(renderRow)}
                {sec.id === 'color' && details === null && entries.length > 0 ? (
                  <View style={styles.loadingRow}>
                    <ActivityIndicator size="small" color={colors.dim} />
                    <Text style={styles.hint}>{t('Lecture des réglages détaillés…')}</Text>
                  </View>
                ) : null}
                {sec.id === 'color' && details && details.some((d) => d.path.startsWith('picturestyle/')) ? (
                  <Pressable onPress={() => setAllStyles(!allStyles)} style={styles.linkRow}>
                    <Text style={styles.link}>
                      {allStyles ? t('Afficher seulement le style choisi') : t('Afficher les paramètres de tous les styles')}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
          <Text style={styles.hint}>
            {t('Les réglages marqués « fixe » dépendent de la molette de mode du boîtier, qui ne se tourne pas à distance.')}
          </Text>

          <Text style={styles.section}>{t('Boîtier')}</Text>
          {card ? (
            <Text style={styles.info}>
              {[
                card.shotsLeft !== undefined ? t('{0} photos restantes', card.shotsLeft) : null,
                card.videoSecondsLeft !== undefined ? t('{0} min de vidéo', Math.floor(card.videoSecondsLeft / 60)) : null,
                card.freeBytes !== undefined ? t('{0} libres sur {1}', formatBytes(card.freeBytes), formatBytes(card.capacityBytes)) : null,
                card.temperature ? t('température : {0}', card.temperature) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <Action
              label={t('Mettre à l\'heure du téléphone')}
              busy={pending === 'time'}
              onPress={() => run('time', async () => t('Boîtier mis à l\'heure : {0}', await need().syncDateTime()), 'none')}
            />
          </View>
          {(['beep', 'displayoff', 'autopoweroff'] as const).map((name) => {
            const f = functions[name];
            if (!f) return null;
            return (
              <View key={name} style={styles.field}>
                <Text style={styles.fieldLabel}>{FUNCTION_LABELS[name]}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.options}>
                  {f.options.map((o) => (
                    <Option
                      key={o}
                      label={o === 'disable' ? (name === 'beep' ? t('coupés') : t('jamais')) : o === 'enable' ? t('activés') : o === 'disabletouch' ? t('sauf tactile') : o}
                      selected={o === f.value}
                      busy={pending === `${name}=${o}`}
                      onPress={() =>
                        void run(
                          `${name}=${o}`,
                          async () => {
                            const applied = await need().setFunctionSetting(name, o);
                            setFunctions((all) => ({ ...all, [name]: { ...f, value: applied } }));
                            return `${FUNCTION_LABELS[name]} : ${applied}`;
                          },
                          'none',
                        )
                      }
                    />
                  ))}
                </ScrollView>
              </View>
            );
          })}
          <NameField
            label={t('Auteur (inscrit dans les photos)')}
            value={author}
            onChange={setAuthor}
            busy={pending === 'author'}
            onSave={() =>
              run(
                'author',
                async () => {
                  await need().setRegisteredName('author', author.trim());
                  return t('Auteur : {0}', author.trim() || t('(vide)'));
                },
                'none',
              )
            }
          />
          <NameField
            label={t('Copyright (inscrit dans les photos)')}
            value={copyright}
            onChange={setCopyright}
            busy={pending === 'copyright'}
            onSave={() =>
              run(
                'copyright',
                async () => {
                  await need().setRegisteredName('copyright', copyright.trim());
                  return t('Copyright : {0}', copyright.trim() || t('(vide)'));
                },
                'none',
              )
            }
          />
        </KeyboardAwareScrollView>
      </View>
    </Modal>
  );
}

function Toggle(props: { label: string; hint?: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable style={styles.toggleRow} onPress={props.onPress}>
      <View style={styles.toggleText}>
        <Text style={styles.rowLabel}>{props.label}</Text>
        {props.hint ? <Text style={styles.hint}>{props.hint}</Text> : null}
      </View>
      <View style={[styles.switch, props.on && styles.switchOn]}>
        <View style={[styles.knob, props.on && styles.knobOn]} />
      </View>
    </Pressable>
  );
}

function NameField(props: { label: string; value: string; onChange: (v: string) => void; onSave: () => void; busy: boolean }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{props.label}</Text>
      <View style={styles.nameRow}>
        <TextInput
          style={styles.input}
          value={props.value}
          onChangeText={props.onChange}
          placeholderTextColor={colors.dim}
          placeholder={t('(vide)')}
          autoCorrect={false}
        />
        <Pressable style={styles.saveBtn} onPress={props.onSave}>
          {props.busy ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.saveText}>{t('OK')}</Text>}
        </Pressable>
      </View>
    </View>
  );
}

function Option(props: { label: string; selected: boolean; busy: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={[styles.option, props.selected && styles.optionSelected]}
      onPress={() => (props.selected ? undefined : props.onPress())}
    >
      {props.busy ? (
        <ActivityIndicator size="small" color={colors.text} />
      ) : (
        <Text style={[styles.optionText, props.selected && styles.optionTextSelected]}>{props.label}</Text>
      )}
    </Pressable>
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
  sheet: { maxHeight: '85%', backgroundColor: colors.bg, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderTopWidth: 1, borderColor: colors.border },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  title: { color: colors.text, fontSize: 18, fontWeight: '700' },
  close: { color: colors.accent, fontSize: 16 },
  error: { color: colors.error, fontSize: 13, paddingHorizontal: 16, paddingBottom: 4 },
  content: { paddingHorizontal: 16, paddingBottom: 16 },
  section: { color: colors.dim, fontSize: 12, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase', marginTop: 16, marginBottom: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 6, marginTop: 4 },
  action: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, minWidth: 72, alignItems: 'center' },
  actionDanger: { borderColor: colors.accent },
  actionText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  hint: { color: colors.dim, fontSize: 12, marginTop: 4, marginBottom: 6 },
  spinner: { marginVertical: 12 },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  linkRow: { paddingVertical: 10 },
  link: { color: colors.accent, fontSize: 13 },
  row: { borderBottomWidth: 1, borderBottomColor: colors.border },
  rowHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, gap: 12 },
  rowLabel: { color: colors.text, fontSize: 15 },
  rowLabelDetail: { flexShrink: 1 },
  rowValue: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  rowSummary: { fontSize: 13, flexShrink: 1, textAlign: 'right' },
  rowLocked: { color: colors.dim, fontWeight: '400' },
  options: { gap: 6, paddingBottom: 12 },
  option: { backgroundColor: colors.panel, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: colors.border, minWidth: 48, alignItems: 'center' },
  optionSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  optionText: { color: colors.text, fontSize: 14 },
  optionTextSelected: { color: '#fff', fontWeight: '700' },
  fields: { paddingBottom: 10, gap: 10 },
  field: { gap: 6 },
  fieldLabel: { color: colors.dim, fontSize: 13 },
  fixedValue: { color: colors.dim, fontSize: 14 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepBtn: { width: 44, height: 40, borderRadius: 10, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  stepOff: { opacity: 0.35 },
  stepText: { color: colors.text, fontSize: 20, fontWeight: '700' },
  stepValue: { minWidth: 72, alignItems: 'center' },
  stepValueText: { color: colors.accent, fontSize: 18, fontWeight: '700' },
  stepRange: { color: colors.dim, fontSize: 11 },
  info: { color: colors.text, fontSize: 14, marginBottom: 6 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, gap: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  toggleText: { flex: 1 },
  switch: { width: 44, height: 26, borderRadius: 13, backgroundColor: colors.border, padding: 3 },
  switchOn: { backgroundColor: colors.accent },
  knob: { width: 20, height: 20, borderRadius: 10, backgroundColor: '#fff' },
  knobOn: { transform: [{ translateX: 18 }] },
  nameRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: { flex: 1, backgroundColor: colors.panel, color: colors.text, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 15, borderWidth: 1, borderColor: colors.border },
  saveBtn: { backgroundColor: colors.accent, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 11 },
  saveText: { color: '#fff', fontWeight: '700' },
});
