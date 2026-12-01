import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMockApi } from '../../../test/mock-api';
import { App } from './App';

async function renderApp() {
  const mock = createMockApi();
  render(<App api={mock.api} />);
  await screen.findByRole('navigation', { name: 'Main' });
  return mock;
}

describe('app shell (Batch 14: no HyperDrive sign-in)', () => {
  it('opens straight into the shell: branding and the development build indicator, no sign-in or backend', async () => {
    await renderApp();
    expect(screen.getByText('HyperDrive')).toBeInTheDocument();
    expect(screen.getAllByText('Development build').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Backend/)).not.toBeInTheDocument();
    expect(screen.getByText(/no HyperDrive account and no server/)).toBeInTheDocument();
  });

  it('keeps the honest empty state and never implies Drive is connected', async () => {
    await renderApp();
    expect(await screen.findByText('No cloud accounts connected.')).toBeInTheDocument();
    expect(screen.queryByText(/mounted/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/drive connected/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+(\.\d+)?\s?(MB|GB|MiB|GiB)\/s/)).not.toBeInTheDocument();
  });

  it('explains instead of crashing when the desktop bridge is missing', () => {
    render(<App api={undefined} />);
    expect(screen.getByRole('heading', { name: 'HyperDrive can’t start' })).toBeInTheDocument();
  });
});

describe('sidebar navigation', () => {
  const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));

  it('lists the five sections and marks Overview as current', async () => {
    await renderApp();
    const labels = nav()
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(labels).toEqual(['Overview', 'Files', 'Cloud Accounts', 'Performance', 'Settings']);
    expect(nav().getByRole('button', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  });

  it.each([
    ['Files', 'No files to show.'],
    ['Cloud Accounts', 'No cloud accounts connected.'],
    ['Performance', 'Local chunk cache'],
    ['Settings', 'File cache']
  ])('switches to %s with its own content', async (label, text) => {
    await renderApp();
    await userEvent.click(nav().getByRole('button', { name: label }));

    expect(screen.getByRole('heading', { level: 1, name: label })).toBeInTheDocument();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(nav().getByRole('button', { name: label })).toHaveAttribute('aria-current', 'page');
    expect(nav().getByRole('button', { name: 'Overview' })).not.toHaveAttribute('aria-current');
  });

  it('is keyboard operable', async () => {
    await renderApp();
    const user = userEvent.setup();
    await user.tab();
    expect(nav().getByRole('button', { name: 'Overview' })).toHaveFocus();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 1, name: 'Files' })).toBeInTheDocument();
  });

  it('settings says sign-in is direct, with no HyperDrive server', async () => {
    await renderApp();
    await userEvent.click(nav().getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/Directly with Google Drive and Dropbox from this app/)).toBeInTheDocument();
    expect(screen.queryByText(/@/)).not.toBeInTheDocument();
  });
});

describe('cloud account connection buttons', () => {
  it('"Connect Google Drive" is available and explains the direct, on-this-PC sign-in', async () => {
    await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Cloud Accounts' }));
    expect(screen.getByRole('button', { name: 'Connect Google Drive' })).toBeEnabled();
    expect(screen.getByText(/your browser opens the provider’s own sign-in/)).toBeInTheDocument();
  });

  it('"Connect Dropbox" is available', async () => {
    await renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Cloud Accounts' }));
    expect(await screen.findByRole('button', { name: 'Connect Dropbox' })).toBeEnabled();
  });
});
