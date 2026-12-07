import { ShieldX } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';

import type { AgentStatus, Drive, Health } from '../../core/api/models';
import { formatSize } from '../../core/format';
import { ignoreError } from '../../core/log';
import type { Host } from '../../core/models/host';
import { EmptyState, Emoji, ErrorRetry, Group, ListingSkeleton, Loading, PageHead, Row, StatePill, Text, TopBar } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { AgentApiError } from '../../core/api/agentClient';
import { CertPinMismatch } from '../../core/api/pin';
import { clientForHost, keyValue } from '../../services';
import { humanizeError } from '../../core/humanizeError';
import { t } from '../../i18n';
import { ConnectionPill } from './Bars';
import { OfflineHostBanner } from './OfflineHostBanner';
import { folderLabel } from './paths';
import { resolveRoots, type RootResolution } from './rootResolution';
import { loadRoots, saveRoots } from './rootsCache';

/** Resolves what this device may browse on a host (allowed roots, Windows drives, or nothing) and lets the user pick a root. */
export function HostRootView({ host, health, initialPath, onSelectRoot }: { host: Host; health: Health | null; initialPath?: string; onSelectRoot: (root: string, initialPath?: string) => void }) {
  const [res, setRes] = useState<RootResolution | null>(null);
  const [drives, setDrives] = useState<Drive[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [untrusted, setUntrusted] = useState(false);

  const load = useCallback(() => {
    let live = true;
    (async () => {
      const client = await clientForHost(host);
      try {
        const settings: AgentStatus = await client.status();
        const r = resolveRoots(settings, health, initialPath);
        const drives = r.kind === 'drives' ? await client.drives() : null;
        if (!settings.accessDenied) await saveRoots(keyValue, host.id, { roots: settings.roots, os: health?.os, drives: drives ?? undefined }).catch(ignoreError('save roots'));
        return { r, drives, offline: false };
      } catch (e) {
        // Unreachable host: fall back to what it last allowed, so cached listings stay browsable.
        const cached = e instanceof AgentApiError && e.code === 'CONNECTION' ? await loadRoots(keyValue, host.id) : null;
        if (!cached) throw e;
        return { r: resolveRoots({ roots: cached.roots, accessDenied: false }, health ?? (cached.os ? { os: cached.os } : null), initialPath), drives: cached.drives ?? null, offline: true };
      }
    })().then(
      ({ r, drives, offline: off }) => {
        if (!live) return;
        setOffline(off);
        if (r.kind === 'select') return onSelectRoot(r.rootPath, r.initialPath);
        setDrives(drives);
        setRes(r);
      },
      (e) => {
        if (!live) return;
        setUntrusted(e instanceof CertPinMismatch);
        setError(humanizeError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [host, health, initialPath, onSelectRoot]);
  useEffect(() => load(), [load]);

  if (error) return <Shell host={host} title={t('filesTabTitle')} offline untrusted={untrusted}><ErrorRetry
          message={t('errorLabel', { error })}
          onRetry={() => {
            setError(null);
            setUntrusted(false);
            setRes(null);
            load();
          }}
        /></Shell>;
  if (!res) return <Shell host={host} title={t('filesTabTitle')}><Loading /></Shell>;
  if (res.kind === 'denied') return <Shell host={host} title={t('filesTabTitle')}><Denied /></Shell>;
  const banner = offline ? <OfflineHostBanner host={host} /> : null;
  if (res.kind === 'drives') return <Shell host={host} title={t('drivesTitle')} subtitle={drives ? t('drivesCount', { count: drives.length }) : undefined} offline={offline}>{banner}{drives === null ? <ListingSkeleton /> : drives.length === 0 ? <EmptyState /> : <DrivesList drives={drives} onSelect={(p) => onSelectRoot(p)} />}</Shell>;
  if (res.kind === 'roots') return <Shell host={host} title={t('sharedFoldersTitle')} subtitle={t('foldersCount', { count: res.roots.length })} offline={offline}>{banner}<Roots roots={res.roots} unavailablePath={res.unavailablePath} onSelect={(r) => onSelectRoot(r)} /></Shell>;
  return null;
}

function Shell({ host, title, subtitle, offline, untrusted, children }: { host: Host; title: string; subtitle?: string; offline?: boolean; untrusted?: boolean; children: React.ReactNode }) {
  return (
    <View style={{ flex: 1 }}>
      <TopBar context={t('hostFilesContext', { host: host.label })} sub={t('workspaceLabel')} right={untrusted ? <StatePill label={t('notTrustedBadge')} tone="warn" icon={ShieldX} /> : <ConnectionPill offline={offline} />} />
      <PageHead title={title} subtitle={subtitle} />
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

function Denied() {
  const c = useScheme();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg, gap: Spacing.md }}>
      <ShieldX size={48} color={c.error} />
      <Text style={{ textAlign: 'center' }}>{t('noDriveAccess')}</Text>
    </View>
  );
}


function Roots({ roots, unavailablePath, onSelect }: { roots: string[]; unavailablePath?: string; onSelect: (r: string) => void }) {
  const c = useScheme();
  const sorted = [...roots].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: Spacing.md }}>
      {unavailablePath ? <Text style={[LumenType.meta, { paddingHorizontal: Spacing.md }]} color={c.error}>{t('savedLocationGone')}</Text> : null}
      <Group>
        {sorted.map((r) => (
          <Row key={r} lead={<Emoji name="file_folder" size={32} />} title={folderLabel(r)} subtitle={r} onPress={() => onSelect(r)} />
        ))}
      </Group>
    </ScrollView>
  );
}

function DrivesList({ drives, onSelect }: { drives: Drive[]; onSelect: (p: string) => void }) {
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: Spacing.md }}>
      <Group>
        {drives.map((d) => {
          const cap = d.totalBytes != null && d.freeBytes != null;
          return (
            <Row
              key={d.path}
              lead={<Emoji name="card_file_box" size={32} />}
              title={d.label ? d.label : folderLabel(d.path)}
              subtitle={cap ? `${t('placeDriveFree', { free: formatSize(d.freeBytes), total: formatSize(d.totalBytes) })}  ·  ${d.path}` : d.path}
              onPress={() => onSelect(d.path)}
            />
          );
        })}
      </Group>
    </ScrollView>
  );
}
