import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';

import type { UsageResult } from '../../core/api/models';
import { formatSize } from '../../core/format';
import { humanizeError } from '../../core/humanizeError';
import type { Host } from '../../core/models/host';
import { Emoji, ErrorRetry, Group, Loading, Ring, Row, StatePage, Text } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Radii, Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import { emojiNameFor } from './entryEmoji';
import { folderLabel } from './paths';
import { barFraction, sharePercent } from './usageLogic';

/** What is eating space under one folder: each child with its total size and a bar, largest first. */
export function StorageUsageScreen({ host, path }: { host: Host; path: string }) {
  const c = useScheme();
  const [data, setData] = useState<UsageResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetchIt = useCallback(async (): Promise<{ ok: UsageResult } | { error: string }> => {
    try {
      return { ok: await (await clientForHost(host)).usage(path) };
    } catch (e) {
      return { error: humanizeError(e) };
    }
  }, [host, path]);
  const apply = useCallback((r: { ok: UsageResult } | { error: string }) => {
    if ('ok' in r) {
      setData(r.ok);
      setError(null);
    } else setError(r.error);
  }, []);
  useEffect(() => {
    let live = true;
    void fetchIt().then((r) => live && apply(r));
    return () => {
      live = false;
    };
  }, [apply, fetchIt]);

  const retry = () => {
    setError(null);
    void fetchIt().then(apply);
  };
  if (error && !data) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title: t('usageTitle') }} />
        <ErrorRetry message={t('errorLabel', { error })} onRetry={retry} />
      </View>
    );
  }
  if (!data) return <Loading />;
  if (data.entries.length === 0 && !data.partial) {
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ title: t('usageTitle') }} />
        <StatePage icon={<Emoji name="file_folder" size={40} />} title={t('usageEmptyTitle')} />
      </View>
    );
  }
  const total = formatSize(data.totalBytes);
  const [amount, unit] = total.split(' ');
  const name = folderLabel(data.path || path);
  return (
    <ScrollView
      contentContainerStyle={{ paddingBottom: Spacing.xl }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            apply(await fetchIt());
            setRefreshing(false);
          }}
        />
      }
    >
      <Stack.Screen options={{ title: t('usageTitle') }} />
      <View style={{ alignItems: 'center', paddingTop: Spacing.md, paddingHorizontal: Spacing.lg }}>
        <Ring percent={100} label={t('usageSummary', { path: name, size: total })}>
          <Text style={LumenType.title}>{amount}</Text>
          <Text muted style={LumenType.note}>{t('usageHere', { unit: unit ?? '' })}</Text>
        </Ring>
        <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="middle" style={[LumenType.appbar, { marginTop: Spacing.md, textAlign: 'center' }]}>{name}</Text>
        <Text muted style={[LumenType.note, { marginTop: Spacing.xs }]}>{t('usageTotal', { size: total })}</Text>
        {data.partial ? <Text muted style={[LumenType.note, { marginTop: Spacing.sm, textAlign: 'center' }]}>{t('usagePartial')}</Text> : null}
      </View>
      {data.entries.length > 0 ? (
        <Group>
          {data.entries.map((e) => (
            <View key={e.name}>
              <Row
                lead={<Emoji name={emojiNameFor(e)} size={40} />}
                title={e.name}
                subtitle={`${formatSize(e.bytes)} · ${sharePercent(e.bytes, data.totalBytes)}%`}
                accessibilityLabel={`${e.name}. ${formatSize(e.bytes)}`}
              />
              <View style={{ height: 4, borderRadius: Radii.control, marginLeft: 72, marginRight: Spacing.md, marginBottom: Spacing.sm, backgroundColor: c.fill2, overflow: 'hidden' }}>
                <View style={{ width: `${Math.round(barFraction(e, data.entries) * 100)}%`, height: 4, backgroundColor: c.onSurface }} />
              </View>
            </View>
          ))}
        </Group>
      ) : null}
    </ScrollView>
  );
}
