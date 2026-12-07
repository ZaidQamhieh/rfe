import { CornerDownRight, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { FlatList, View } from 'react-native';

import { can, type ArchiveEntry, type Entry } from '../../../core/api/models';
import { formatSize } from '../../../core/format';
import type { Host } from '../../../core/models/host';
import { Button, CardRow, Emoji, Pressable, Row, Text, useToast } from '../../../design/components';
import { useScheme } from '../../../design/theme';
import { Spacing } from '../../../design/tokens';
import { t } from '../../../i18n';
import { emojiNameFor } from '../../explorer/entryEmoji';
import { extractToFreshFolder } from '../../explorer/extractToFolder';
import { isExtractableArchive } from '../../explorer/metaLogic';
import { useFileCapabilities } from '../../explorer/useFileCapabilities';
import { clientForHost } from '../../../services';
import { humanizeError } from '../../../core/humanizeError';
import { PAGER_CHIP_CLEARANCE } from '../pagerChip';
import { PreviewError, PreviewLoading } from '../PreviewChrome';

/** Port of ArchivePreviewScreen: the agent lists the archive; tapping a folder filters to its prefix. */
export function ArchiveViewer({ host, entry }: { host: Host; entry: Entry }) {
  const c = useScheme();
  const [entries, setEntries] = useState<ArchiveEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [attempt, setAttempt] = useState(0);
  const caps = useFileCapabilities(host);
  const toast = useToast();
  const [extracting, setExtracting] = useState(false);
  const extract = async () => {
    setExtracting(true);
    try {
      toast.success(t('extractedToFolder', { folder: await extractToFreshFolder(await clientForHost(host), entry) }));
    } catch (e) {
      toast.error(t('extractFailed', { error: humanizeError(e) }));
    } finally {
      setExtracting(false);
    }
  };

  useEffect(() => {
    let live = true;
    clientForHost(host)
      .then((client) => client.archiveList(entry.path))
      .then(
        (l) => live && setEntries(l),
        (e) => live && setError(humanizeError(e)),
      );
    return () => {
      live = false;
    };
  }, [host, entry.path, attempt]);

  if (error) {
    return (
      <PreviewError
        message={t('archiveReadFailed', { error })}
        onRetry={() => {
          setError(null);
          setEntries(null);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  if (!entries) return <PreviewLoading message={t('archiveLoading')} />;
  const shown = filter ? entries.filter((e) => e.path.startsWith(filter)) : entries;
  return (
    <View style={{ flex: 1 }}>
      <Text variant="bodySmall" muted style={{ alignSelf: 'flex-end', paddingHorizontal: Spacing.md, paddingTop: Spacing.xs }}>
        {t('archiveEntryCount', { count: entries.length })}
      </Text>
      {filter ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: 18, paddingVertical: Spacing.sm }}>
          <CornerDownRight size={16} color={c.onSurfaceVariant} />
          <Text numberOfLines={1} muted style={{ flex: 1, fontSize: 12.5 }}>{`/${filter}`}</Text>
          <Pressable onPress={() => setFilter('')} accessibilityLabel={t('archiveClearFilter')}>
            <X size={18} color={c.onSurfaceVariant} />
          </Pressable>
        </View>
      ) : null}
      {shown.length === 0 ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Text>{t('archiveEmpty')}</Text>
        </View>
      ) : (
        <FlatList
          data={shown}
          ListFooterComponent={
            can(caps, 'modify') && isExtractableArchive(entry.name) ? (
              <View style={{ alignItems: 'center', paddingTop: Spacing.md }}>
                <Button size="lg" label={t('extractToFolderButton')} busy={extracting} onPress={() => void extract()} />
              </View>
            ) : null
          }
          keyExtractor={(e) => e.path}
          contentContainerStyle={{ paddingTop: Spacing.md2, paddingBottom: PAGER_CHIP_CLEARANCE }}
          renderItem={({ item: e, index }) => (
            <CardRow index={index} count={shown.length}>
              <Row
                lead={<Emoji name={emojiNameFor({ isDir: e.isDir, name: e.path.replace(/\/$/, '').split('/').pop() ?? e.path })} size={28} />}
                title={e.path}
                subtitle={e.isDir ? undefined : formatSize(e.size)}
                onPress={e.isDir ? () => setFilter(e.path) : undefined}
              />
            </CardRow>
          )}
        />
      )}
    </View>
  );
}
