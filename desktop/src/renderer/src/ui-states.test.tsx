import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CACHE_READY, createMockApi, createMockVfs, VFS_READY } from '../../../test/mock-api';
import type { ConnectedAccount, StorageFile } from '../../shared/storage';
import { fileCategory } from './FileIcon';
import { foldersFirst, friendlyDate } from './FilesBrowser';
import { Help, HELP } from './Help';
import { SuccessNotice, toastDuration, ToastProvider, useSuccessMessage } from './Toasts';
import { useDriveStatus, VirtualDriveCard } from './VirtualDriveCard';
import { App } from './App';
import { Problem, safeCode } from './Problem';
import { changeTheme, clickOrigin, INK_DURATION_MS, THEME_STORAGE_KEY } from './theme';

/** Batch UI-1: the states the owner asked for, beyond the per-screen test files. */

const DRIVE: ConnectedAccount = {
  id: '6f1c2a8e-1b2c-4d3e-8f90-123456789abc',
  provider: 'GOOGLE_DRIVE',
  displayName: 'Drive Owner',
  email: 'drive.owner@example.com',
  status: 'CONNECTED',
  rootType: null,
  connectedAt: '2026-11-22T10:00:00Z',
  lastSuccessAt: null,
  lastErrorCode: null,
  contentReadGranted: true
};
function fileItem(name: string): StorageFile {
  return { providerFileId: 'id:' + name, name, kind: 'FILE', mimeType: null, sizeBytes: 1024, modifiedAt: '2026-02-03T04:05:06Z', canDownload: true,
    directoryLocator: null, providerRevision: null, contentHash: null, contentHashAlgorithm: null, shortcutTargetId: null, shortcutTargetMimeType: null };
}
const BOX: ConnectedAccount = { ...DRIVE, id: '7a1c2a8e-1b2c-4d3e-8f90-123456789abc', provider: 'DROPBOX', email: 'box.owner@example.com', rootType: 'USER' };

async function open(section: string, setup?: (mock: ReturnType<typeof createMockApi>) => void) {
  const mock = createMockApi();
  setup?.(mock);
  render(<App api={mock.api} />);
  await userEvent.click(await screen.findByRole('button', { name: section }));
  return mock;
}

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  vi.restoreAllMocks();
});

describe('Accounts: status chips', () => {
  it('shows Connected, Needs reconnect and Can’t open files, each with the right next step', async () => {
    await open('Accounts', (m) =>
      m.storage.listAccounts.mockResolvedValue({
        ok: true,
        value: [DRIVE, { ...BOX, status: 'NEEDS_RECONNECT' }, { ...DRIVE, id: 'g2', email: 'second@example.com', contentReadGranted: false }]
      })
    );
    const list = await screen.findByRole('list', { name: 'Connected accounts' });
    const rows = within(list).getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Connected')).toBeInTheDocument();
    expect(within(rows[0]!).queryByRole('button', { name: /^Reconnect/ })).not.toBeInTheDocument();
    expect(within(rows[1]!).getByText('Needs reconnect')).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/Dropbox stopped accepting this connection/)).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Can’t open files')).toBeInTheDocument();
    expect(within(rows[2]!).getByRole('button', { name: 'Reconnect Google Drive second@example.com' })).toBeInTheDocument();
  });
});

