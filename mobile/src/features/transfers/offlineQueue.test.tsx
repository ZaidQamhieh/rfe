import { act, createElement, useEffect, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState } from 'react-native';

import { AgentApiError } from '../../core/api/agentClient';
import { patchSnapshot, reachabilityStore } from '../../core/reachability';
import { t } from '../../i18n';
import { useFileActions } from '../explorer/useFileActions';
import { MetaSheet } from '../explorer/MetaSheet';
import { pendingChanges } from './pendingStore';
import { usePendingChanges } from './usePendingChanges';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockKv = new Map<string, string>();
const mockClient = {
  createFolder: jest.fn(),
  putContent: jest.fn(),
  rename: jest.fn(),
  delete: jest.fn(),
  meta: jest.fn(),
};
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
const mockDialogs = { prompt: jest.fn(), confirm: jest.fn(), choose: jest.fn(), report: jest.fn() };
const mockEnqueueUpload = jest.fn(async (..._a: unknown[]) => {});
const mockResume = jest.fn(async (_id: string) => {});
const mockList = jest.fn(async (): Promise<unknown[]> => []);
let mockEmit: (r: unknown) => void = () => {};

jest.mock('../../services', () => ({
  keyValue: {
    get: async (k: string) => mockKv.get(k) ?? null,
    set: async (k: string, v: string) => void mockKv.set(k, v),
    remove: async (k: string) => void mockKv.delete(k),
  },
  clientForHost: async () => mockClient,
  hostStore: { listHosts: async () => [{ id: 'h1', label: 'PC', address: 'pc:1' }] },
}));
jest.mock('../../core/native', () => ({
  transfers: {
    enqueueUpload: (...a: unknown[]) => mockEnqueueUpload(...a),
    resume: (id: string) => mockResume(id),
    list: () => mockList(),
    subscribe: (cb: (r: unknown) => void) => {
      mockEmit = cb;
      return () => {};
    },
  },
}));
jest.mock('../hosts/reachabilityMonitor', () => ({ watchHost: () => () => {}, updateWatchedHost: () => {}, refreshHost: jest.fn() }));
jest.mock('../../design/components', () => {
  const react = jest.requireActual('react');
  const box = (name: string) => ({ children, ...p }: { children?: ReactNode }) => react.createElement(name, p, children);
  return {
    BottomSheet: box('Sheet'),
    Disclosure: box('Disclosure'),
    Pressable: box('Pressable'),
    SheetGrabber: box('Grabber'),
    SheetHero: box('Hero'),
    Text: box('Text'),
    useDialogs: () => mockDialogs,
    useToast: () => mockToast,
  };
});
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: async () => ({ canceled: false, assets: [{ name: 'p.jpg', uri: 'file:///cache/p.jpg', size: 1 }] }) }));
jest.mock('expo-file-system', () => {
  class File {
    uri: string;
    constructor(a: unknown, b?: string) {
      this.uri = typeof a === 'string' ? a : `file:///stage/${b}`;
    }
    exists = true;
    async move() {}
  }
  class Directory {
    create() {}
    delete() {}
  }
  return { File, Directory, Paths: { document: '/doc' } };
});
jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));
jest.mock('../preview/useExternalActions', () => ({ useExternalActions: () => ({}) }));
jest.mock('../share/ShareLinkSheet', () => ({ ShareLinkSheet: () => null }));
jest.mock('../explorer/ChmodDialog', () => ({ ChmodDialog: () => null }));
jest.mock('../explorer/EntryIcon', () => ({ EntryLeading: () => null, useIconChipBg: () => '#000' }));
jest.mock('../explorer/useFileCapabilities', () => ({ useFileCapabilities: () => null }));
jest.mock('../explorer/metaAccessNote', () => ({ metaAccessNotes: () => [], sheetGates: () => ({ modify: true, delete: true, download: true, share: true }) }));
jest.mock('../../state/collections', () => ({ useCollections: () => [] }));

