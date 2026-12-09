import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMockApi } from '../../../test/mock-api';
import { DEFAULT_STREAMING_SETTINGS } from '../../shared/streaming';
import { App } from './App';

const MIB = 1024 * 1024;

/** Batch UI-1: streaming settings and counters live under Settings → Advanced. */
async function openAdvanced() {
  const mock = createMockApi();
  render(<App api={mock.api} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  await userEvent.click(screen.getByRole('button', { name: 'Advanced (for troubleshooting)' }));
  return mock;
}

describe('Streaming settings and counters (Batch 10.5)', () => {
  it('saves validated limits and has an off switch', async () => {
    const mock = await openAdvanced();
    const card = await screen.findByRole('article', { name: 'Streaming' });
    const save = within(card).getByRole('button', { name: 'Save streaming settings' });
    expect(save).toBeDisabled();
    const perFile = within(card).getByLabelText(/Memory per open file/);
    await userEvent.clear(perFile);
    await userEvent.type(perFile, '64');
    const ahead = within(card).getByLabelText(/Read ahead/);
    await userEvent.clear(ahead);
    await userEvent.type(ahead, '40'); // more than half of 64 MiB
    expect(within(card).getByRole('alert')).toHaveTextContent(/half of the per-file memory/);
    expect(save).toBeDisabled();
    await userEvent.clear(ahead);
    await userEvent.type(ahead, '8');
    await userEvent.click(within(card).getByLabelText('Use the streaming buffer and read-ahead'));
    await userEvent.click(save);
    expect(mock.streaming.setSettings).toHaveBeenCalledWith({ ...DEFAULT_STREAMING_SETTINGS, enabled: false, bufferBytesPerHandle: 64 * MIB, readAheadBytes: 8 * MIB });
    expect(await within(card).findByRole('status')).toHaveTextContent('Streaming turned off.');
    expect(card).toHaveTextContent(/isn’t secure memory/);
  });

  it('shows honest buffer counters on Performance', async () => {
    await openAdvanced();
    const card = await screen.findByRole('article', { name: 'Streaming buffer' });
    for (const label of ['Answered from memory', 'Fetched ahead', 'Fetched ahead but not used', 'Memory in use now']) {
      expect(card).toHaveTextContent(label);
    }
    expect(card).toHaveTextContent(/reset|start again from zero/);
  });
});
