import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/** SHA-256 hex digest of the UTF-8 key: 64 lowercase hex characters, safe as a file name. */
export function hashKey(key: string): string {
  return bytesToHex(sha256(utf8ToBytes(key)));
}
