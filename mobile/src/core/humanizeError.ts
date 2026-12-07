import { AgentApiError, errCode, HTTP_UNAUTHORIZED, isBareHttpStatusMessage } from "./api/agentClient";
import { t } from "../i18n";
import { CertPinMismatch, MissingCertPin } from "./api/pin";
import { offlineLine, snapshotOf } from "./reachability";

/** Agent error code: the phone's saved key no longer matches the computer's record. */
const DEVICE_KEY_MISMATCH = 'DEVICE_KEY_MISMATCH';

/** Agent error code: a pairing would replace the key of a phone already known. */
const PAIR_REPLACES = 'PAIR_REPLACES';

/** Agent error code: the token is missing, revoked or unknown. */
const UNAUTHORIZED = 'UNAUTHORIZED';

/** The agent's text for a pairing source locked after wrong codes; any other rate limit keeps its own wording. */
const PAIR_LOCKED_MESSAGE = 'the user is still locked';

/** Returns the message for a phone its computer no longer accepts. */
export function phoneRemovedMessage(): string {
  return t('phoneRemovedMessage');
}

/** Returns a user-facing message for an error. */
export function humanizeError(e: unknown): string {
  if (e instanceof CertPinMismatch) return t('certPinMismatchMessage');
  if (e instanceof MissingCertPin) return e.message;
  if (e instanceof AgentApiError) {
    // The agent denied this action.
    if (e.code === 'CAPABILITY_DENIED' || (e.statusCode === 403 && isBareHttpStatusMessage(e.message))) {
      return t('capabilityDeniedMessage');
    }
    // Unauthorized: the phone was removed from the computer.
    if (e.statusCode === HTTP_UNAUTHORIZED && (e.code === UNAUTHORIZED || isBareHttpStatusMessage(e.message))) {
      return phoneRemovedMessage();
    }
    // Replaces the key-mismatch error with plain wording.
    if (e.code === DEVICE_KEY_MISMATCH) return t('deviceKeyMismatch');
    // Accounts are disabled on the computer.
    if (e.code === 'ACCOUNTS_DISABLED') return t('accountsOffNotice');
    // A pairing that would replace an existing phone's key.
    if (e.code === PAIR_REPLACES) return t('pairReplaces');
    // Pairing is locked after too many wrong codes; the owner can clear it on the computer.
    // A paired host's rate limit (share, Wake-on-LAN, ...) keeps the agent's own message.
    if (e.code === 'RATE_LIMITED' && !e.pairedHostId && e.message === PAIR_LOCKED_MESSAGE) return t('pairLocked');
    // The connection failed. A paired computer is just offline; the address advice is for adding one.
    if (e.code === 'CONNECTION') return e.pairedHostId ? offlineLine(snapshotOf(e.pairedHostId).lastSeen) : t('connectionFailedMessage');
    if (e.code === 'CONFLICT' && /already exists/.test(e.message)) return t('pcNameExists');
    // The agent prefixes its detail with the HTTP wording.
    return e.message.replace(/^bad request: (.)/, (_, first: string) => first.toUpperCase());
  }
  // Maps raw native connection and TLS errors to plain messages.
  const code = errCode(e);
  if (code === 'ERR_CONNECTION') return t('connectionFailedMessage');
  if (code === 'ERR_TLS') return t('tlsFailedMessage');
  const message = e instanceof Error ? e.message : String(e);
  // Strips the native rejection wrapper from the message.
  return message.replace(/^Call to function '[^']*' has been rejected\.\s*→ Caused by:\s*/, '');
}
