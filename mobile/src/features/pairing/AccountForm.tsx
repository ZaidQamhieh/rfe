import { Eye, EyeOff, Lock, LogIn, UserPlus, UserRound } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';

import { Button, InlineError, Pressable, Text, useDialogs } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { pairingDeps } from '../../services';
import { AddressField, CodeBoxRow, LumenField } from './fields';
import { humanizeError } from '../../core/humanizeError';
import { AccountsOffError, checkKnownPin, loginWithAccount, probeTarget, registerAccount, type PairingTarget } from './pairingService';
import { groupFingerprint } from './identity';

const PASSWORD_MIN_LENGTH = 8;

/** Form for logging in to an account or registering a new one on a computer. */
export function AccountForm({ mode, prefillAddress, prefillCode, onPaired, onAccountsOff }: { mode: 'login' | 'register'; prefillAddress?: string; prefillCode?: string; onPaired: (label: string) => void; onAccountsOff: (address: string) => void }) {
  const c = useScheme();
  const dialogs = useDialogs();

  /** Asks the user to trust the computer; resolves true only on Trust. */
  const confirmTrust = (target: PairingTarget) =>
    dialogs.confirm({
      title: t('confirmFingerprintTitle'),
      description: t('confirmTrustBody'),
      details: t('confirmTrustDetails', { address: target.address, fingerprint: groupFingerprint(target.fingerprint) }),
      detailsLabel: t('metaTechnicalDetails'),
      confirmLabel: t('confirmTrustButton'),
      cancelLabel: t('cancelButton'),
    });
  const [address, setAddress] = useState(prefillAddress ?? '');
  const [code, setCode] = useState(prefillCode ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [obscure, setObscure] = useState(true);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reg = mode === 'register';

  /** Field error messages for the current inputs; null for a valid field. */
  const validate = () => ({
    address: !address.trim() ? t('requiredLabel') : null,
    code: reg && !code.trim() ? t('requiredLabel') : null,
    username: !username.trim() ? t('requiredLabel') : null,
    password: !password ? t('requiredLabel') : reg && password.length < PASSWORD_MIN_LENGTH ? t('passwordTooShort') : null,
    confirm: reg && confirm !== password ? t('passwordMismatch') : null,
  });
  const errors = validate();
  /** A field's error once the user has tried to submit, otherwise null. */
  const shown = (field: keyof typeof errors) => (touched ? errors[field] : null);

  async function submit() {
    setTouched(true);
    if (Object.values(errors).some((message) => message !== null)) return;
    setBusy(true);
    setError(null);
    try {
      const target = await probeTarget(pairingDeps, address);
      // Asks for trust before the password is sent to a new computer.
      if ((await checkKnownPin(pairingDeps, target)) === 'new' && !(await confirmTrust(target))) return;
      const host = reg
        ? await registerAccount(pairingDeps, target, { pairingCode: code, username, password })
        : await loginWithAccount(pairingDeps, target, { username, password });
      onPaired(host.label);
    } catch (e) {
      if (e instanceof AccountsOffError) {
        onAccountsOff(address.trim());
        return;
      }
      const msg = humanizeError(e);
      setError(reg ? t('registerFailed', { error: msg }) : t('loginFailed', { error: msg }));
    } finally {
      setBusy(false);
    }
  }

  const eye = (
    <Pressable onPress={() => setObscure((o) => !o)} accessibilityLabel={obscure ? t('showPasswordLabel') : t('hidePasswordLabel')} style={{ width: 48, height: 48, marginRight: -12, alignItems: 'center', justifyContent: 'center' }}>
      {obscure ? <Eye size={22} color={c.onSurfaceVariant} /> : <EyeOff size={22} color={c.onSurfaceVariant} />}
    </Pressable>
  );
  return (
    <View style={{ gap: Spacing.lg }}>
      <AddressField value={address} onChange={setAddress} error={shown('address')} />
      {reg && (
        <View style={{ gap: Spacing.sm }}>
          <Text style={LumenType.meta} color={c.onSurfaceVariant}>{t('pairingCodeLabel')}</Text>
          <CodeBoxRow value={code} onChange={setCode} />
          {shown('code') ? <Text style={LumenType.meta} color={c.error}>{t('requiredLabel')}</Text> : null}
        </View>
      )}
      <LumenField label={t('usernameLabel')} value={username} onChangeText={setUsername} autoCapitalize="none" autoCorrect={false} error={shown('username')} leading={<UserRound size={22} color={c.onSurfaceVariant} />} />
      <LumenField label={t('passwordLabel')} value={password} onChangeText={setPassword} secureTextEntry={obscure} autoCapitalize="none" autoCorrect={false} error={shown('password')} leading={<Lock size={22} color={c.onSurfaceVariant} />} trailing={eye} />
      {reg && <LumenField label={t('confirmPasswordLabel')} value={confirm} onChangeText={setConfirm} secureTextEntry={obscure} autoCapitalize="none" autoCorrect={false} error={shown('confirm')} leading={<Lock size={22} color={c.onSurfaceVariant} />} />}
      <Text style={LumenType.meta} color={c.onSurfaceVariant}>{reg ? t('registerHint') : t('loginHint')}</Text>
      {error && <InlineError message={error} />}
      <Button size="lg" label={reg ? t('registerButton') : t('loginButton')} busy={busy} onPress={submit} renderIcon={(k) => (reg ? <UserPlus size={22} color={k} /> : <LogIn size={22} color={k} />)} />
    </View>
  );
}
