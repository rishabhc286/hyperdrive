import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMockApi, ONBOARDED_USER, status } from '../../../test/mock-api';
import { DEFAULT_STREAMING_SETTINGS } from '../../shared/streaming';
import { App } from './App';

const MIB = 1024 * 1024;

async function open(section: 'Performance' | 'Settings') {
  const mock = createMockApi(status('signed-in', { user: ONBOARDED_USER }));
  render(<App api={mock.api} />);
  await userEvent.click(await screen.findByRole('button', { name: section }));
  return mock;
}

describe('Streaming settings and counters (Batch 10.5)', () => {
  it('saves validated limits and has an off switch', async () => {
    const mock = await open('Settings');
    const card = await screen.findByRole('article', { name: 'Streaming' });
    const save = within(card).getByRole('button', { name: 'Save streaming settings' });
    expect(save).toBeDisabled();
    const ahead = within(card).getByLabelText(/Read ahead/);
    await userEvent.clear(ahead);
    await userEvent.type(ahead, '40'); // more than half of 64 MiB
    expect(within(card).getByRole('alert')).toHaveTextContent(/half of the per-file memory/);
    expect(save).toBeDisabled();
    await userEvent.clear(ahead);
    await userEvent.type(ahead, '8');
    await userEvent.click(within(card).getByLabelText('Use the streaming buffer and read-ahead'));
    await userEvent.click(save);
    expect(mock.streaming.setSettings).toHaveBeenCalledWith({ ...DEFAULT_STREAMING_SETTINGS, enabled: false, readAheadBytes: 8 * MIB });
    expect(await within(card).findByRole('status')).toHaveTextContent('Streaming turned off.');
    expect(card).toHaveTextContent(/isn’t secure memory/);
  });

  it('shows honest buffer counters on Performance', async () => {
    await open('Performance');
    const card = await screen.findByRole('article', { name: 'Streaming buffer' });
    for (const label of ['Answered from memory', 'Fetched ahead', 'Fetched ahead but not used', 'Memory in use now']) {
      expect(card).toHaveTextContent(label);
    }
    expect(card).toHaveTextContent(/reset|start again from zero/);
  });
});
