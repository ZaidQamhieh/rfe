import { Directory, File, Paths } from 'expo-file-system';

import { hashKey } from '../../core/hash';

/** A tag larger than this is not read for its picture. */
const MAX_TAG_BYTES = 8 * 1024 * 1024;

export type Picture = { mime: string; data: Uint8Array };
type Read = (offset: number, length: number) => Uint8Array;

const be = (b: Uint8Array, at: number, n: number) => b.subarray(at, at + n).reduce((v, x) => v * 256 + x, 0);
const syncsafe = (b: Uint8Array, at: number) => b.subarray(at, at + 4).reduce((v, x) => v * 128 + (x & 0x7f), 0);
const latin1 = (b: Uint8Array) => String.fromCharCode(...b);

/** ID3v2.3 / 2.4 APIC frame. Unsynchronised tags are left alone. */
function fromId3(read: Read, head: Uint8Array): Picture | null {
  const major = head[3];
  if ((major !== 3 && major !== 4) || head[5] & 0x80) return null;
  const tag = read(10, Math.min(syncsafe(head, 6), MAX_TAG_BYTES));
  // An extended header sits before the first frame; 2.3 does not count its own size field.
  let at = head[5] & 0x40 ? (major === 4 ? syncsafe(tag, 0) : be(tag, 0, 4) + 4) : 0;
  while (at + 10 <= tag.length && tag[at] !== 0) {
    const size = major === 4 ? syncsafe(tag, at + 4) : be(tag, at + 4, 4);
    if (size <= 0 || at + 10 + size > tag.length) return null;
    if (latin1(tag.subarray(at, at + 4)) === 'APIC') {
      const frame = tag.subarray(at + 10, at + 10 + size);
      const wide = frame[0] === 1 || frame[0] === 2;
      const mimeEnd = frame.indexOf(0, 1);
      if (mimeEnd < 0) return null;
      // After the mime: picture type, then a terminated description (two zero bytes for UTF-16).
      let p = mimeEnd + 2;
      if (wide) while (p + 1 < frame.length && (frame[p] !== 0 || frame[p + 1] !== 0)) p += 2;
      else while (p < frame.length && frame[p] !== 0) p += 1;
      const data = frame.subarray(p + (wide ? 2 : 1));
      return data.length ? { mime: latin1(frame.subarray(1, mimeEnd)), data } : null;
    }
    at += 10 + size;
  }
  return null;
}

/** FLAC METADATA_BLOCK_PICTURE. */
function fromFlac(read: Read): Picture | null {
  let at = 4;
  for (let i = 0; i < 64; i += 1) {
    const h = read(at, 4);
    if (h.length < 4) return null;
    const size = be(h, 1, 3);
    if ((h[0] & 0x7f) === 6 && size <= MAX_TAG_BYTES) {
      const b = read(at + 4, size);
      const mimeLen = be(b, 4, 4);
      const descLen = be(b, 8 + mimeLen, 4);
      const lenAt = 12 + mimeLen + descLen + 16;
      const data = b.subarray(lenAt + 4, lenAt + 4 + be(b, lenAt, 4));
      return data.length ? { mime: latin1(b.subarray(8, 8 + mimeLen)), data } : null;
    }
    if (h[0] & 0x80) return null;
    at += 4 + size;
  }
  return null;
}

/** The picture embedded in an MP3 (ID3) or FLAC file, or null. */
export function embeddedPicture(read: Read): Picture | null {
  const head = read(0, 10);
  if (latin1(head.subarray(0, 3)) === 'ID3') return fromId3(read, head);
  if (latin1(head.subarray(0, 4)) === 'fLaC') return fromFlac(read);
  return null;
}

/** Writes the file's embedded picture into the preview cache (cleared with it) and returns its URI. */
export function coverUri(audioUri: string): string | null {
  try {
    const dir = new Directory(Paths.cache, 'preview');
    const handle = new File(audioUri).open();
    try {
      const picture = embeddedPicture((offset, length) => {
        handle.offset = offset;
        return handle.readBytes(length);
      });
      if (!picture) return null;
      const out = new File(dir, `${hashKey(audioUri)}.cover.${picture.mime.includes('png') ? 'png' : 'jpg'}`);
      out.create({ overwrite: true });
      out.write(picture.data);
      return out.uri;
    } finally {
      handle.close();
    }
  } catch {
    // A damaged tag only means the default picture.
    return null;
  }
}
