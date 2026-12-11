import { useCallback, useEffect, useRef, useState } from 'react';
import type { VirtualDriveActivity, VirtualDriveApi, VirtualDriveError, VirtualDriveReadIssue, VirtualDriveStatus } from '../../shared/vfs';
import { READ_ONLY_NOTICE } from '../../shared/vfs';
import type { StorageProvider } from '../../shared/storage';
import { DriveMap } from './DriveMap';
import { Problem } from './Problem';
import { formatSize } from './storage-format';

const LETTERS = 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/** Batch UI-1: plain wording, each with the next step. "Background service" = the local agent. */
export const PREREQUISITE_MESSAGES: Record<NonNullable<VirtualDriveStatus['prerequisite']>, string> = {
  'unsupported-platform': 'The drive works on 64-bit Windows only.',
  'winfsp-missing':
    'HyperDrive needs WinFsp, a free Windows component, to create the drive. WinFsp isn’t installed: run the HyperDrive installer again (it installs WinFsp) or install it from winfsp.dev, then restart HyperDrive.',
  'vfs-missing': 'The drive program is missing from this copy of HyperDrive. Reinstall HyperDrive (developers: build it with vfs\\build.cmd).',
  'agent-unavailable': 'HyperDrive’s background service isn’t running. Restart HyperDrive, or restart the service under Settings → Advanced.'
};

export const ERROR_MESSAGES: Record<VirtualDriveError, string> = {
  'drive-letter-in-use':
    'That drive letter is already used by another drive. Pick a different letter and turn the drive on again. HyperDrive never replaces an existing drive.',
  'invalid-drive-letter': 'Pick a drive letter from D to Z.',
  'startup-timeout': 'The drive took too long to start, so HyperDrive stopped it. Try again.',
  'invalid-handshake': 'The drive program answered in an unexpected way, so HyperDrive stopped it. Try again, or restart HyperDrive if it keeps happening.',
  'vfs-exited': 'The drive program stopped unexpectedly. Turn the drive on again.',
  'authorization-lost':
    'The drive lost its link to HyperDrive’s background service (for example after the service restarted), so it was turned off. Turn it on again.',
  'agent-unavailable': 'HyperDrive’s background service isn’t running, so the drive is off. Restart HyperDrive, or restart the service under Settings → Advanced.',
  'backend-unreachable': 'HyperDrive couldn’t reach a service it needs. Check your internet connection and try again.',
  'session-expired': 'HyperDrive lost access to a cloud account. Reconnect it on the Accounts screen, then turn the drive on again.',
  'mount-failed': 'Windows didn’t accept the drive. Check that WinFsp is installed, then try again.',
  'winfsp-runtime-missing':
    'Part of WinFsp is missing. Run the HyperDrive installer again (it installs WinFsp) or reinstall WinFsp from winfsp.dev, then restart HyperDrive.',
  'winfsp-driver-unavailable':
    'Windows didn’t let WinFsp create the drive. Restart Windows and try again. On a work or school PC, drivers may be blocked: ask your administrator to allow WinFsp. Your files in the cloud aren’t affected.',
  unknown: 'Something went wrong with the drive. Try turning it on again.'
};

export const READ_ISSUE_MESSAGES: Record<VirtualDriveReadIssue, string> = {
  'reconnect-needed': 'A cloud account needs to be connected again before its files can be opened. Reconnect it on the Accounts screen.',
  'content-permission-missing': 'HyperDrive isn’t allowed to open files from one of your accounts. Reconnect it on the Accounts screen and allow file access.',
  'session-expired': 'HyperDrive lost access to a cloud account, so a file couldn’t be opened. Reconnect it on the Accounts screen.',
  network: 'A file couldn’t be opened because the cloud service didn’t respond. Check your internet connection and try again.',
  timeout: 'Opening a file took too long and was stopped. Try again.',
  'rate-limited': 'The cloud service is busy and asked HyperDrive to slow down. Wait a moment and try again.',
  'file-changed': 'A file changed in the cloud while it was open. Close it and open it again.',
  'unsupported-file': 'A file can’t be opened through the drive (for example, its size or version isn’t known).',
  'not-found': 'A file no longer exists in the cloud.',
  other: 'A file couldn’t be opened through the drive. Try again.'
};

/**
 * Drive status from the main process, subscribed once (Shell) and shared by the top-bar pill and the
 * drive card. Shows only states the main process confirmed.
 */