describe('Confirmations (Disconnect, Clear cache, Remove all accounts)', () => {
  it('Disconnect lists what is removed and what is not, takes focus, and Escape gives it back', async () => {
    await open('Accounts', (m) => m.storage.listAccounts.mockResolvedValue({ ok: true, value: [DRIVE] }));
    const opener = await screen.findByRole('button', { name: 'Disconnect Google Drive drive.owner@example.com' });
    await userEvent.click(opener);
    const confirm = screen.getByRole('group', { name: /Confirm disconnecting Google Drive/ });
    expect(within(confirm).getByText('Disconnect Google Drive (drive.owner@example.com)?')).toHaveFocus();
    const removed = within(confirm).getByRole('list', { name: 'Removed from this PC' });
    const kept = within(confirm).getByRole('list', { name: 'Not affected' });
    expect(removed).toHaveTextContent(/saved access to this account/);
    expect(removed).toHaveTextContent(/cached file pieces/);
    expect(kept).toHaveTextContent('Your files in Google Drive');
    expect(kept).toHaveTextContent('Your other accounts');
    expect(confirm).toHaveTextContent('myaccount.google.com/permissions');

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: /Confirm disconnecting/ })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('Clear cache lists the size it deletes and that accounts and cloud files are not affected', async () => {
    await open('Settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Clear cache…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm clearing the cache' });
    expect(within(confirm).getByRole('list', { name: 'Removed from this PC' })).toHaveTextContent('Saved file pieces on this PC (8.0 MB)');
    expect(within(confirm).getByRole('list', { name: 'Not affected' })).toHaveTextContent(/Your connected accounts/);
    expect(within(confirm).getByText('Clear the cache?')).toHaveFocus();
  });

  it('Remove all accounts lists the cache key and the drive, and keeps settings', async () => {
    await open('Settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove all accounts…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm removing all accounts' });
    expect(within(confirm).getByRole('list', { name: 'Removed from this PC' })).toHaveTextContent(/key that encrypts it/);
    expect(within(confirm).getByRole('list', { name: 'Not affected' })).toHaveTextContent(/Your settings/);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Remove all accounts…' })).toHaveFocus();
  });
});

describe('Cache paused for low disk (Settings)', () => {
  it('is one highlighted status with what to do', async () => {
    await open('Settings', (m) =>
      m.cache.getStatus.mockResolvedValue({ ok: true, value: { ...CACHE_READY, enabled: false, disabledReason: 'low-disk', lowDisk: true } })
    );
    const state = await screen.findByTestId('cache-state');
    expect(state).toHaveAttribute('role', 'status');
    expect(state).toHaveTextContent(/Free up some space and the cache resumes by itself/);
  });
});

