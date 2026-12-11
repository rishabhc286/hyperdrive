import { useEffect, useState } from 'react';
import type { UpdatesApi, UpdateStatus } from '../../shared/updates';
import { Problem } from './Problem';

/** One subscription, shared by the banner and Settings → Updates. Null until main has answered. */
export function useUpdateStatus(updates: UpdatesApi | undefined): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    if (!updates) return;
    let live = true;
    let pushed = false;
    const unsubscribe = updates.onChange((next) => {
      pushed = true;
      setStatus(next);
    });
    updates
      .getStatus()
      .then((first) => live && !pushed && setStatus(first))
      .catch(() => undefined);
    return () => {
      live = false;
      unsubscribe();
    };
  }, [updates]);
  return status;
}

function UpdateButtons({ updates, status, onFailed }: { updates: UpdatesApi; status: UpdateStatus; onFailed: () => void }) {
  const open = (page: () => Promise<boolean>) => {
    void page()
      .catch(() => false)
      .then((opened) => {
        if (!opened) onFailed();
      });
  };
  return (
    <>
      <button type="button" className="button button-small" onClick={() => open(updates.openDownloadPage)}>
        Open download page
      </button>
      {status.hasReleaseNotes && (
        <button type="button" className="link-button small" onClick={() => open(updates.openReleaseNotes)}>
          What’s new
        </button>
      )}
    </>
  );
}

const OPEN_FAILED = 'The page couldn’t be opened. In your browser, go to github.com/rishabhc286/hyperdrive/releases.';

/** On every screen. "Not now" hides one version until HyperDrive restarts; the support warning stays. */
export function UpdateBanner({ updates, status }: { updates: UpdatesApi | undefined; status: UpdateStatus | null }) {
  const [hidden, setHidden] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (!updates || !status?.latestVersion) return null;
  const unsupported = status.state === 'unsupported';
  if (!unsupported && (status.state !== 'available' || hidden === status.latestVersion)) return null;

  return (
    <div className={`notice update-banner ${unsupported ? 'notice-warn' : 'notice-info'}`} role="status">
      <p>
        {unsupported
          ? `HyperDrive ${status.currentVersion} is no longer supported and may stop working. Install ${status.latestVersion}.`
          : `HyperDrive ${status.latestVersion} is available.`}
      </p>
      {failed && <p className="small">{OPEN_FAILED}</p>}
      <div className="actions">
        <UpdateButtons updates={updates} status={status} onFailed={() => setFailed(true)} />
        {!unsupported && (
          <button type="button" className="link-button small" onClick={() => setHidden(status.latestVersion)}>
            Not now
          </button>
        )}
      </div>
    </div>
  );
}

function resultText(status: UpdateStatus): string | null {
  if (status.checking) return 'Checking…';
  switch (status.state) {
    case 'up-to-date':
      return 'HyperDrive is up to date.';
    case 'available':
      return `HyperDrive ${status.latestVersion} is available.`;
    case 'unsupported':
      return `This version is no longer supported. Install HyperDrive ${status.latestVersion}.`;
    case 'unknown':
      return null;
  }
}

/** Settings → Updates (Batch 20). */
export function UpdatesCard({ updates, status }: { updates: UpdatesApi | undefined; status: UpdateStatus | null }) {
  // A failed automatic check stays silent; a check the user asked for doesn't.
  const [asked, setAsked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!updates || !status) return null;

  const check = async () => {
    setProblem(null);
    setAsked(true);
    await updates.checkNow().catch(() => setProblem('The check didn’t work. Try again later.'));
  };
  const change = async (enabled: boolean) => {
    setProblem(null);
    await updates.setEnabled({ enabled }).catch(() => setProblem('The setting couldn’t be saved. Try again.'));
  };

  const failed = asked && !status.checking && status.lastCheckFailed;
  const text = failed ? null : resultText(status);
  return (
    <article className="card" aria-labelledby="updates-title">
      <h2 id="updates-title">Updates</h2>
      <p>You have HyperDrive {status.currentVersion}.</p>
      {text && <p role="status">{text}</p>}
      {failed && (
        <Problem role="status">HyperDrive couldn’t check for updates. Check your internet connection and try again.</Problem>
      )}
      {problem && <Problem role="status">{problem}</Problem>}
      <div className="actions updates-actions">
        <button type="button" className="button button-secondary" disabled={status.checking} onClick={() => void check()}>
          Check now
        </button>
        {(status.state === 'available' || status.state === 'unsupported') && (
          <UpdateButtons updates={updates} status={status} onFailed={() => setProblem(OPEN_FAILED)} />
        )}
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={status.enabled} onChange={(e) => void change(e.target.checked)} />
        Check for updates automatically
      </label>
      <p className="muted small">
        Once a day, HyperDrive asks GitHub for the newest version number. It sends nothing about you or your files, and never
        installs anything by itself.
      </p>
    </article>
  );
}
