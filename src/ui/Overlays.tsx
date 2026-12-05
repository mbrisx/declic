import { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { histogramStats, type LiveViewInfo } from '../core/ccapi';
import type { LiveView } from '../core/liveview';
import { colors } from './theme';
import { t } from '../i18n';

const BINS = 64;

/** Histogramme et niveau électronique par-dessus le live view. */
export const Overlays = memo(function Overlays({
  live,
  histogram,
  level,
}: {
  live: LiveView | null;
  histogram: boolean;
  level: boolean;
}) {
  const [info, setInfo] = useState<LiveViewInfo | null>(null);

  useEffect(() => {
    if (!live || (!histogram && !level)) return;
    return live.subscribeInfo(setInfo, 700);
  }, [live, histogram, level]);

  if (!live || !info || (!histogram && !level)) return null;
  const lum = info.histogram?.[0];
  const stats = lum ? histogramStats(lum) : null;
  const bins: number[] = [];
  if (lum) {
    const per = Math.max(1, Math.floor(lum.length / BINS));
    for (let i = 0; i < lum.length; i += per) bins.push(lum.slice(i, i + per).reduce((a, b) => a + b, 0));
  }
  const peak = Math.max(1, ...bins);
  const roll = info.angle?.roll;
  const levelOk = roll !== undefined && Math.abs(roll) < 0.5;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {level && roll !== undefined ? (
        <>
          <View style={[styles.horizon, { transform: [{ rotate: `${-roll}deg` }], backgroundColor: levelOk ? colors.ok : '#ffffffcc' }]} />
          <Text style={[styles.levelText, levelOk && { color: colors.ok }]}>
            {roll > 0 ? '↻' : roll < 0 ? '↺' : ''} {Math.abs(roll).toFixed(1)}°
          </Text>
        </>
      ) : null}
      {histogram && bins.length > 0 ? (
        <View style={styles.histo}>
          <View style={styles.bars}>
            {bins.map((v, i) => (
              <View key={i} style={[styles.bar, { height: `${Math.max(2, (100 * v) / peak)}%` }]} />
            ))}
          </View>
          {stats ? (
            <Text style={styles.histoText}>
              {stats.shadowsClipped >= 2 ? t('noirs {0}% · ', stats.shadowsClipped) : ''}
              {stats.highlightsClipped >= 2 ? t('blancs {0}% · ', stats.highlightsClipped) : ''}
              {t('moy.')} {stats.mean}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  horizon: { position: 'absolute', left: '15%', right: '15%', top: '50%', height: 2, borderRadius: 1 },
  levelText: { position: 'absolute', top: 8, alignSelf: 'center', color: '#fff', fontSize: 13, fontWeight: '700', backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  histo: { position: 'absolute', left: 8, bottom: 8, width: 140, padding: 6, borderRadius: 8, backgroundColor: 'rgba(0,0,0,0.55)' },
  bars: { height: 48, flexDirection: 'row', alignItems: 'flex-end' },
  bar: { flex: 1, backgroundColor: '#ffffffd0' },
  histoText: { color: '#fff', fontSize: 10, marginTop: 3 },
});
