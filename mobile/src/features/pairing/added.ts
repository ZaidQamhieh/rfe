import type { useRouter } from 'expo-router';

/** Leaves the pairing screens for Home and shows the Added page over it, so Back goes Home and never into pairing again. */
export function showAdded(router: ReturnType<typeof useRouter>, name: string, limited = false): void {
  router.dismissTo('/');
  router.push({ pathname: '/pair/added', params: { name, limited: limited ? '1' : '0' } });
}
