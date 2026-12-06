import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMockDiagnostics } from '../../../test/mock-api';
import { DetailedLoggingCard, ReportProblemCard } from './SupportLog';

describe('Report a problem (Batch 17)', () => {
  it('copies the redacted log through main and says what was done', async () => {
    const diagnostics = createMockDiagnostics();
    render(<ReportProblemCard diagnostics={diagnostics} />);
    expect(screen.getByText(/Nothing is sent anywhere/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copy log for support' }));
    expect(diagnostics.copyLogForSupport).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('status')).toHaveTextContent('Copied (42 lines). Paste it into your message to support.');
  });

  it('explains what to do when copying or opening the folder fails, without technical details', async () => {
    const diagnostics = createMockDiagnostics();
    diagnostics.copyLogForSupport.mockResolvedValueOnce({ ok: false, error: 'log-unavailable' });
    diagnostics.openLogsFolder.mockResolvedValueOnce({ ok: false, error: 'log-unavailable' });
    render(<ReportProblemCard diagnostics={diagnostics} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy log for support' }));
    expect(await screen.findByText(/couldn’t be copied\. Use “Open logs folder”/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open logs folder' }));
    expect(await screen.findByText(/logs folder couldn’t be opened\. It is %APPDATA%\\HyperDrive\\logs/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('log-unavailable');
  });

  it('shows nothing when the bridge has no diagnostics', () => {
    const { container } = render(<ReportProblemCard diagnostics={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Detailed logging (Batch 17)', () => {
  it('saves the choice and says it applies after a restart', async () => {
    const diagnostics = createMockDiagnostics();
    render(<DetailedLoggingCard diagnostics={diagnostics} />);
    const box = await screen.findByRole('checkbox', { name: 'Write detailed information to the log' });
    await waitFor(() => expect(box).toBeEnabled());
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    expect(diagnostics.setDebugLogging).toHaveBeenCalledWith({ enabled: true });
    expect(await screen.findByText('Restart HyperDrive to apply this.')).toBeInTheDocument();
    expect(box).toBeChecked();
  });
});
