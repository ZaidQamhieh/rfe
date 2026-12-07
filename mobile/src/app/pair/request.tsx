import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';

import { humanizeError } from '../../core/humanizeError';
import { showAdded } from '../../features/pairing/added';
import { ContactingView, ProblemView, WaitingView } from '../../features/pairing/GettingInViews';
import { pairProblem, waitMinutes, type PairProblem } from '../../features/pairing/gettingInLogic';
import { awaitPairing, requestPairing, type PairRequestHandle } from '../../features/pairing/pairingService';
import { t, type StringKey } from '../../i18n';
import { pairingDeps } from '../../services';

type Phase = { kind: 'connecting' } | { kind: 'waiting'; handle: PairRequestHandle } | { kind: 'failed'; problem: PairProblem; detail: string };

const PROBLEM_COPY: Record<PairProblem, { title: StringKey; body: StringKey }> = {
  declined: { title: 'giDeclinedTitle', body: 'giDeclinedBody' },
  expired: { title: 'giExpiredTitle', body: 'giExpiredBody' },
  closed: { title: 'giClosedTitle', body: 'giClosedBody' },
  tooOld: { title: 'giTooOldTitle', body: 'giTooOldBody' },
  identity: { title: 'giIdentityChangedTitle', body: 'giIdentityChangedBody' },
  busy: { title: 'giBusyTitle', body: 'giBusyBody' },
  limited: { title: 'giBusyTitle', body: 'giLimitedBody' },
  failed: { title: 'giFailedTitle', body: 'giFailedBody' },
};

/**
 * Asks the computer to allow this phone and waits for the answer. The screen shows the match number to compare and
 * nothing technical; the address and any error text are under a closed "Technical details" row. The request itself
 * (pin on first contact, polling, the match code) is unchanged.
 */
export default function PairRequest() {
  const router = useRouter();
  const { address } = useLocalSearchParams<{ address: string }>();
  const [phase, setPhase] = useState<Phase>({ kind: 'connecting' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    void (async () => {
      try {
        const handle = await requestPairing(pairingDeps, address);
        if (ctl.signal.aborted) return;
        setPhase({ kind: 'waiting', handle });
        const host = await awaitPairing(pairingDeps, handle, { signal: ctl.signal });
        showAdded(router, host.label, true);
      } catch (e) {
        if (ctl.signal.aborted) return;
        setPhase({ kind: 'failed', problem: pairProblem(e), detail: humanizeError(e) });
      }
    })();
    return () => ctl.abort();
  }, [address, attempt, router]);

  const retry = () => {
    setPhase({ kind: 'connecting' });
    setAttempt((a) => a + 1);
  };
  const cancel = () => router.back();

  let body;
  if (phase.kind === 'waiting') {
    body = (
      <WaitingView
        matchCode={phase.handle.matchCode}
        minutes={waitMinutes(phase.handle.expiresInSeconds)}
        details={[address ?? '']}
        onSignIn={() => router.replace({ pathname: '/pair/login', params: { address } })}
        onCancel={cancel}
      />
    );
  } else if (phase.kind === 'failed') {
    const copy = PROBLEM_COPY[phase.problem];
    body = (
      <ProblemView
        problem={phase.problem}
        title={t(copy.title)}
        body={t(copy.body)}
        primary={phase.problem === 'tooOld' ? { label: t('giScanCode'), onPress: () => router.replace('/pair/scan') } : { label: t('giTryAgain'), onPress: retry }}
        onCancel={cancel}
        details={[address ?? '', phase.detail]}
      />
    );
  } else {
    body = <ContactingView onCancel={cancel} />;
  }
  return (
    <>
      <Stack.Screen options={{ headerShown: false, title: t('pairRequestTitle') }} />
      {body}
    </>
  );
}
