import { useState } from 'react';
import type { RemoveAllResult, StorageApi } from '../../shared/storage';
import { ConfirmPanel } from './ConfirmPanel';
import { Problem } from './Problem';
import { SuccessNotice, useSuccessMessage } from './Toasts';

export function removeAllMessage(r: RemoveAllResult): { kind: 'info' | 'warn'; text: string } {
  const parts = [
    `Removed ${r.accountsRemoved} account${r.accountsRemoved === 1 ? '' : 's'} and ${r.cacheFilesRemoved} cached file piece${r.cacheFilesRemoved === 1 ? '' : 's'} from this PC.`
  ];
  const problems: string[] = [];
  if (r.accountFilesFailed > 0) problems.push(`${r.accountFilesFailed} account file(s) couldn’t be deleted`);
  if (r.cacheFilesFailed > 0) problems.push(`${r.cacheFilesFailed} cached file(s) couldn’t be deleted`);
  if (!r.agentReached) problems.push('HyperDrive’s background service (the local agent) wasn’t running, so cached files are deleted at its next start');
  if (!r.keysRemoved) problems.push('the cache key file couldn’t be deleted');
  if (!r.profileReset) problems.push('a new local profile couldn’t be created');
  if (problems.length > 0) {
    parts.push(`However: ${problems.join('; ')}. Without their keys, leftover cache files can’t be read.`);
  }
  return { kind: problems.length > 0 ? 'warn' : 'info', text: parts.join(' ') };
}

/**
 * Batch 15: "Remove all accounts from this PC" (replaces the old logout). Local only, confirmed first.
 * Batch UI-1: the same two-list confirmation as the other destructive actions.
 */
export function RemoveAllAccountsCard({ storage, onRemoved }: { storage: StorageApi; onRemoved: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const [success, reportSuccess] = useSuccessMessage();

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    const result = await storage.removeAllAccounts().catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setBusy(false);
    setConfirming(false);
    const outcome = result.ok ? removeAllMessage(result.value) : { kind: 'warn' as const, text: 'Removing the accounts didn’t finish. Try again.' };
    if (outcome.kind === 'info') {
      setMessage(null);
      reportSuccess(outcome.text);
    } else {
      reportSuccess(null);
      setMessage(outcome);
    }
    onRemoved();
  };

  return (
    <article className="card" aria-labelledby="remove-all-title">
      <h2 id="remove-all-title">Remove all accounts from this PC</h2>
      <p className="muted small">
        Use this before you give away this PC, or to start fresh. Your files in the cloud aren’t touched.
      </p>
      <button
        type="button"
        className="button button-danger-quiet"
        disabled={busy}
        onClick={() => {
          setMessage(null);
          reportSuccess(null);
          setConfirming(true);
        }}
      >
        Remove all accounts…
      </button>
      {confirming && (
        <ConfirmPanel
          label="Confirm removing all accounts"
          title="Remove all accounts and delete the cache on this PC?"
          removed={[
            'Every connected Google Drive and Dropbox account and its saved access',
            'The whole cache and the key that encrypts it',
            'The drive is turned off'
          ]}
          notAffected={['Your files in Google Drive and Dropbox', 'Your settings (drive letter, cache size, theme)']}
          note="HyperDrive’s access isn’t revoked at Google or Dropbox: they still list HyperDrive as allowed. To remove it there, open myaccount.google.com/permissions and Dropbox’s Settings → Connected apps."
          confirmLabel="Remove all accounts"
          busyLabel="Removing…"
          cancelLabel="Cancel"
          busy={busy}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      )}
      {message &&
        (message.kind === 'warn' ? (
          <Problem>{message.text}</Problem>
        ) : (
          <div className="notice notice-ok" role="status">
            {message.text}
          </div>
        ))}
      <SuccessNotice text={success} />
    </article>
  );
}
