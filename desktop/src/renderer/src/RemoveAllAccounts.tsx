import { useState } from 'react';
import type { RemoveAllResult, StorageApi } from '../../shared/storage';

export function removeAllMessage(r: RemoveAllResult): { kind: 'info' | 'warn'; text: string } {
  const parts = [
    `Removed ${r.accountsRemoved} account${r.accountsRemoved === 1 ? '' : 's'} and ${r.cacheFilesRemoved} cached file piece${r.cacheFilesRemoved === 1 ? '' : 's'} from this PC.`
  ];
  const problems: string[] = [];
  if (r.accountFilesFailed > 0) problems.push(`${r.accountFilesFailed} account file(s) couldn’t be deleted`);
  if (r.cacheFilesFailed > 0) problems.push(`${r.cacheFilesFailed} cached file(s) couldn’t be deleted`);
  if (!r.agentReached) problems.push('the local agent wasn’t running, so cached files are deleted at its next start');
  if (!r.keysRemoved) problems.push('the cache key file couldn’t be deleted');
  if (!r.profileReset) problems.push('a new local profile couldn’t be created');
  if (problems.length > 0) {
    parts.push(`However: ${problems.join('; ')}. Without their keys, leftover cache files can’t be read.`);
  }
  return { kind: problems.length > 0 ? 'warn' : 'info', text: parts.join(' ') };
}

/**
 * Batch 15: "Remove all accounts from this PC" (replaces the old logout). Local only, confirmed first.
 */
export function RemoveAllAccountsCard({ storage, onRemoved }: { storage: StorageApi; onRemoved: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    const result = await storage.removeAllAccounts().catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setBusy(false);
    setConfirming(false);
    setMessage(result.ok ? removeAllMessage(result.value) : { kind: 'warn', text: 'Removing the accounts didn’t finish. Try again.' });
    onRemoved();
  };

  return (
    <article className="card" aria-labelledby="remove-all-title">
      <h2 id="remove-all-title">Remove all accounts from this PC</h2>
      <p className="muted small">
        Removes every connected Google Drive and Dropbox account from HyperDrive on this PC: their stored sign-in tokens,
        the mounted drive, every cached file piece and the key that encrypts the cache. Settings like the drive letter
        and cache size stay. Your files in the cloud aren’t touched.
      </p>
      {!confirming && (
        <button type="button" className="button button-danger button-small" disabled={busy} onClick={() => setConfirming(true)}>
          Remove all accounts…
        </button>
      )}
      {confirming && (
        <div className="confirm" role="group" aria-label="Confirm removing all accounts">
          <p className="small">
            Remove all accounts and delete the cache on this PC? The drive is unmounted now. HyperDrive’s access isn’t
            revoked at Google or Dropbox: to do that, remove HyperDrive at myaccount.google.com/permissions and in
            Dropbox’s Settings → Connected apps.
          </p>
          <div className="actions">
            <button type="button" className="button button-small button-danger" disabled={busy} onClick={() => void remove()}>
              {busy ? 'Removing…' : 'Remove all accounts'}
            </button>
            <button type="button" className="button button-secondary button-small" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {message && (
        <div className={`notice ${message.kind === 'warn' ? 'notice-warn' : 'notice-info'}`} role={message.kind === 'warn' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}
    </article>
  );
}
