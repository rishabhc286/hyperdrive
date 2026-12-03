import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CACHE_READY, createMockApi } from '../../../test/mock-api';
import { App } from './App';

/** Batch UI-1: the counters moved from "Performance" to Settings → Advanced. */
async function open(section: 'Advanced' | 'Settings', setup?: (mock: ReturnType<typeof createMockApi>) => void) {
  const mock = createMockApi();
  setup?.(mock);
  render(<App api={mock.api} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  if (section === 'Advanced') await userEvent.click(screen.getByRole('button', { name: 'Advanced (for troubleshooting)' }));
  return mock;
}

describe('Settings → Advanced: cache metrics', () => {
  it('shows real counters, actual encrypted bytes and the honest Google bypass', async () => {
    await open('Advanced');
    const card = await screen.findByRole('article', { name: 'Local chunk cache' });
    expect(within(card).getByTestId('cache-state')).toHaveTextContent('Cache: On (encrypted)');
    expect(card).toHaveTextContent(/8.0 MB in 2 chunk files \(ciphertext, including 32 bytes per chunk\)/);
    expect(card).toHaveTextContent(/Bytes fetched from providers8,388,608/);
    expect(card).toHaveTextContent(/Bytes served from cache3,000/);
    expect(card).toHaveTextContent(/Google Drive: reads can’t be pinned to a file version, so they’re never cached: 4/);
    expect(card).toHaveTextContent(/Counters reset when the agent restarts/);
    expect(card.textContent).not.toMatch(/space saved|savings|drive mounted|is mounted|playback ready|available offline/i);
    expect(card.innerHTML).not.toMatch(/AppData|\.hdc|[A-Za-z0-9+/]{43}=/);
  });

  it('explains when Windows key protection is unavailable', async () => {
    await open('Advanced', (m) =>
      m.cache.getStatus.mockResolvedValue({
        ok: true,
        value: { ...CACHE_READY, enabled: false, disabledReason: 'key-protection-unavailable', keyProtection: 'unavailable' }
      })
    );
    const states = await screen.findAllByTestId('cache-state');
    expect(states).toHaveLength(2); // Settings card and the Advanced counters
    for (const state of states) {
      expect(state).toHaveTextContent(/Off — Windows can’t protect the cache’s key on this PC.*Files still open normally/);
    }
  });

  it('reports an unavailable agent instead of zeros', async () => {
    await open('Advanced', (m) => m.cache.getStatus.mockResolvedValue({ ok: false, error: 'agent-unavailable' }));
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.length).toBeGreaterThan(0);
    for (const alert of alerts) expect(alert).toHaveTextContent(/background service isn’t running/);
  });
});

