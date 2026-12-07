import { useMemo } from 'react';
import { FlatList, ScrollView, View } from 'react-native';

import type { Entry } from '../../../core/api/models';
import type { Host } from '../../../core/models/host';
import { Text } from '../../../design/components';
import { LumenSize } from '../../../design/lumen';
import { useScheme } from '../../../design/theme';
import { FontFamily, Spacing } from '../../../design/tokens';
import { t } from '../../../i18n';
import { parseCsv } from '../csv';
import { EmptyFileNotice, textStateView, usePreviewText } from './TextViewer';

const COL_WIDTH = 140;

/** Port of CsvPreviewScreen: header row + up to 1000 rows in a two-way scrolling table, row count on top. */
export function CsvViewer({ host, entry }: { host: Host; entry: Entry }) {
  const c = useScheme();
  const { file, text, retry } = usePreviewText(host, entry);
  const data = useMemo(() => (text.status === 'ready' ? parseCsv(text.text) : null), [text]);
  const pending = textStateView(file, text, retry, t('loadingCsv'));
  if (pending) return pending;
  if (!data || (data.headers.length === 0 && data.rows.length === 0)) return <EmptyFileNotice />;
  const cols = data.headers.length;
  const width = cols * COL_WIDTH;
  const cell = (v: string, header: boolean, key: number) => (
    <Text key={key} numberOfLines={header ? 1 : 3} style={{ width: COL_WIDTH, paddingHorizontal: 10, paddingVertical: Spacing.sm, fontSize: 13, fontFamily: header ? FontFamily.semibold : FontFamily.regular }}>
      {v}
    </Text>
  );
  return (
    <View style={{ flex: 1 }}>
      <Text variant="bodySmall" muted style={{ alignSelf: 'center', paddingTop: Spacing.sm }}>
        {t('csvRowCount', { count: data.totalRows })}
      </Text>
      <ScrollView horizontal style={{ margin: Spacing.md, borderRadius: LumenSize.cardRadius, backgroundColor: c.surfaceContainerLowest }} contentContainerStyle={{ padding: Spacing.md }}>
        <View style={{ width }}>
          <View style={{ flexDirection: 'row', borderBottomWidth: 1, borderColor: c.rule }}>{data.headers.map((h, i) => cell(h, true, i))}</View>
          <FlatList
            data={data.rows}
            keyExtractor={(_, i) => String(i)}
            style={{ width }}
            initialNumToRender={40}
            renderItem={({ item }) => (
              <View style={{ flexDirection: 'row', borderBottomWidth: 1, borderColor: c.rule }}>{Array.from({ length: cols }, (_, i) => cell(item[i] ?? '', false, i))}</View>
            )}
          />
        </View>
      </ScrollView>
    </View>
  );
}
