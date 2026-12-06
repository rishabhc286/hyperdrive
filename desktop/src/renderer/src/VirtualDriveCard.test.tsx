import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMockVfs, VFS_READY } from '../../../test/mock-api';
import { READ_ONLY_NOTICE, type VirtualDriveApi, type VirtualDriveStatus } from '../../shared/vfs';
import { DriveStatusPill, useDriveStatus, VirtualDriveCard } from './VirtualDriveCard';

/** The card and the top-bar pill share one status subscription, like in the Shell. */
function Harness({ vfs }: { vfs: VirtualDriveApi }) {
  const drive = useDriveStatus(vfs);
  return (
    <>
      <DriveStatusPill status={drive.status} onOpen={() => undefined} />
      <VirtualDriveCard vfs={vfs} drive={drive} />
    </>
  );
}

const headline = () => screen.getByTestId('drive-headline');
const pill = () => screen.getByRole('button', { name: /^Drive status:/ });

describe('Drive card (Batch UI-1: Turn on / Turn off)', () => {
  it('off → on → off, and offers File Explorer only once the drive is confirmed on', async () => {
    const vfs = createMockVfs();
    render(<Harness vfs={vfs.api} />);
    await waitFor(() => expect(headline()).toHaveTextContent('Drive H: is off'));
    expect(screen.getByText('Turn it on to see your cloud files in File Explorer.')).toBeInTheDocument();
    expect(pill()).toHaveTextContent('Drive off');
    expect(screen.getByText(READ_ONLY_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /File Explorer/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Turn on drive H:' }));
    await waitFor(() => expect(headline()).toHaveTextContent('Drive H: is on'));
    expect(pill()).toHaveTextContent('H: is on');
    // Turned on here: “You're all set”, and focus moves to Open (the Turn on button is gone).
    expect(screen.getByText(/You’re all set! Your cloud files are in File Explorer at H:\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open H: in File Explorer' })).toHaveFocus());
    await userEvent.click(screen.getByRole('button', { name: 'Open H: in File Explorer' }));
    expect(vfs.api.openInExplorer).toHaveBeenCalledWith();

    await userEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(headline()).toHaveTextContent('Drive H: is off'));
  });

  it('shows turning on and turning off pushed by the main process, never a premature "on"', async () => {
    const vfs = createMockVfs();
    render(<Harness vfs={vfs.api} />);
    await waitFor(() => expect(headline()).toHaveTextContent('Drive H: is off'));
    vfs.emit({ ...VFS_READY, state: 'mounting', phase: 'volume-created' });
    await waitFor(() => expect(headline()).toHaveTextContent('Turning on drive H:…'));
    expect(screen.getByText('Creating the drive…')).toBeInTheDocument();
    expect(pill()).toHaveTextContent('Turning on H:…');
    expect(screen.queryByRole('button', { name: /File Explorer|Turn on/ })).not.toBeInTheDocument();

    vfs.emit({ ...VFS_READY, state: 'unmounting' });
    await waitFor(() => expect(headline()).toHaveTextContent('Turning off drive H:…'));
    expect(pill()).toHaveTextContent('Turning off H:…');
  });

  it('a failure says what happened and what to do; the code and time are behind "Show details"', async () => {
    const vfs = createMockVfs({ ...VFS_READY, state: 'failed', error: 'drive-letter-in-use' });
    render(<Harness vfs={vfs.api} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/already used by another drive\. Pick a different letter/);
    expect(alert).toHaveTextContent(/never replaces an existing drive/);
    expect(alert).not.toHaveTextContent('drive-letter-in-use');
    expect(pill()).toHaveTextContent('Drive problem');
    expect(screen.getByRole('button', { name: 'Turn on drive H:' })).toBeEnabled();

    const details = within(alert).getByRole('button', { name: 'Show details' });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(details);
    const facts = within(alert).getByLabelText('Problem details');
    expect(facts).toHaveTextContent('Codedrive-letter-in-use');
    expect(facts).toHaveTextContent(/Time\d/);
    expect(within(alert).getByRole('button', { name: 'Hide details' })).toHaveAttribute('aria-expanded', 'true');
  });

  it.each<[VirtualDriveStatus['error'] & string, RegExp]>([
    ['session-expired', /lost access to a cloud account\. Reconnect it on the Accounts screen/],
    ['backend-unreachable', /couldn’t reach a service it needs/],
    ['authorization-lost', /Turn it on again/],
    ['unknown', /Try turning it on again/]
  ])('old server-era code %s gets plain wording without "sign in" or "backend"', async (error, text) => {
    const vfs = createMockVfs({ ...VFS_READY, state: 'failed', error });
    render(<Harness vfs={vfs.api} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent(/sign in|backend|session/i);
  });

  it('explains a missing prerequisite (WinFsp) and offers no Turn on button', async () => {
    const vfs = createMockVfs({ ...VFS_READY, state: 'prerequisite-missing', prerequisite: 'winfsp-missing' });
    render(<Harness vfs={vfs.api} />);
    await waitFor(() => expect(headline()).toHaveTextContent('The drive can’t be turned on yet'));
    expect(screen.getByText(/WinFsp isn’t installed: run the HyperDrive installer again \(it installs WinFsp\) or install it from winfsp\.dev/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Turn on/ })).not.toBeInTheDocument();
    expect(pill()).toHaveTextContent('Drive problem');
  });

  it.each<[VirtualDriveStatus['state'], string]>([
    ['no-accounts', 'Connect an account first'],
    ['signed-out', 'HyperDrive is still starting…']
  ])('state %s has its own plain headline', async (state, text) => {
    const vfs = createMockVfs({ ...VFS_READY, state });
    render(<Harness vfs={vfs.api} />);
    await waitFor(() => expect(headline()).toHaveTextContent(text));
    expect(screen.queryByRole('button', { name: /Turn on/ })).not.toBeInTheDocument();
  });

  it('keeps the real counters behind "Show activity" and shows the last read problem plainly', async () => {
    const vfs = createMockVfs({
      ...VFS_READY,
      state: 'mounted',
      phase: 'mounted',
      activity: { openFiles: 2, reads: 17, bytesReturned: 5 * 1024 * 1024, providerBytes: 8 * 1024 * 1024, cacheBytes: 1024 * 1024, lastIssue: 'reconnect-needed' }
    });
    render(<Harness vfs={vfs.api} />);
    await waitFor(() => expect(headline()).toHaveTextContent('Drive H: is on'));
    expect(screen.getByText(/needs to be connected again/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Drive activity')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show activity' }));
    const facts = screen.getByLabelText('Drive activity');
    expect(facts).toHaveTextContent('Open files2');
    expect(facts).toHaveTextContent('Reads by the drive17');
    expect(facts).toHaveTextContent('Downloaded from the cloud8');
    expect(document.body.textContent).not.toMatch(/offline available|NTFS|guaranteed|video/i);
  });

  it('lets the user choose a drive letter while the drive is off (never C:)', async () => {
    const vfs = createMockVfs();
    render(<Harness vfs={vfs.api} />);
    await waitFor(() => expect(headline()).toHaveTextContent('Drive H: is off'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Drive letter' }), 'K');
    expect(vfs.api.setDriveLetter).toHaveBeenCalledWith({ letter: 'K' });
    await waitFor(() => expect(headline()).toHaveTextContent('Drive K: is off'));
    expect(screen.getByRole('button', { name: 'Turn on drive K:' })).toBeInTheDocument();
    expect(screen.getAllByRole('option').map((o) => o.textContent)).not.toContain('C:');
  });

  it('says so when File Explorer could not be opened', async () => {
    const vfs = createMockVfs({ ...VFS_READY, state: 'mounted', phase: 'mounted', activity: null });
    vfs.api.openInExplorer.mockResolvedValueOnce({ ok: false, error: 'unknown' });
    render(<Harness vfs={vfs.api} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open H: in File Explorer' }));
    expect(await screen.findByText(/File Explorer couldn’t be opened\. Open it yourself and go to H:/)).toBeInTheDocument();
  });
});