const host = { id: 'h1', label: 'PC', address: 'pc:1' };
const entry = { name: 'a.txt', path: '/d/a.txt', isDir: false, size: 3, modified: 'm1', isSymlink: false };
const offline = () => new AgentApiError(0, 'CONNECTION', 'no answer');
const goOffline = () => patchSnapshot('h1', { checking: false, checkedAt: new Date(), health: null });
let tree: ReactTestRenderer | undefined;
const mount = async (el: Parameters<typeof create>[0]) => {
  await act(async () => {
    tree = create(el);
  });
};
const queued = () => pendingChanges.list().map(({ id: _i, queuedAt: _q, hostId: _h, error: _e, ...spec }) => spec);

beforeEach(async () => {
  jest.clearAllMocks();
  reachabilityStore.setState({}, true);
  for (const c of pendingChanges.list()) await pendingChanges.remove(c.id);
  mockKv.clear();
  mockClient.meta.mockResolvedValue({ name: 'a.txt', path: '/d/a.txt', isDir: false, size: 3, modified: 'm1', isSymlink: false });
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
});

const explorer = (over: Record<string, unknown> = {}) => {
  const ex = {
    getState: () => ({ pathStack: ['/d'], entries: [entry], selected: new Set([entry.path]) }),
    createFolder: jest.fn(async () => Promise.reject(offline())),
    rename: jest.fn(async () => Promise.reject(offline())),
    deleteSelected: jest.fn(async () => Promise.reject(offline())),
    collidingBasenames: jest.fn(async () => Promise.reject(offline())),
    clearSelection: jest.fn(),
    ...over,
  };
  let actions!: ReturnType<typeof useFileActions>;
  function Probe() {
    const api = useFileActions(host, ex as never);
    useEffect(() => {
      actions = api;
    });
    return null;
  }
  return { ready: () => mount(createElement(Probe)), actions: () => actions };
};

