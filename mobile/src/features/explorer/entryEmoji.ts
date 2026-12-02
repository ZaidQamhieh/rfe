import type { Entry } from '../../core/api/models';
import { noteExtensions, resolveCategory, type EntryCategory } from '../../core/entryCategory';
import { extensionOf } from '../../core/visibility';
import type { EmojiName } from '../../design/components';

/** The emoji for each non-folder category: pictures a framed picture, video film frames, audio musical notes, archives a package, everything else a printed page. */
const EMOJI_BY_CATEGORY: Record<Exclude<EntryCategory, 'folder'>, EmojiName> = {
  image: 'framed_picture',
  video: 'film_frames',
  audio: 'musical_notes',
  archive: 'package',
  document: 'page_facing_up',
  other: 'page_facing_up',
};

/** The emoji for a row in a listing: a folder shows open while it is selected. */
export function rowEmojiName(e: Pick<Entry, 'isDir' | 'mimeType' | 'name'>, selected: boolean): EmojiName {
  return emojiNameFor(e, { open: e.isDir && selected });
}

/**
 * The Fluent emoji that stands for an entry in a listing: folders are file folders (open while selected), text notes a
 * memo, and every other entry the emoji of its category. The MIME type decides first; the extension decides when the type is generic.
 */
export function emojiNameFor(e: Pick<Entry, 'isDir' | 'mimeType' | 'name'>, opts: { open?: boolean } = {}): EmojiName {
  const category = resolveCategory(e);
  if (category === 'folder') return opts.open ? 'open_file_folder' : 'file_folder';
  if ((e.mimeType ?? '').startsWith('text/') || noteExtensions.has(extensionOf(e.name))) return 'memo';
  return EMOJI_BY_CATEGORY[category];
}