describe('Problem messages', () => {
  it('only shows short HyperDrive codes behind "Show details", never token-shaped or free text', () => {
    expect(safeCode('drive-letter-in-use')).toBe('drive-letter-in-use');
    expect(safeCode('client_secret_required')).toBe('client_secret_required');
    expect(safeCode('ya29.a0AfH6SMB')).toBeNull();
    expect(safeCode('sl.BAbc')).toBeNull();
    expect(safeCode('Bearer abc')).toBeNull();
    expect(safeCode('x'.repeat(60))).toBeNull();
    expect(safeCode(null)).toBeNull();

    render(<Problem code="ya29.secret-looking">Something happened.</Problem>);
    expect(screen.getByRole('alert')).toHaveTextContent('Something happened.');
    expect(screen.queryByRole('button', { name: 'Show details' })).not.toBeInTheDocument();
  });

  it('a failed connection explains the problem and offers Try again and Show details', async () => {
    await open('Accounts', (m) => {
      m.storage.beginConnection.mockResolvedValue({ ok: false, error: 'not-configured' });
    });
    await userEvent.click(screen.getByRole('button', { name: 'Connect Dropbox' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/isn’t available in this build/);
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    await userEvent.click(within(alert).getByRole('button', { name: 'Show details' }));
    expect(within(alert).getByLabelText('Problem details')).toHaveTextContent('not-configured');
  });
});

describe('theme change (ink reveal)', () => {
  type Ready = { ready: Promise<void> };
  function withViewTransitions(reduced: boolean) {
    const animate = vi.fn();
    const start = vi.fn((update: () => void): Ready => {
      update();
      return { ready: Promise.resolve() };
    });
    Object.assign(document, { startViewTransition: start });
    document.documentElement.animate = animate as unknown as typeof document.documentElement.animate;
    // jsdom has no matchMedia: define one for these tests (removed again in afterEach).
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) =>
        ({ matches: reduced && query.includes('reduced-motion'), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
    });
    return { start, animate };
  }

  afterEach(() => {
    delete (document as { startViewTransition?: unknown }).startViewTransition;
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it('spreads the new theme from the click point', async () => {
    const { start, animate } = withViewTransitions(false);
    changeTheme('dark', { x: 10, y: 20 });
    expect(start).toHaveBeenCalledTimes(1);
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    await waitFor(() => expect(animate).toHaveBeenCalledTimes(1));
    const [frames, options] = animate.mock.calls[0]!;
    expect((frames as { clipPath: string[] }).clipPath[0]).toBe('circle(0px at 10px 20px)');
    expect(options).toMatchObject({ duration: INK_DURATION_MS, pseudoElement: '::view-transition-new(root)' });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });

  it('switches instantly with Windows animations turned off (reduced motion)', () => {
    const { start } = withViewTransitions(true);
    changeTheme('dark', { x: 10, y: 20 });
    expect(start).not.toHaveBeenCalled();
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('switches instantly when the visible theme does not change, or without View Transitions', () => {
    const { start } = withViewTransitions(false);
    changeTheme('light', { x: 1, y: 1 }); // system resolves to light here
    expect(start).not.toHaveBeenCalled();
    delete (document as { startViewTransition?: unknown }).startViewTransition;
    changeTheme('dark', { x: 1, y: 1 });
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
  });

  it('keyboard activation starts the ink from the button centre', () => {
    const button = document.createElement('button');
    button.getBoundingClientRect = () => ({ left: 100, top: 50, width: 40, height: 20 }) as DOMRect;
    expect(clickOrigin({ clientX: 0, clientY: 0, detail: 0, currentTarget: button })).toEqual({ x: 120, y: 60 });
    expect(clickOrigin({ clientX: 7, clientY: 8, detail: 1, currentTarget: button })).toEqual({ x: 7, y: 8 });
  });
});

describe('Short "done" messages (toasts)', () => {
  function Reporter({ text }: { text: string }) {
    const [inline, report] = useSuccessMessage();
    return (
      <>
        <button type="button" onClick={() => report(text)}>
          Do it
        </button>
        <SuccessNotice text={inline} />
      </>
    );
  }

  it('shows a done message in the corner, keeps it while the pointer is on it, then lets it fade', () => {
    vi.useFakeTimers();
    try {
      render(
        <ToastProvider>
          <Reporter text="Cache cleared: removed 3 saved file piece(s)." />
        </ToastProvider>
      );
      const region = screen.getByRole('status', { name: 'Messages' });
      fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
      expect(region).toHaveTextContent('Cache cleared: removed 3 saved file piece(s).');
      const toast = within(region).getByText(/Cache cleared/).closest('.toast')!;
      fireEvent.mouseEnter(toast);
      act(() => vi.advanceTimersByTime(30_000));
      expect(region).toHaveTextContent('Cache cleared');
      fireEvent.mouseLeave(toast);
      act(() => vi.advanceTimersByTime(toastDuration('Cache cleared: removed 3 saved file piece(s).') + 10));
      expect(region).toBeEmptyDOMElement();
    } finally {
      vi.useRealTimers();
    }
  });

  it('can be dismissed, shows at most three, and falls back to an inline notice without the app around it', () => {
    render(
      <ToastProvider>
        <Reporter text="One" />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(screen.getByRole('status', { name: 'Messages' })).toBeEmptyDOMElement();
    expect(toastDuration('a b c')).toBeGreaterThanOrEqual(5_000);
    expect(toastDuration('word '.repeat(500))).toBe(12_000);
  });

  it('keeps only the three newest messages', () => {
    function Many() {
      const [, report] = useSuccessMessage();
      return (
        <button type="button" onClick={() => ['A1', 'A2', 'A3', 'A4'].forEach((t) => report(t))}>
          Many
        </button>
      );
    }
    render(
      <ToastProvider>
        <Many />
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Many' }));
    const region = screen.getByRole('status', { name: 'Messages' });
    expect(region).not.toHaveTextContent('A1');
    expect(region).toHaveTextContent(/A2.*A3.*A4/);
  });

  it('without the app (a panel on its own) the message stays inline', () => {
    render(<Reporter text="Done inline" />);
    fireEvent.click(screen.getByRole('button', { name: 'Do it' }));
    expect(screen.getByRole('status')).toHaveTextContent('Done inline');
  });

  it('Disconnect reports success as a toast; a cache preset does too, with no notice left in the card', async () => {
    const mock = await open('Accounts', (m) => m.storage.listAccounts.mockResolvedValue({ ok: true, value: [DRIVE] }));
    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect Google Drive drive.owner@example.com' }));
    mock.storage.listAccounts.mockResolvedValue({ ok: true, value: [] });
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('status', { name: 'Messages' })).toHaveTextContent(
      'drive.owner@example.com was disconnected and its saved access was deleted from this PC.'
    );

    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const card = await screen.findByRole('article', { name: 'Cache' });
    await userEvent.click(within(card).getByRole('button', { name: '20 GB' }));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Messages' })).toHaveTextContent('Cache limit set to 20 GB.'));
    expect(within(card).queryByText('Cache limit set to 20 GB.')).not.toBeInTheDocument();
  });

  it('warnings never become toasts: they stay next to what they are about', async () => {
    await open('Settings', (m) => m.cache.clear.mockResolvedValue({ ok: true, value: { removed: 2, failed: 1 } }));
    const card = await screen.findByRole('article', { name: 'Cache' });
    await userEvent.click(within(card).getByRole('button', { name: 'Clear cache…' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Clear cache' }));
    expect(await within(card).findByText(/1 couldn’t be deleted yet/)).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Messages' })).toBeEmptyDOMElement();
  });
});

describe('Files: icons, folders first, friendly dates, filter', () => {
  it('picks an icon kind from the item kind, extension or MIME type', () => {
    const f = (name: string, kind: 'FILE' | 'FOLDER' | 'SHORTCUT' | 'PROVIDER_DOCUMENT' = 'FILE', mimeType: string | null = null) => ({ name, kind, mimeType });
    expect(fileCategory(f('Photos', 'FOLDER'))).toBe('folder');
    expect(fileCategory(f('movie.MKV'))).toBe('video');
    expect(fileCategory(f('song.flac'))).toBe('audio');
    expect(fileCategory(f('scan', 'FILE', 'image/png'))).toBe('image');
    expect(fileCategory(f('report.pdf'))).toBe('pdf');
    expect(fileCategory(f('backup.7z'))).toBe('archive');
    expect(fileCategory(f('budget.xlsx'))).toBe('spreadsheet');
    expect(fileCategory(f('Link', 'SHORTCUT'))).toBe('link');
    expect(fileCategory(f('Notes.paper', 'PROVIDER_DOCUMENT'))).toBe('cloud-document');
    expect(fileCategory(f('.hidden'))).toBe('file');
    expect(fileCategory(f('mystery'))).toBe('file');
  });

  it('dates read as Today / Yesterday / day and month, with the year only when it differs', () => {
    const now = new Date(2026, 11, 3, 15, 0);
    expect(friendlyDate(new Date(2026, 11, 3, 9, 5).toISOString(), now)).toMatch(/^Today, /);
    expect(friendlyDate(new Date(2026, 11, 2, 23, 0).toISOString(), now)).toMatch(/^Yesterday, /);
    expect(friendlyDate(new Date(2026, 1, 3).toISOString(), now)).not.toMatch(/2026/);
    expect(friendlyDate(new Date(2024, 1, 3).toISOString(), now)).toMatch(/2024/);
    expect(friendlyDate(null, now)).toBe('—');
    expect(friendlyDate('not a date', now)).toBe('—');
  });

  it('puts folders first and keeps the provider’s order otherwise', () => {
    const item = (name: string, kind: 'FILE' | 'FOLDER') => ({ ...fileItem(name), kind });
    expect(foldersFirst([item('b', 'FILE'), item('Z', 'FOLDER'), item('a', 'FILE'), item('A', 'FOLDER')]).map((i) => i.name)).toEqual(['Z', 'A', 'b', 'a']);
  });

  it('filters the open folder by name, says how many match, and clears when another folder opens', async () => {
    const mock = await open('Files', (m) => {
      m.storage.listAccounts.mockResolvedValue({ ok: true, value: [BOX] });
      m.storage.listFiles.mockResolvedValue({
        ok: true,
        value: { items: [fileItem('holiday.mp4'), fileItem('Holiday notes.txt'), fileItem('tax.pdf'), { ...fileItem('Trips'), kind: 'FOLDER', directoryLocator: '/trips' }], continuation: null }
      });
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Open Dropbox — box.owner@example.com' }));
    await screen.findByText('tax.pdf');
    const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows()[0]).toHaveTextContent('Trips'); // folders first

    await userEvent.type(screen.getByLabelText('Filter this folder'), 'HOLIDAY');
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('holiday.mp4'), expect.stringContaining('Holiday notes.txt')]);
    expect(screen.getByText('2 of 4 shown')).toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText('Filter this folder'));
    await userEvent.type(screen.getByLabelText('Filter this folder'), 'zzz');
    expect(screen.getByText('Nothing here matches “zzz”.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    expect(rows()).toHaveLength(4);

    await userEvent.type(screen.getByLabelText('Filter this folder'), 'Tri');
    await userEvent.click(screen.getByRole('button', { name: 'Open folder Trips' }));
    await waitFor(() => expect(mock.storage.listFiles).toHaveBeenLastCalledWith({ accountId: BOX.id, directory: '/trips' }));
    expect(await screen.findByLabelText('Filter this folder')).toHaveValue('');
  });
});

describe('Help', () => {
  it('lists the common questions closed, opens one, and its button goes to the right screen', async () => {
    await open('Help');
    expect(screen.getByRole('heading', { level: 1, name: 'Help' })).toBeInTheDocument();
    const questions = HELP.map((h) => h.q);
    expect(questions).toEqual(expect.arrayContaining(['Is it safe? What can HyperDrive see?', 'Why does Google ask me to reconnect every week?', 'What is WinFsp?']));
    for (const q of questions) expect(screen.getByText(q).closest('details')).not.toHaveAttribute('open');

    await userEvent.click(screen.getByText('Why does Google ask me to reconnect every week?'));
    const item = screen.getByText('Why does Google ask me to reconnect every week?').closest('details')!;
    expect(item).toHaveAttribute('open');
    expect(item).toHaveTextContent(/about 7 days/);
    await userEvent.click(within(item as HTMLElement).getByRole('button', { name: 'Go to Accounts' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Accounts' })).toBeInTheDocument();
  });

  it('never asks for passwords or shows token-shaped text', () => {
    render(<Help onNavigate={() => undefined} />);
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/ya29\.|sl\.[A-Za-z0-9]|refresh_token|client_secret/);
    expect(text).toMatch(/Never share passwords or codes/);
  });
});

describe('First run: next step and "You’re all set"', () => {
  function Card({ vfs, nextStep }: { vfs: ReturnType<typeof createMockVfs>['api']; nextStep: boolean }) {
    const drive = useDriveStatus(vfs);
    return <VirtualDriveCard vfs={vfs} drive={drive} nextStep={nextStep} />;
  }

  it('marks the drive card as the next step only while the drive can be turned on', async () => {
    const vfs = createMockVfs();
    const { rerender } = render(<Card vfs={vfs.api} nextStep />);
    expect(await screen.findByText('Next step')).toBeInTheDocument();
    expect(screen.getByRole('article', { name: /Drive/ })).toHaveClass('card-next');
    rerender(<Card vfs={vfs.api} nextStep={false} />);
    expect(screen.queryByText('Next step')).not.toBeInTheDocument();
  });

  it('a drive turned on elsewhere (not by this click) shows the normal text and does not move focus', async () => {
    const vfs = createMockVfs({ ...VFS_READY, state: 'mounted', phase: 'mounted' });
    render(<Card vfs={vfs.api} nextStep />);
    expect(await screen.findByText('Your cloud files are in File Explorer at H:.')).toBeInTheDocument();
    expect(screen.queryByText(/You’re all set/)).not.toBeInTheDocument();
    expect(screen.queryByText('Next step')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open H: in File Explorer' })).not.toHaveFocus();
  });
});

describe('Batch UI-2: drive at start and theme for the window', () => {
  it('Settings → Drive: off by default, saves the choice, and says when it could not', async () => {
    const mock = await open('Settings');
    const card = await screen.findByRole('article', { name: 'Drive' });
    const box = within(card).getByRole('checkbox', { name: 'Turn on the drive when HyperDrive starts' });
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    expect(mock.vfs.api.setAutoStart).toHaveBeenCalledWith({ enabled: true });
    await waitFor(() => expect(box).toBeChecked());

    mock.vfs.api.setAutoStart.mockRejectedValueOnce(new Error('disk'));
    await userEvent.click(box);
    expect(await within(card).findByText('The setting couldn’t be saved. Try again.')).toBeInTheDocument();
    expect(box).toBeChecked(); // back to what is really saved
  });

  it('tells the main process the theme choice at start and on every change (title bar, background)', async () => {
    const mock = await open('Settings');
    await waitFor(() => expect(mock.appearance.setTheme).toHaveBeenCalledWith({ theme: 'system' }));
    await userEvent.click(screen.getByRole('button', { name: 'Dark' }));
    await waitFor(() => expect(mock.appearance.setTheme).toHaveBeenLastCalledWith({ theme: 'dark' }));
    // Only the choice: no other data goes with it.
    for (const call of mock.appearance.setTheme.mock.calls) expect(Object.keys(call[0])).toEqual(['theme']);
  });
});