export function useDriveStatus(vfs: VirtualDriveApi) {
  const [status, setStatus] = useState<VirtualDriveStatus | null>(null);

  const refresh = useCallback(() => {
    void vfs.getStatus().then(setStatus).catch(() => setStatus(null));
  }, [vfs]);

  useEffect(() => {
    refresh();
    return vfs.onChange(setStatus);
  }, [vfs, refresh]);

  // While on, refresh the background service's counters now and then (display only).
  const mounted = status?.state === 'mounted';
  useEffect(() => {
    if (!mounted) return undefined;
    const timer = setInterval(refresh, 5_000);
    return () => clearInterval(timer);
  }, [mounted, refresh]);

  return { status, setStatus };
}

export type DriveStatusState = ReturnType<typeof useDriveStatus>;

function Activity({ activity }: { activity: VirtualDriveActivity }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {activity.lastIssue && (
        <Problem key={activity.lastIssue} role="status" code={activity.lastIssue}>
          {READ_ISSUE_MESSAGES[activity.lastIssue]}
        </Problem>
      )}
      <button
        type="button"
        className="link-button small"
        aria-expanded={open}
        aria-controls="drive-activity"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? 'Hide activity' : 'Show activity'}
      </button>
      {open && (
        <div id="drive-activity">
          <dl className="facts small" aria-label="Drive activity">
            <dt>Open files</dt>
            <dd>{activity.openFiles}</dd>
            <dt>Reads by the drive</dt>
            <dd>{activity.reads}</dd>
            <dt>Returned to Windows</dt>
            <dd>{formatSize(activity.bytesReturned)}</dd>
            <dt>Downloaded from the cloud</dt>
            <dd>{formatSize(activity.providerBytes)}</dd>
            <dt>From the local encrypted cache</dt>
            <dd>{formatSize(activity.cacheBytes)}</dd>
          </dl>
          <p className="muted small">
            Counted since HyperDrive’s background service started. Windows may answer repeated reads from its own memory without
            asking the drive.
          </p>
        </div>
      )}
    </>
  );
}

function headline(s: VirtualDriveStatus): string {
  switch (s.state) {
    case 'prerequisite-missing':
      return 'The drive can’t be turned on yet';
    case 'signed-out':
      return 'HyperDrive is still starting…';
    case 'no-accounts':
      return 'Connect an account first';
    case 'ready':
    case 'failed':
      return `Drive ${s.driveLetter}: is off`;
    case 'mounting':
      return `Turning on drive ${s.driveLetter}:…`;
    case 'mounted':
      return `Drive ${s.driveLetter}: is on`;
    case 'unmounting':
      return `Turning off drive ${s.driveLetter}:…`;
  }
}

const PHASES: Record<NonNullable<VirtualDriveStatus['phase']>, string> = {
  'process-started': 'Starting the drive program',
  'agent-authenticated': 'Connecting to the background service',
  'volume-created': 'Creating the drive',
  mounted: 'Almost done'
};

/** Top-bar pill: the drive's state on every screen. Clicking it opens Home. */
export function DriveStatusPill({ status, onOpen }: { status: VirtualDriveStatus | null; onOpen: () => void }) {
  let tone = 'off';
  let text = 'Drive off';
  if (status?.state === 'mounted') {
    tone = 'on';
    text = `${status.driveLetter}: is on`;
  } else if (status?.state === 'mounting' || status?.state === 'unmounting') {
    tone = 'busy';
    text = status.state === 'mounting' ? `Turning on ${status.driveLetter}:…` : `Turning off ${status.driveLetter}:…`;
  } else if (status?.state === 'failed' || status?.state === 'prerequisite-missing') {
    tone = 'problem';
    text = 'Drive problem';
  }
  return (
    <button type="button" className={`pill pill-${tone}`} onClick={onOpen} aria-label={`Drive status: ${text}. Open Home`}>
      <span className="pill-dot" aria-hidden="true" />
      <span aria-live="polite">{text}</span>
    </button>
  );
}

/**
 * Drive card (Batch 8/9; Batch UI-1 wording "Turn on / Turn off").
 * `nextStep`: right after the first account was connected, the card is marked as the next step.
 * After the user turns the drive on here, the card says "You're all set" and keyboard focus moves to
 * "Open H: in File Explorer" (the "Turn on" button the user pressed is gone by then).
 */
