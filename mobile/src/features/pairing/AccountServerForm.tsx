import { Check } from 'lucide-react-native';
import { Fragment, useState } from 'react';
import { View } from 'react-native';

import { humanizeError } from '../../core/humanizeError';
import type { Host } from '../../core/models/host';
import { Button, Emoji, GroupedCard, InlineError, Row, Text, useDialogs } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost, pairingDeps } from '../../services';
import { useHosts } from '../hosts/useHosts';
import { AddressField } from './fields';
import { syncFederatedRenewals } from './federatedRenewal';
import { checkKnownPin, loginWithAccountServer, probeTarget, type PairingTarget } from './pairingService';

/** Signs this phone in to the computer at the typed address through a chosen saved account server. */
export function AccountServerForm({ prefillAddress, onPaired }: { prefillAddress?: string; onPaired: (label: string) => void }) {
  const c = useScheme();
  const dialogs = useDialogs();
  const hosts = useHosts();
  const [address, setAddress] = useState(prefillAddress ?? '');
  const [serverId, setServerId] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirmTrust = (target: PairingTarget) =>
    dialogs.confirm({
      title: t('confirmFingerprintTitle'),
      description: t('confirmTrustAccountBody'),
      details: t('confirmTrustDetails', { address: target.address }),
      detailsLabel: t('metaTechnicalDetails'),
      confirmLabel: t('confirmTrustButton'),
      cancelLabel: t('cancelButton'),
    });

  async function submit() {
    setTouched(true);
    const server = (hosts ?? []).find((h: Host) => h.id === serverId);
    if (!address.trim() || !server) return;
    setBusy(true);
    setError(null);
    try {
      const target = await probeTarget(pairingDeps, address);
      // Asks the user to confirm an unknown computer's certificate before signing in.
      if ((await checkKnownPin(pairingDeps, target)) === 'new' && !(await confirmTrust(target))) return;
      const host = await loginWithAccountServer(pairingDeps, target, await clientForHost(server), server.id);
      void syncFederatedRenewals({ pairing: pairingDeps, clientFor: clientForHost });
      onPaired(host.label);
    } catch (e) {
      setError(t('loginFailed', { error: humanizeError(e) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: Spacing.lg }}>
      <AddressField value={address} onChange={setAddress} error={touched && !address.trim() ? t('requiredLabel') : null} />
      <View style={{ gap: Spacing.sm }}>
        <Text style={LumenType.meta} color={c.onSurfaceVariant}>{t('accountServerPick')}</Text>
        {hosts?.length ? (
          <GroupedCard padded={false}>
            {hosts.map((h, i) => (
              <Fragment key={h.id}>
                {i > 0 ? <View style={{ height: 1, backgroundColor: c.rule }} /> : null}
                <Row
                  title={h.label}
                  // Two computers with one name are told apart by address.
                  subtitle={hosts.some((o) => o.id !== h.id && o.label === h.label) ? h.address : undefined}
                  selected={serverId === h.id}
                  lead={<Emoji name="monitor" size={28} />}
                  trailing={serverId === h.id ? <Check size={20} color={c.primary} /> : undefined}
                  onPress={() => setServerId(h.id)}
                />
              </Fragment>
            ))}
          </GroupedCard>
        ) : null}
        {touched && !serverId ? <Text style={LumenType.meta} color={c.error}>{t('requiredLabel')}</Text> : null}
      </View>
      <Text style={LumenType.meta} color={c.onSurfaceVariant}>{t('accountServerHint')}</Text>
      {error && <InlineError message={error} />}
      <Button size="lg" label={t('accountServerButton')} busy={busy} onPress={submit} />
    </View>
  );
}
