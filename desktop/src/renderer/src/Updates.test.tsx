import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMockApi, createMockUpdates } from '../../../test/mock-api';
import type { UpdateStatus } from '../../shared/updates';
import { App } from './App';

async function open(initial: Partial<UpdateStatus>) {
  const updates = createMockUpdates(initial);
  render(<App api={{ ...createMockApi().api, updates: updates.api }} />);
  await screen.findByRole('button', { name: 'Settings' });
  return updates;
}

describe('update banner (Batch 20)', () => {
  it('appears when main finds a newer version, opens the pages, and can be put away for that version', async () => {
    const updates = await open({});
    expect(screen.queryByText(/is available/)).not.toBeInTheDocument();
    act(() => void updates.emit({ state: 'available', latestVersion: '0.2.0', hasReleaseNotes: true }));
    expect(screen.getByText('HyperDrive 0.2.0 is available.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open download page' }));
    await userEvent.click(screen.getByRole('button', { name: 'What’s new' }));
    expect(updates.api.openDownloadPage).toHaveBeenCalledTimes(1);
    expect(updates.api.openReleaseNotes).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText(/is available/)).not.toBeInTheDocument();
    act(() => void updates.emit({ latestVersion: '0.3.0' }));
    expect(screen.getByText('HyperDrive 0.3.0 is available.')).toBeInTheDocument();
  });

  it('warns about an unsupported version without blocking, and cannot be put away', async () => {
    await open({ state: 'unsupported', latestVersion: '0.2.0' });
    expect(await screen.findByText(/0\.1\.1 is no longer supported and may stop working\. Install 0\.2\.0/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'What’s new' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accounts' })).toBeEnabled();
  });

  it('says where to go when the browser can’t be opened', async () => {
    const updates = await open({ state: 'available', latestVersion: '0.2.0' });
    updates.api.openDownloadPage.mockResolvedValueOnce(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Open download page' }));
    expect(await screen.findByText(/couldn’t be opened\. In your browser, go to github\.com/)).toBeInTheDocument();
  });

  it('a failed automatic check stays silent', async () => {
    await open({ lastCheckFailed: true });
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByText('You have HyperDrive 0.1.1.')).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t check/)).not.toBeInTheDocument();
  });
});

describe('Settings → Updates', () => {
  it('checks on request and shows the result', async () => {
    const updates = await open({});
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(updates.api.checkNow).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('HyperDrive is up to date.')).toBeInTheDocument();
  });

  it('says so when a requested check fails', async () => {
    const updates = await open({});
    updates.api.checkNow.mockImplementationOnce(() => Promise.resolve(updates.emit({ lastCheckFailed: true })));
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(await screen.findByText(/couldn’t check for updates/)).toBeInTheDocument();
  });

  it('turns automatic checks off', async () => {
    const updates = await open({});
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const box = await screen.findByRole('checkbox', { name: 'Check for updates automatically' });
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(updates.api.setEnabled).toHaveBeenCalledWith({ enabled: false });
    expect(box).not.toBeChecked();
  });
});
