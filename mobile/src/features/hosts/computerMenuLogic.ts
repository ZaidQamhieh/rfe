import type { EmojiName } from '../../design/components';
import { t } from '../../i18n';

export type ComputerActionKey = 'apps' | 'trash' | 'about' | 'settings';

/** One cell of the action row under the computer's name. */
export type ComputerAction = { key: ComputerActionKey; label: string; emoji: EmojiName; disabled?: boolean; reason?: string };

/** A navigation target pushed on top of Home. */
export type ComputerActionTarget = { pathname: string; params?: { id: string } };

/**
 * The action row in order: Apps, Trash, About, Settings. Apps is greyed out while the computer cannot be reached; when
 * [offline] is true it carries the reason (read out by the screen reader).
 */
export function computerActions(appsAvailable: boolean, offline = false): ComputerAction[] {
  return [
    { key: 'apps', label: t('actionApps'), emoji: 'apps', disabled: !appsAvailable, reason: !appsAvailable && offline ? t('offlineReason') : undefined },
    { key: 'trash', label: t('actionTrash'), emoji: 'trash' },
    { key: 'about', label: t('actionAbout'), emoji: 'info' },
    { key: 'settings', label: t('actionSettings'), emoji: 'gear' },
  ];
}

/** The route of each computer screen, as the router names it. */
export const HOST_ROUTES = {
  apps: '/host/[id]/apps',
  about: '/host/[id]/about',
  settings: '/host/[id]/settings',
  connect: '/host/[id]/connect',
  trust: '/host/[id]/trust',
} as const;

/** Where an action goes for the computer with [hostId]. */
export function computerActionTarget(key: ComputerActionKey, hostId: string): ComputerActionTarget {
  return key === 'trash' ? { pathname: '/trash' } : { pathname: HOST_ROUTES[key], params: { id: hostId } };
}