export function VirtualDriveCard({
  vfs,
  drive,
  nextStep = false,
  providers = []
}: {
  vfs: VirtualDriveApi;
  drive: DriveStatusState;
  nextStep?: boolean;
  /** Connected providers, for the picture only. */
  providers?: readonly StorageProvider[];
}) {
  const { status, setStatus } = drive;
  const [busy, setBusy] = useState(false);
  const [openError, setOpenError] = useState(false);
  const [turnedOnHere, setTurnedOnHere] = useState(false);
  const openButton = useRef<HTMLButtonElement>(null);
  const allSet = turnedOnHere && status?.state === 'mounted';

  useEffect(() => {
    if (allSet) openButton.current?.focus();
  }, [allSet]);

  const run = async (action: () => Promise<VirtualDriveStatus>) => {
    setBusy(true);
    setOpenError(false);
    try {
      setStatus(await action());
    } finally {
      setBusy(false);
    }
  };

  const changeLetter = async (letter: string) => {
    const result = await vfs.setDriveLetter({ letter });
    if (result.ok) setStatus(result.value);
  };

  const open = async () => {
    const result = await vfs.openInExplorer();
    setOpenError(!result.ok);
  };

  const canTurnOn = status?.state === 'ready' || status?.state === 'failed';

  const tone = status?.state === 'mounted' ? 'on' : status?.state === 'mounting' || status?.state === 'unmounting' ? 'busy' : 'off';

  return (
    <article className={`card drive-card${nextStep && status?.state === 'ready' ? ' card-next' : ''}`} aria-labelledby="drive-card-title">
      <div className={`drive-hero drive-hero-${tone}`}>
        <div className="drive-hero-text">
          <h2 id="drive-card-title">
            Drive
            {nextStep && status?.state === 'ready' && <span className="badge badge-next">Next step</span>}
          </h2>
          {!status ? (
            <p className="muted" role="status">
              Checking the drive…
            </p>
          ) : (
            <>
              <p className="hero-title" data-testid="drive-headline">
                <span className={`state-dot state-${status.state}`} aria-hidden="true" />
                {headline(status)}
              </p>
              {status.state === 'mounted' &&
                (allSet ? (
                  <p className="all-set" role="status">
                    You’re all set! Your cloud files are in File Explorer at {status.driveLetter}:. You can also find{' '}
                    {status.driveLetter}: under “This PC”.
                  </p>
                ) : (
                  <p>Your cloud files are in File Explorer at {status.driveLetter}:.</p>
                ))}
              {status.state === 'ready' && <p>Turn it on to see your cloud files in File Explorer.</p>}
              {status.state === 'no-accounts' && <p className="muted">Then you can turn on the drive.</p>}
              {status.state === 'prerequisite-missing' && status.prerequisite && (
                <Problem key={status.prerequisite} code={status.prerequisite} role="status">
                  {PREREQUISITE_MESSAGES[status.prerequisite]}
                </Problem>
              )}
              {status.state === 'failed' && status.error && (
                <Problem key={status.error} code={status.error}>
                  {ERROR_MESSAGES[status.error]}
                </Problem>
              )}
              {status.state === 'mounting' && status.phase && (
                <p className="muted small" role="status">
                  {PHASES[status.phase]}…
                </p>
              )}
              <div className="actions">
                {canTurnOn && (
                  <button
                    type="button"
                    className="button button-large"
                    onClick={() => {
                      setTurnedOnHere(true);
                      void run(() => vfs.mount());
                    }}
                    disabled={busy}
                  >
                    Turn on drive {status.driveLetter}:
                  </button>
                )}
                {status.state === 'mounted' && (
                  <>
                    <button type="button" className="button button-large" ref={openButton} onClick={() => void open()}>
                      Open {status.driveLetter}: in File Explorer
                    </button>
                    <button
                      type="button"
                      className="button button-secondary"
                      onClick={() => {
                        setTurnedOnHere(false);
                        void run(() => vfs.unmount());
                      }}
                      disabled={busy}
                    >
                      Turn off
                    </button>
                  </>
                )}
              </div>
              {openError && (
                <Problem role="status" code="explorer-not-opened">
                  File Explorer couldn’t be opened. Open it yourself and go to {status.driveLetter}:.
                </Problem>
              )}
            </>
          )}
        </div>
        {status && <DriveMap providers={providers} letter={status.driveLetter} tone={tone} />}
      </div>
      {status && (
        <div className="drive-foot">
          {canTurnOn && (
            <p className="field-inline">
              <label className="small" htmlFor="drive-letter">
                Drive letter
              </label>
              <select
                id="drive-letter"
                className="input select-small"
                value={status.driveLetter}
                onChange={(e) => void changeLetter(e.target.value)}
                disabled={busy}
              >
                {LETTERS.map((l) => (
                  <option key={l} value={l}>
                    {l}:
                  </option>
                ))}
              </select>
            </p>
          )}
          <p className="muted small">{READ_ONLY_NOTICE}</p>
          {status.state === 'mounted' && status.activity && <Activity activity={status.activity} />}
        </div>
      )}
    </article>
  );
}
