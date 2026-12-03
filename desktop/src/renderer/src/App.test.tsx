import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createMockApi } from '../../../test/mock-api';
import type { ConnectedAccount } from '../../shared/storage';
import { App } from './App';
import { THEME_STORAGE_KEY } from './theme';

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

async function renderApp(setup?: (mock: ReturnType<typeof createMockApi>) => void) {
  const mock = createMockApi();
  setup?.(mock);
  render(<App api={mock.api} />);
  await screen.findByRole('navigation', { name: 'Main' });
  return mock;
}

const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('app shell (Batch 14: no HyperDrive sign-in; Batch UI-1 layout)', () => {
  it('opens straight into the shell: branding and the development build indicator, no sign-in or backend', async () => {
    await renderApp();
    expect(screen.getByText('HyperDrive')).toBeInTheDocument();
    expect(screen.getAllByText('Development build').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Backend/)).not.toBeInTheDocument();
    expect(screen.getByText(/Everything runs on this PC/)).toBeInTheDocument();
  });

  it('first run: three steps, Connect buttons in step 1, and never implies the drive is on', async () => {
    await renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome to HyperDrive' })).toBeInTheDocument();
    const steps = await screen.findByRole('list', { name: 'Getting started' });
    const items = within(steps).getAllByRole('listitem').filter((li) => li.parentElement === steps);
    expect(items.map((li) => li.querySelector('.step-title')?.textContent)).toEqual([
      'Connect an account',
      'Turn on the drive',
      'Open it in File Explorer'
    ]);
    expect(within(items[0]!).getByRole('button', { name: 'Connect Google Drive' })).toBeEnabled();
    expect(within(items[0]!).getByRole('button', { name: 'Connect Dropbox' })).toBeEnabled();
    expect(within(items[1]!).getByText('Available after step 1.')).toBeInTheDocument();
    expect(screen.queryByText(/is on\b|mounted/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+(\.\d+)?\s?(MB|GB|MiB|GiB)\/s/)).not.toBeInTheDocument();
  });

  it('connecting from the first-run steps shows the browser hint, then the next step', async () => {
    let finished = false;
    const mock = createMockApi();
    mock.storage.beginConnection.mockResolvedValue({ ok: true, value: { transactionId: 'tx-1', expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    mock.storage.getConnectionStatus.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        value: {
          transactionId: 'tx-1',
          provider: 'DROPBOX',
          status: finished ? 'COMPLETED' : 'PENDING',
          browserOpened: true,
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          accountId: finished ? 'x2' : null,
          reconnected: finished ? false : null,
          errorCode: null
        }
      })
    );
    render(<App api={mock.api} pollIntervalMs={5} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Dropbox' }));
    expect(mock.storage.beginConnection).toHaveBeenCalledWith({ provider: 'DROPBOX' });
    expect(await screen.findByText(/Your browser opened\. Sign in to Dropbox there/)).toBeInTheDocument();

    mock.storage.listAccounts.mockResolvedValue({ ok: true, value: [{ ...DRIVE, id: 'x2', provider: 'DROPBOX', email: 'box@example.com' }] });
    finished = true;
    expect(await screen.findByText(/Dropbox connected\. Next: turn on the drive below\./)).toBeInTheDocument();
    // The drive card is marked as the next step.
    expect(await within(screen.getByRole('article', { name: /Drive/ })).findByText('Next step')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Turn on drive H:' })).toBeInTheDocument();
  });

  it('with an account: Home shows the drive first, then the accounts with status chips', async () => {
    await renderApp((m) => m.storage.listAccounts.mockResolvedValue({ ok: true, value: [DRIVE, { ...DRIVE, id: 'x2', provider: 'DROPBOX', email: 'box@example.com', status: 'NEEDS_RECONNECT' }] }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    const drive = await screen.findByRole('article', { name: 'Drive' });
    expect(await within(drive).findByRole('button', { name: 'Turn on drive H:' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Your accounts' });
    expect(within(list).getByText('Connected')).toBeInTheDocument();
    expect(within(list).getByText('Needs reconnect')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Reconnect Dropbox box@example.com' })).toBeInTheDocument();
  });

  it('explains instead of crashing when the desktop bridge is missing', () => {
    render(<App api={undefined} />);
    expect(screen.getByRole('heading', { name: 'HyperDrive can’t start' })).toBeInTheDocument();
  });

  it('shows the drive status on every screen; the pill leads back to Home', async () => {
    await renderApp();
    const pill = await screen.findByRole('button', { name: /^Drive status: Drive off/ });
    await userEvent.click(nav().getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('button', { name: /^Drive status:/ })).toBe(pill);
    await userEvent.click(pill);
    expect(nav().getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('sidebar navigation', () => {
  it('lists Home, Accounts, Files, Settings, Help and marks Home as current', async () => {
    await renderApp();
    const labels = nav()
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(labels).toEqual(['Home', 'Accounts', 'Files', 'Settings', 'Help']);
    expect(nav().getByRole('button', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    expect(nav().queryByRole('button', { name: 'Performance' })).not.toBeInTheDocument();
  });

  it.each([
    ['Files', 'Files', 'No files to show.'],
    ['Accounts', 'Accounts', 'No cloud accounts connected.'],
    ['Settings', 'Settings', 'Remove all accounts from this PC']
  ])('switches to %s with its own content and moves focus to the page heading', async (label, heading, text) => {
    await renderApp();
    await userEvent.click(nav().getByRole('button', { name: label }));

    const h1 = screen.getByRole('heading', { level: 1, name: heading });
    expect(h1).toHaveFocus();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(nav().getByRole('button', { name: label })).toHaveAttribute('aria-current', 'page');
    expect(nav().getByRole('button', { name: 'Home' })).not.toHaveAttribute('aria-current');
  });

  it('is keyboard operable, starting with a skip link to the main content', async () => {
    await renderApp();
    const user = userEvent.setup();
    await user.tab();
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skip).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();

    skip.focus();
    await user.tab();
    expect(nav().getByRole('button', { name: 'Home' })).toHaveFocus();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Accounts' })).toHaveFocus();
  });

  it('settings keeps developer tools collapsed under Advanced', async () => {
    await renderApp();
    await userEvent.click(nav().getByRole('button', { name: 'Settings' }));
    const advanced = screen.getByRole('button', { name: 'Advanced (for troubleshooting)' });
    expect(advanced).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('article', { name: 'Local agent' })).not.toBeInTheDocument();
    await userEvent.click(advanced);
    expect(advanced).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByRole('article', { name: 'Local agent' })).toBeInTheDocument();
    expect(screen.getByText(/Directly with Google Drive and Dropbox from this app/)).toBeInTheDocument();
    expect(screen.queryByText(/@/)).not.toBeInTheDocument();
  });
});

describe('theme (owner decision A: System / Light / Dark, saved in this window only)', () => {
  it('follows Windows by default and saves an explicit choice', async () => {
    await renderApp();
    await userEvent.click(nav().getByRole('button', { name: 'Settings' }));
    const group = screen.getByRole('group', { name: 'Theme' });
    expect(within(group).getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement).not.toHaveAttribute('data-theme');

    await userEvent.click(within(group).getByRole('button', { name: 'Dark' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(within(group).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(within(group).getByRole('button', { name: 'System' }));
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('the top-bar button switches between light and dark and keeps Settings in step', async () => {
    await renderApp();
    // jsdom has no prefers-color-scheme: "system" resolves to light, so the button offers dark.
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeInTheDocument());
    await userEvent.click(nav().getByRole('button', { name: 'Settings' }));
    expect(within(screen.getByRole('group', { name: 'Theme' })).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('only ever stores the theme in localStorage', async () => {
    await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(Object.keys(window.localStorage)).toEqual([THEME_STORAGE_KEY]);
  });
});