describe('while the computer is offline', () => {
  it('queues a new folder with the typed name', async () => {
    const x = explorer();
    await x.ready();
    mockDialogs.prompt.mockResolvedValue('Trip');
    await act(async () => x.actions().createNamed(true));
    expect(queued()).toEqual([{ kind: 'newFolder', path: '/d/Trip' }]);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('queues a rename with what the chosen file looked like', async () => {
    const x = explorer();
    await x.ready();
    mockDialogs.prompt.mockResolvedValue('b.txt');
    await act(async () => x.actions().renameOne(entry.path));
    expect(queued()).toEqual([{ kind: 'rename', path: '/d/a.txt', to: '/d/b.txt', seen: { isDir: false, size: 3, modified: 'm1' } }]);
  });

  it('queues a batch rename whose folder check could not reach the computer', async () => {
    const h = explorer({ batchRename: jest.fn(async () => Promise.reject(offline())) });
    await h.ready();
    await act(() => h.actions().applyBatchRename([entry.path], ['b.txt']));
    expect(queued()).toEqual([{ kind: 'rename', path: '/d/a.txt', to: '/d/b.txt', seen: { isDir: false, size: 3, modified: 'm1' } }]);
  });

  it('does not queue a batch rename that takes over names from each other', async () => {
    const other = { ...entry, name: 'b.txt', path: '/d/b.txt' };
    const h = explorer({
      getState: () => ({ pathStack: ['/d'], entries: [entry, other], selected: new Set([entry.path, other.path]) }),
      batchRename: jest.fn(async () => Promise.reject(offline())),
    });
    await h.ready();
    await act(() => h.actions().applyBatchRename([entry.path, other.path], ['b.txt', 'c.txt']));
    expect(queued()).toEqual([]);
    expect(mockToast.error).toHaveBeenCalled();
  });

  it('queues a delete with what the chosen file looked like', async () => {
    const x = explorer();
    await x.ready();
    mockDialogs.choose.mockResolvedValue('forever');
    await act(async () => x.actions().confirmDelete());
    expect(queued()).toEqual([{ kind: 'delete', path: '/d/a.txt', permanent: true, seen: { isDir: false, size: 3, modified: 'm1' } }]);
  });

  it('queues a picked upload instead of failing', async () => {
    const x = explorer();
    await x.ready();
    goOffline();
    await act(async () => x.actions().upload());
    expect(mockEnqueueUpload).toHaveBeenCalledWith(expect.any(String), 'h1', 'pc:1', expect.any(String), '/d/p.jpg', false, true);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('disables duplicate and extract, which are not queued', async () => {
    goOffline();
    const zip = { ...entry, name: 'a.zip', path: '/d/a.zip' };
    mockClient.meta.mockResolvedValue(zip);
    await mount(createElement(MetaSheet, { visible: true, host, entry: zip, onClose: () => {} }));
    for (const k of ['duplicateButton', 'extractToFolderButton'] as const) {
      const label = `${t(k)}, ${t('offlineReason')}`;
      expect(tree!.root.find((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === label).props.disabled).toBe(true);
    }
  });

  it('offers a compress that failed again under the typed name', async () => {
    const compressSelected = jest.fn(async () => Promise.reject(offline()));
    const x = explorer({ compressSelected });
    await x.ready();
    mockDialogs.prompt.mockResolvedValue('mine');
    await act(async () => x.actions().compressSelected());
    const retry = mockToast.error.mock.calls[0][1] as () => void;
    await act(async () => retry());
    expect(compressSelected).toHaveBeenLastCalledWith('/d/mine.zip', ['/d/a.txt']);
    expect(compressSelected).toHaveBeenCalledTimes(2);
    expect(mockDialogs.prompt).toHaveBeenCalledTimes(1);
  });

  it('disables the share link action and says why', async () => {
    goOffline();
    await mount(createElement(MetaSheet, { visible: true, host, entry, onClose: () => {} }));
    const label = `${t('shareLinkButton')}, ${t('offlineReason')}`;
    expect(tree!.root.find((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === label).props.disabled).toBe(true);
  });
});

function Root() {
  usePendingChanges();
  return null;
}

describe('replay at the root', () => {
  it('runs waiting changes at app start and again when the computer returns', async () => {
    await pendingChanges.add('h1', [{ kind: 'newFolder', path: '/d/n' }]);
    mockClient.createFolder.mockRejectedValueOnce(offline()).mockResolvedValue({});
    await mount(createElement(Root));
    expect(mockClient.createFolder).toHaveBeenCalledTimes(1);
    await act(async () => goOffline());
    await act(async () => patchSnapshot('h1', { checking: false, checkedAt: new Date(), health: { name: 'pc' } as never }));
    expect(mockClient.createFolder).toHaveBeenCalledTimes(2);
    expect(pendingChanges.list()).toEqual([]);
  });

  it('keeps the changes of a computer that is no longer paired, for the owner to discard', async () => {
    await pendingChanges.add('gone', [{ kind: 'newFolder', path: '/d/typed' }]);
    await mount(createElement(Root));
    await act(async () => {});
    expect(queued()).toEqual([{ kind: 'newFolder', path: '/d/typed' }]);
  });

  it('resumes an upload queued offline that an app restart left paused, but not one the owner paused', async () => {
    const x = explorer();
    await x.ready();
    goOffline();
    await act(async () => x.actions().upload());
    const id = mockEnqueueUpload.mock.calls[0][0] as string;
    await act(async () => tree!.unmount());
    mockList.mockResolvedValue([{ id, hostId: 'h1', state: 'PAUSED', received: 0 }]);
    await mount(createElement(Root));
    expect(mockResume.mock.calls).toEqual([[id]]);
    mockResume.mockClear();
    await act(async () => mockEmit({ id, hostId: 'h1', state: 'PAUSED', received: 0 }));
    await act(async () => tree!.unmount());
    await mount(createElement(Root));
    expect(mockResume).not.toHaveBeenCalled();
  });
});