describe('Settings: cache controls', () => {
  const GIB = 1024 * 1024 * 1024;

  it('shows usage, the folder and free space, and applies a preset at once', async () => {
    const mock = await open('Settings');
    const card = await screen.findByRole('article', { name: 'Cache' });
    expect(within(card).getByTestId('cache-usage')).toHaveTextContent('8.0 MB of 5.0 GB used');
    expect(within(card).getByTestId('cache-folder')).toHaveTextContent('C:\\Users\\me\\AppData\\Local\\HyperDrive\\cache (default)');
    expect(within(card).getByTestId('cache-disk')).toHaveTextContent('200 GB of 1000 GB; the cache always leaves 10 GB free');
    expect(within(card).getByRole('button', { name: '5 GB (default)' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(within(card).getByRole('button', { name: '20 GB' }));
    expect(mock.cache.setBudget).toHaveBeenCalledWith({ budgetBytes: 20 * GIB });
    expect(await screen.findByText('Cache limit set to 20 GB.')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: '20 GB' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('takes a custom size in GB and says when it was clamped', async () => {
    const mock = await open('Settings', (m) =>
      m.cache.setBudget.mockImplementation((input) =>
        Promise.resolve({
          ok: true,
          value: { status: { ...CACHE_READY, budgetBytes: 256 * 1024 * 1024 }, requestedBytes: input.budgetBytes, appliedBytes: 256 * 1024 * 1024, clamped: 'min' }
        })
      )
    );
    const input = await screen.findByLabelText(/Custom size in GB/);
    await userEvent.type(input, 'abc');
    expect(screen.getByRole('button', { name: 'Set' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter a size in GB/);
    await userEvent.clear(input);
    await userEvent.type(input, '0.1');
    await userEvent.click(screen.getByRole('button', { name: 'Set' }));
    expect(mock.cache.setBudget).toHaveBeenCalledWith({ budgetBytes: 102 * 1024 * 1024 });
    expect(await screen.findByRole('alert')).toHaveTextContent('The smallest cache is 256 MB, so the limit was set to 256 MB.');
  });

  it('says when the drive is too small for the limit, and when nothing fits', async () => {
    await open('Settings', (m) =>
      m.cache.setBudget
        .mockResolvedValueOnce({
          ok: true,
          value: { status: { ...CACHE_READY, budgetBytes: 30 * GIB }, requestedBytes: 50 * GIB, appliedBytes: 30 * GIB, clamped: 'disk' }
        })
        .mockResolvedValueOnce({ ok: false, error: 'not-enough-disk' })
    );
    await userEvent.click(await screen.findByRole('button', { name: '50 GB' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Only 30 GB fits on the cache drive/);
    await userEvent.click(screen.getByRole('button', { name: '100 GB' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/isn’t enough free space on that drive/);
  });

  it('turns the cache off with the Off preset', async () => {
    const mock = await open('Settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Off' }));
    expect(mock.cache.setBudget).toHaveBeenCalledWith({ budgetBytes: 0 });
    expect(await screen.findByText(/Cache turned off\. Files are downloaded each time you open them/)).toBeInTheDocument();
  });

  it('shows a visible "Cache paused: low disk space" status in Settings and on Performance', async () => {
    const paused = { ...CACHE_READY, enabled: false, disabledReason: 'low-disk' as const, lowDisk: true };
    await open('Settings', (m) => m.cache.getStatus.mockResolvedValue({ ok: true, value: paused }));
    const state = await screen.findByTestId('cache-state');
    expect(state).toHaveTextContent(/^Cache paused: low disk space — Your disk is nearly full/);
    expect(state).toHaveClass('notice-warn');
    expect(state).toHaveTextContent(/the cache resumes by itself/);
    expect(screen.getAllByText('Cache paused: low disk space')).toHaveLength(1); // one clear status, not repeated

    await userEvent.click(screen.getByRole('button', { name: 'Advanced (for troubleshooting)' }));
    const states = await screen.findAllByTestId('cache-state');
    expect(states).toHaveLength(2);
    expect(states[1]).toHaveTextContent(/^Cache paused: low disk space/);
  });

  it('does not claim a low-disk pause when the cache is simply off', async () => {
    await open('Settings', (m) =>
      m.cache.getStatus.mockResolvedValue({ ok: true, value: { ...CACHE_READY, enabled: false, disabledReason: 'disabled-by-budget', lowDisk: true } })
    );
    expect(await screen.findByTestId('cache-state')).toHaveTextContent(/^Cache: Off/);
    expect(screen.queryByText('Cache paused: low disk space')).toBeNull();
  });

  it('clear cache needs confirmation, explains open files and reports partial failures', async () => {
    const mock = await open('Settings', (m) => m.cache.clear.mockResolvedValue({ ok: true, value: { removed: 3, failed: 1 } }));
    await userEvent.click(await screen.findByRole('button', { name: 'Clear cache…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm clearing the cache' });
    expect(confirm).toHaveTextContent(/Not affected.*Your files in Google Drive and Dropbox/);
    expect(confirm).toHaveTextContent(/Files that are open: they keep working/);
    expect(confirm).toHaveTextContent(/doesn’t securely erase the disk/);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Keep cache' }));
    expect(mock.cache.clear).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Clear cache…' }));
    await userEvent.click(within(screen.getByRole('group', { name: /Confirm/ })).getByRole('button', { name: 'Clear cache' }));
    expect(mock.cache.clear).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Removed 3 saved file piece\(s\); 1 couldn’t be deleted/);
  });

  it('changing the folder is confirmed first and explains that the cache is cleared, not moved', async () => {
    const mock = await open('Settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Change folder…' }));
    const confirm = screen.getByRole('group', { name: 'Confirm changing the cache folder' });
    expect(confirm).toHaveTextContent(/it’s deleted, not moved/);
    expect(confirm).toHaveTextContent(/The drive is turned off and HyperDrive’s background service restarts/);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(mock.cache.changeFolder).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Change folder…' }));
    await userEvent.click(within(screen.getByRole('group', { name: /Confirm changing/ })).getByRole('button', { name: 'Choose folder' }));
    expect(mock.cache.changeFolder).toHaveBeenCalledWith({ useDefault: false });
    expect(await screen.findByRole('status')).toHaveTextContent(
      /The cache now uses D:\\Data\\HyperDrive cache\. Removed 3 file\(s\) from the old folder\. The drive was turned off: turn it on again on Home\./
    );
  });

  it('explains a refused folder', async () => {
    await open('Settings', (m) => m.cache.changeFolder.mockResolvedValue({ ok: false, error: 'folder-not-allowed' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Change folder…' }));
    await userEvent.click(within(screen.getByRole('group', { name: /Confirm changing/ })).getByRole('button', { name: 'Choose folder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/local, fixed NTFS drive \(not the HyperDrive drive, a network drive/);
  });

  it('says the cache is not offline access and how it is deleted', async () => {
    await open('Settings');
    const card = await screen.findByRole('article', { name: 'Cache' });
    expect(card).toHaveTextContent(/isn’t offline access/);
    expect(card).toHaveTextContent(/Remove all accounts from this PC” deletes the cache and the key/);
    await waitFor(() => expect(screen.getByTestId('cache-state')).toHaveTextContent('On'));
  });
});

describe('Settings: remove all accounts', () => {
  it('asks first, states that nothing is revoked at the providers, and reports the result', async () => {
    const mock = await open('Settings');
    const card = await screen.findByRole('article', { name: 'Remove all accounts from this PC' });
    await userEvent.click(within(card).getByRole('button', { name: 'Remove all accounts…' }));
    const confirm = within(card).getByRole('group', { name: 'Confirm removing all accounts' });
    expect(confirm).toHaveTextContent(/isn’t revoked at Google or Dropbox/);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(mock.storage.removeAllAccounts).not.toHaveBeenCalled();

    await userEvent.click(within(card).getByRole('button', { name: 'Remove all accounts…' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Remove all accounts' }));
    expect(mock.storage.removeAllAccounts).toHaveBeenCalledTimes(1);
    // A done message: a short toast, not a notice that stays in the card.
    expect(await screen.findByRole('status', { name: 'Messages' })).toHaveTextContent('Removed 2 accounts and 5 cached file pieces from this PC.');
  });

  it('reports leftovers honestly when the agent was not running', async () => {
    await open('Settings', (m) =>
      m.storage.removeAllAccounts.mockResolvedValue({
        ok: true,
        value: { accountsRemoved: 1, accountFilesFailed: 0, cacheFilesRemoved: 0, cacheFilesFailed: 0, agentReached: false, keysRemoved: true, profileReset: true }
      })
    );
    const card = await screen.findByRole('article', { name: 'Remove all accounts from this PC' });
    await userEvent.click(within(card).getByRole('button', { name: 'Remove all accounts…' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Remove all accounts' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent(/the local agent\) wasn’t running.*can’t be read/);
  });
});
