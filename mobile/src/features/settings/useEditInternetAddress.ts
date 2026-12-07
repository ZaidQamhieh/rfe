import { humanizeError } from '../../core/humanizeError';
import { isValidInternetAddress, normalizeInternetAddress, type Host } from '../../core/models/host';
import { nativeTransport } from '../../core/native';
import { useDialogs, useToast } from '../../design/components';
import { t } from '../../i18n';
import { hostStore } from '../../services';
import { probeRoute, type ProbeFailure } from '../hosts/diagnostics';

/** The sentence that explains each way a route check can fail. */
const ROUTE_FAILURE_HINT = {
  missingPin: 'probeMissingPinHint',
  pinMismatch: 'probePinMismatchHint',
  dns: 'probeDnsHint',
  unreachable: 'probeReachabilityHint',
  other: 'probeGenericHint',
} as const satisfies Record<Exclude<ProbeFailure, 'none'>, string>;

/** Asks for a computer's Direct HTTPS address, saves it, and says whether it answered. */
export function useEditInternetAddress(host: Host, onSaved: (host: Host) => void) {
  const dialogs = useDialogs();
  const toast = useToast();

  async function editInternetAddress() {
    const typed = await dialogs.prompt({
      title: t('internetRouteDialogTitle'),
      description: t('internetRouteOwnerSetupNote'),
      placeholder: t('internetRouteAddressHint'),
      helper: t('internetRouteAddressHelper'),
      initialValue: host.internetAddress ?? '',
      allowEmpty: true,
      mono: true,
      keyboardType: 'url',
      validate: (v) => (isValidInternetAddress(normalizeInternetAddress(v)) ? null : t('internetRouteAddressInvalid')),
      confirmLabel: t('saveButton'),
    });
    if (typed === null) return;
    const value = normalizeInternetAddress(typed);
    const { internetAddress: _drop, ...rest } = host;
    const updated: Host = value === '' ? rest : { ...rest, internetAddress: value };
    // Patch only this field: a background learn (address, MAC) that landed meanwhile must not be reverted.
    await hostStore.patchHost(host.id, { internetAddress: value === '' ? undefined : value });
    onSaved(updated);
    if (value === '') {
      toast.success(t('internetRouteRemoved'));
      return;
    }
    toast.info(t('internetRouteSaved'));
    await checkInternetRoute(updated, value);
  }

  /** Tries a just-saved Direct HTTPS address once, with this phone's pin and token, and says whether it answered or why not. */
  async function checkInternetRoute(target: Host, address: string) {
    const unreachable = (reason: string) => toast.error(t('internetRouteUnreachable', { address, reason }));
    try {
      const [deviceToken, fingerprint] = await Promise.all([hostStore.getToken(target.id), hostStore.getPin(target.id)]);
      const { failure } = await probeRoute({ transport: nativeTransport, deviceToken, fingerprint }, target, 'directHttps', address);
      if (failure === 'none') toast.success(t('internetRouteReachable', { address }));
      else unreachable(t(ROUTE_FAILURE_HINT[failure]));
    } catch (e) {
      unreachable(humanizeError(e));
    }
  }

  return editInternetAddress;
}
