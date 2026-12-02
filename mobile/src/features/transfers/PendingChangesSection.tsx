import { View } from 'react-native';
import { useStore } from 'zustand';

import { humanizeError } from '../../core/humanizeError';
import { Button, Text, useDialogs, useToast } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { basenameOf } from '../explorer/paths';
import type { PendingChange } from './pendingChanges';
import { pendingChanges } from './pendingStore';

function titleOf(c: PendingChange): string {
  const name = basenameOf(c.path);
  switch (c.kind) {
    case 'newFolder':
      return t('pcNewFolder', { name });
    case 'newFile':
      return t('pcNewFile', { name });
    case 'rename':
      return t('pcRename', { name, newName: basenameOf(c.to) });
    case 'delete':
      return c.permanent ? t('pcDeleteForever', { name }) : t('pcDelete', { name });
    case 'save':
      return t('pcSave', { name });
  }
}

/**
 * The queued file changes on the Transfers screen: each says what it does and for which computer, then either that it
 * waits (and can be cancelled) or why it was not made (retry, discard, or overwrite a file that changed).
 */
export function PendingChangesSection({ nameOf }: { nameOf: (hostId: string) => string | undefined }) {
  const c = useScheme();
  const dialogs = useDialogs();
  const toast = useToast();
  const changes = useStore(pendingChanges.store, (s) => s.changes);
  if (changes.length === 0) return null;

  const act = (job: Promise<void>) => void job.catch((e) => toast.error(humanizeError(e)));

  /** Removes a change; typed text is only thrown away after the owner confirms. */
  async function discard(p: PendingChange) {
    if (p.kind === 'save') {
      const sure = await dialogs.confirm({ title: t('pcDiscardTitle'), description: t('pcDiscardSaveBody', { name: basenameOf(p.path) }), confirmLabel: t('discardButton'), cancelLabel: t('cancelButton'), destructive: true });
      if (!sure) return;
    }
    act(pendingChanges.remove(p.id));
  }

  return (
    <View>
      <Text accessibilityRole="header" style={[LumenType.sectionLabel, { paddingTop: Spacing.md3, paddingBottom: 6, paddingHorizontal: Spacing.md }]} color={c.wait}>
        {t('pcSectionTitle')}
      </Text>
      {changes.map((p) => (
        <View key={p.id} style={{ paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm }}>
          <Text style={LumenType.name}>{titleOf(p)}</Text>
          <Text style={LumenType.meta} color={p.error ? c.stop : c.onSurfaceVariant}>
            {[nameOf(p.hostId), p.error ?? t('trWaitingForComputer')].filter(Boolean).join(' · ')}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm }}>
            {p.error ? (
              <>
                <Button kind="text" size="s" label={t('retryButton')} onPress={() => act(pendingChanges.retry(p.id))} />
                {p.stale ? <Button kind="text" size="s" destructive label={t('overwriteButton')} onPress={() => act(pendingChanges.retry(p.id, { overwrite: true }))} /> : null}
                <Button kind="text" size="s" label={t('discardButton')} onPress={() => void discard(p)} />
              </>
            ) : (
              <Button kind="text" size="s" label={t('cancelButton')} onPress={() => void discard(p)} />
            )}
          </View>
        </View>
      ))}
    </View>
  );
}
