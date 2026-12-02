import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';

import type { BatchResult, Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { useDialogs, useToast } from '../../design/components';
import { t } from '../../i18n';
import { humanizeError } from '../../core/humanizeError';
import { enqueueUploads, PartialUploadError } from '../transfers/enqueueUploads';
import { isConnectionFailure, queueWhenOffline, seenOf, type ChangeSpec } from '../transfers/pendingChanges';
import { pendingChanges } from '../transfers/pendingStore';
import { isOffline, offlineGate } from '../../core/reachability';
import { cleanUploadName, planUploads, type Resolution, type UploadItem } from '../transfers/uploadPlan';
import { formatSize } from '../../core/format';
import { clientForHost } from '../../services';
import { useFileClipboard } from './clipboard';
import { compressDefaultStem, freeZipName, zipFileName } from './compressName';
import { extractToFreshFolder } from './extractToFolder';
import { uploadSpaceShortfall } from './freeSpace';
import { useConflictPrompt } from './useConflictPrompt';
import { currentPath, type Explorer, type ExplorerState } from './explorerStore';
import { chooseDeleteMode } from './deleteChoice';
import { basenameOf, folderLabel, isFsRoot, isSameName, joinRemotePath, renameDestination } from './paths';
import { InFlightGate } from './inFlight';
import { independentRenames } from './independentRenames';
import { invalidNameReason } from './nameValidation';
import { deleteManySubtitle, deleteOneSubtitle } from './selectionLogic';
import { compareVerdict, sizeVerdict, type Verdict } from './compareFiles';
import { moveUndo, renameUndo, type UndoOp } from './undoPlan';
import { destinationProblem, pasteSources, transferFullySucceeded } from './pasteLogic';

/** Ports the explorer screen's copy/cut/paste/delete/compress flows, keeping their dialogs, messages and precedence rules. */
export function useFileActions(host: Host, ex: Explorer & { getState(): ExplorerState }) {
  const dialogs = useDialogs();
  const toast = useToast();
  const askConflict = useConflictPrompt();
  const clip = useFileClipboard();
  const [extractGate] = useState(() => new InFlightGate());
  const [compressGate] = useState(() => new InFlightGate());

  /** When a change failed because the computer cannot be reached, queues it and says so; resolves true then. */
  async function queuedOffline(error: unknown, specs: ChangeSpec[]): Promise<boolean> {
    if (!(await queueWhenOffline(pendingChanges, host.id, error, specs))) return false;
    toast.info(t('pcQueued'));
    return true;
  }

  /** Runs an undo from the toast and says how it went. */
  async function undo(op: UndoOp) {
    try {
      await ex.undo(op);
      toast.success(t('undoDone'));
    } catch (e) {
      toast.error(t('undoFailed', { error: humanizeError(e) }));
    }
  }

  async function reportBatch(res: BatchResult, verb: string, undoOp?: UndoOp | null) {
    if (res.failed.length === 0) {
      toast.success(t('batchSuccessNItems', { verb, count: res.results.length }), undoOp ? () => void undo(undoOp) : undefined, offlineGate(host.id));
      return;
    }
    await dialogs.report({
      title: t('batchResultWithErrors', { verb, errorCount: res.failed.length }),
      items: res.failed.map((f) => ({ primary: f.path, secondary: f.errorMessage ?? f.errorCode ?? t('batchItemFailed') })),
    });
  }

  const copySelection = () => {
    const paths = [...ex.getState().selected];
    if (paths.length === 0) return;
    clip.copy(paths, host.id);
    ex.clearSelection();
    toast.success(t('clipboardCopiedHint', { count: paths.length }));
  };

  const cutSelection = () => {
    const paths = [...ex.getState().selected];
    if (paths.length === 0) return;
    clip.cut(paths, host.id);
    ex.clearSelection();
    toast.success(t('clipboardCutHint', { count: paths.length }));
  };

  /**
   * Moves or copies [paths] into [dest] with a pre-flight collision check. Resolves true once the host was asked,
   * false when the user cancelled, nothing was left to do or a step failed.
   */
  async function transferInto(dest: string, paths: readonly string[], isCut: boolean, retry: () => void): Promise<boolean> {
    const operationLabel = isCut ? t('moveLabel') : t('copyLabel');
    if (destinationProblem(paths, dest) === 'inside-itself') {
      toast.error(t('cannotPasteIntoItself'));
      return false;
    }
    let sources = pasteSources(paths, dest, isCut);
    if (sources.length === 0) {
      toast.info(t('alreadyInThisFolder'));
      return false;
    }
    let duplicate = false;
    let overwrite = false;
    try {
      const colliding = await ex.collidingBasenames(dest, sources);
      if (colliding.size > 0) {
        const res = await askConflict(colliding.size, sources.length, dest);
        if (res === 'cancel') return false;
        if (res === 'keepBoth') duplicate = true;
        if (res === 'overwrite') overwrite = true;
        if (res === 'skip') {
          sources = sources.filter((p) => !colliding.has(basenameOf(p)));
          if (sources.length === 0) {
            toast.info(t('clipboardAllExistNothing', { folder: folderLabel(dest), operation: operationLabel }));
            return false;
          }
        }
      }
    } catch (e) {
      toast.error(t('couldNotCheckFolder', { folder: folderLabel(dest), error: humanizeError(e) }), retry);
      return false;
    }
    try {
      const res = isCut ? await ex.moveSelected(dest, { sources, duplicate, overwrite }) : await ex.copySelected(dest, { sources, duplicate, overwrite });
      // A plain move can be put back; keep-both and overwrite changed names or removed files, so they cannot.
      await reportBatch(res, isCut ? t('movedLabel') : t('copiedLabel'), moveUndo(sources, dest, res.results, { copy: !isCut, duplicate, overwrite }));
      // A partial failure keeps the clipboard (and selection) so the failed items can be pasted again.
      return transferFullySucceeded(res);
    } catch (e) {
      toast.error(t('operationFailed', { operation: operationLabel, error: humanizeError(e) }), retry);
      return false;
    }
  }

  /** Pastes the in-app clipboard into the current folder. */
  async function paste() {
    const clipboard = useFileClipboard.getState().clip;
    if (!clipboard) return;
    const isCut = clipboard.mode === 'cut';
    const done = await transferInto(currentPath(ex.getState()), clipboard.paths, isCut, () => void paste());
    if (done && isCut) clip.clear();
  }

  /** "Move to…" / "Copy to…": the selection goes to a folder picked in the destination sheet. */
  async function transferSelectionTo(dest: string, isCut: boolean) {
    const paths = [...ex.getState().selected];
    if (paths.length === 0) return;
    const done = await transferInto(dest, paths, isCut, () => void transferSelectionTo(dest, isCut));
    if (done) ex.clearSelection();
  }

  /** Copies the selection next to the originals, each under a free name. */
  async function duplicateSelection() {
    if (ex.getState().selected.size === 0) return;
    try {
      const res = await ex.duplicateSelected();
      ex.clearSelection();
      await reportBatch(res, t('duplicatedLabel'));
    } catch (e) {
      toast.error(t('duplicateFailed', { error: humanizeError(e) }));
    }
  }

  /** With two files selected, says whether their contents are identical (sizes first, then SHA-256 from the host). */
  async function compareSelection() {
    const picked = new Set(ex.getState().selected);
    const files = ex.getState().entries.filter((e) => picked.has(e.path));
    if (files.length !== 2 || files.some((e) => e.isDir)) return;
    const [a, b] = files;
    let verdict: Verdict = sizeVerdict(a, b) ?? 'unknown';
    if (verdict === 'unknown') {
      toast.info(t('comparing'));
      try {
        verdict = compareVerdict(await (await clientForHost(host)).batchChecksums([a.path, b.path]), a.path, b.path);
      } catch (e) {
        toast.error(t('compareFailed', { error: humanizeError(e) }));
        return;
      }
    }
    await dialogs.report({
      title: verdict === 'same' ? t('compareSame') : verdict === 'different' ? t('compareDifferent') : t('compareUnknown'),
      items: [a, b].map((e) => ({ primary: e.name, secondary: e.size != null ? formatSize(e.size) : undefined })),
    });
  }

  /** Warns when the picked files will not fit on the host's drive; the user can still go ahead. A failed lookup never blocks. */
  async function roomForUpload(dest: string, bytes: number): Promise<boolean> {
    let short: { needed: number; free: number } | null = null;
    try {
      short = uploadSpaceShortfall(await (await clientForHost(host)).drives(), dest, bytes);
    } catch {
      return true;
    }
    if (!short) return true;
    return dialogs.confirm({ title: t('notEnoughSpaceTitle'), description: t('notEnoughSpaceBody', { needed: formatSize(short.needed), free: formatSize(short.free) }), confirmLabel: t('uploadAnywayButton'), cancelLabel: t('cancelButton') });
  }

  /**
   * Queues [items] for upload into [dest] and reports the result. When one fails after others were queued, the retry
   * button queues only the files still to do, so the ones already on their way are not queued twice.
   */
  async function queueUploads(dest: string, items: UploadItem[], offline: boolean): Promise<void> {
    try {
      const queued = await enqueueUploads(host, dest, items, { offline });
      if (offline) toast.info(t('uploadQueuedOffline'));
      else toast.success(items.length === 1 ? t('uploadingFile', { name: items[0].targetName }) : t('uploadingNFiles', { count: queued }));
    } catch (e) {
      const partial = e instanceof PartialUploadError ? e : null;
      const retry = partial ? (partial.remaining.length > 0 ? () => void queueUploads(dest, partial.remaining, offline) : undefined) : () => void upload();
      toast.error(t('operationFailed', { operation: t('uploadFileTooltip'), error: humanizeError(partial ? partial.failure : e) }), retry);
    }
  }

  /** Picks files on the phone and queues them for upload into the current folder, asking first about name clashes. */
  async function upload() {
    const dest = currentPath(ex.getState());
    let picked: DocumentPicker.DocumentPickerResult;
    try {
      picked = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    } catch (e) {
      toast.error(t('operationFailed', { operation: t('uploadFileTooltip'), error: humanizeError(e) }));
      return;
    }
    if (picked.canceled || picked.assets.length === 0) return;
    const files = picked.assets.map((a) => ({ name: a.name, uri: a.uri, size: a.size }));
    let resolution: Resolution = 'skip';
    try {
      let colliding = new Set<string>();
      let offline = false;
      try {
        colliding = await ex.collidingBasenames(dest, files.map((f) => cleanUploadName(f.name)));
      } catch (e) {
        // Offline the folder cannot be read. Nothing is queued to overwrite, so a taken name waits for the owner later.
        if (!isConnectionFailure(e)) throw e;
        offline = true;
      }
      if (colliding.size > 0) {
        const res = await askConflict(colliding.size, files.length, dest);
        if (res === 'cancel') return;
        resolution = res;
      }
      const items = planUploads(files, colliding, resolution);
      if (items.length === 0) {
        toast.info(t('uploadAllExist', { folder: folderLabel(dest) }));
        return;
      }
      if (!offline && !(await roomForUpload(dest, items.reduce((n, i) => n + (i.source.size ?? 0), 0)))) return;
      await queueUploads(dest, items, offline || isOffline(host.id));
    } catch (e) {
      toast.error(t('operationFailed', { operation: t('uploadFileTooltip'), error: humanizeError(e) }), () => void upload());
    }
  }

  /** Delete: three-way dialog (cancel / delete forever / move to trash). */
  async function confirmDelete() {
    const picked = [...ex.getState().selected];
    const count = picked.length;
    if (count === 0) return;
    // What was chosen, as listed now: a queued delete must not hit anything else.
    const chosen = ex.getState().entries.filter((e) => picked.includes(e.path));
    const subtitle = count === 1 ? deleteOneSubtitle({ name: basenameOf(picked[0]), hostLabel: host.label }) : deleteManySubtitle({ count, hostLabel: host.label });
    const choice = await chooseDeleteMode(dialogs, { subtitle });
    if (choice === null) return;
    const permanent = choice === 'forever';
    try {
      const res = await ex.deleteSelected({ permanent });
      await reportBatch(res, permanent ? t('deletedLabel') : t('movedToTrashLabel'));
    } catch (e) {
      if (chosen.length === count && (await queuedOffline(e, chosen.map((c) => ({ kind: 'delete', path: c.path, permanent, seen: seenOf(c) }))))) return ex.clearSelection();
      toast.error(t('deleteFailed', { error: humanizeError(e) }));
    }
  }

  /** Asks for the archive's name (never replacing an existing item), then compresses the selection with a progress toast. A second tap while the prompt or the job runs is ignored. */
  async function compressSelected() {
    await compressGate.run(async () => {
      const state = ex.getState();
      const paths = [...state.selected];
      if (paths.length === 0) return;
      const dir = currentPath(state);
      const single = paths.length === 1 ? { name: basenameOf(paths[0]), isDir: state.entries.find((e) => e.path === paths[0])?.isDir ?? false } : null;
      const stem = compressDefaultStem(single, isFsRoot(dir) ? null : folderLabel(dir));
      const typed = await dialogs.prompt({ title: t('zipNameTitle'), placeholder: t('newNameLabel'), initialValue: stem, confirmLabel: t('compressButton'), validate: invalidNameReason });
      if (!typed) return;
      // Checked against the listing as it is now, so a name made while the prompt was open is not reused.
      const zipName = freeZipName(zipFileName(typed), ex.getState().entries.map((e) => e.name));
      const dest = joinRemotePath(dir, zipName);
      await compressInto(dest, zipName, paths);
    });
  }

  /** Runs the compress; a failure offers a retry with the same name, so what was typed is not lost. */
  async function compressInto(dest: string, zipName: string, paths: string[]): Promise<void> {
    toast.info(t('compressingTo', { name: zipName }));
    try {
      const entry = await ex.compressSelected(dest, paths);
      ex.clearSelection();
      toast.success(t('compressedTo', { name: entry.name }));
    } catch (e) {
      toast.error(t('compressFailed', { error: humanizeError(e) }), () => void compressGate.run(() => compressInto(dest, zipName, paths)));
    }
  }

  /** Extracts one selected archive into a new folder beside it, then refreshes the listing and says where it went. A second call while one runs is ignored. */
  async function extractArchive(archive: Entry) {
    await extractGate.run(async () => {
      try {
        const folder = await extractToFreshFolder(await clientForHost(host), archive);
        ex.clearSelection();
        await ex.refresh();
        toast.success(t('extractedToFolder', { folder }));
      } catch (e) {
        toast.error(t('extractFailed', { error: humanizeError(e) }));
      }
    });
  }

  async function createNamed(isFolder: boolean) {
    const title = isFolder ? t('newFolderButton') : t('newFileButton');
    const name = await dialogs.prompt({ title, placeholder: t('nameHint'), confirmLabel: t('createButton') });
    if (!name) return;
    const path = joinRemotePath(currentPath(ex.getState()), name);
    try {
      if (isFolder) await ex.createFolder(name);
      else await ex.createFile(name);
      toast.success(t('createdName', { name }));
    } catch (e) {
      if (await queuedOffline(e, [{ kind: isFolder ? 'newFolder' : 'newFile', path }])) return;
      toast.error(t('createFailed', { name, error: humanizeError(e) }));
    }
  }

  /** Renames one item: a prompt prefilled with its current name, checked as the Details sheet checks it, then Undo on the toast. */
  async function renameOne(path: string) {
    const current = basenameOf(path);
    const chosen = ex.getState().entries.find((e) => e.path === path);
    const name = await dialogs.prompt({ title: t('renameButton'), placeholder: t('newNameLabel'), initialValue: current, confirmLabel: t('renameButton') });
    if (!name || isSameName(current, name)) return;
    const bad = invalidNameReason(name);
    if (bad) return void toast.error(bad);
    try {
      await ex.rename(path, name);
    } catch (e) {
      if (chosen && (await queuedOffline(e, [{ kind: 'rename', path, to: renameDestination(path, name), seen: seenOf(chosen) }]))) return ex.clearSelection();
      toast.error(t('renameFailed', { error: humanizeError(e) }));
      return;
    }
    ex.clearSelection();
    // The host refuses to replace anything, so undoing into a name that was taken meanwhile fails instead of overwriting.
    const back = renameUndo(path, renameDestination(path, name));
    toast.success(t('renamedTo', { newName: name }), back ? () => void undo(back) : undefined, offlineGate(host.id));
  }

  /**
   * Applies [newNames] (aligned with [paths]) through the store's two-phase rename, then reports per-item failures.
   * When the computer cannot be reached before anything moved, the renames are queued if their order cannot matter.
   */
  async function applyBatchRename(paths: string[], newNames: string[]) {
    const queueable = independentRenames(ex.getState().entries, paths, newNames);
    try {
      const res = await ex.batchRename(paths.map((path, i) => ({ path, newName: newNames[i] })));
      ex.clearSelection();
      await reportBatch(res, t('renamedLabel'));
    } catch (e) {
      if (queueable && (await queuedOffline(e, queueable))) return ex.clearSelection();
      toast.error(t('renameFailed', { error: humanizeError(e) }), () => void applyBatchRename(paths, newNames));
    }
  }

  return { copySelection, cutSelection, paste, transferSelectionTo, duplicateSelection, compareSelection, confirmDelete, compressSelected, extractArchive, createNamed, renameOne, applyBatchRename, upload };
}
