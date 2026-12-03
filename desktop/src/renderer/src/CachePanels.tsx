import { useCallback, useEffect, useRef, useState } from 'react';
import type { CacheApi, CacheBudgetResult, CacheBypassReason, CacheDisabledReason, CacheError, CacheStatusView } from '../../shared/cache';
import { DEFAULT_CACHE_BUDGET, MAX_CACHE_BUDGET, MIN_CACHE_BUDGET } from '../../shared/cache';
import { ConfirmPanel } from './ConfirmPanel';
import { Problem } from './Problem';
import { SuccessNotice, useSuccessMessage } from './Toasts';
import { formatSize } from './storage-format';

const MIB = 1024 * 1024;

export const DISABLED_MESSAGES: Record<CacheDisabledReason, string> = {
  'key-unavailable': 'The cache is getting ready. Files open normally in the meantime.',
  'key-protection-unavailable':
    'Windows can’t protect the cache’s key on this PC, so HyperDrive doesn’t save file pieces. Files still open normally.',
  'disabled-by-budget': 'The cache is off. Files are downloaded each time you open them.',
  'low-disk': 'Your disk is nearly full, so new pieces aren’t saved. Files still open normally. Free up some space and the cache resumes by itself.',
  'folder-unavailable': 'The cache folder’s drive can’t be reached (unplugged?). Files still open, without the cache.',
  'agent-unavailable': 'HyperDrive’s background service isn’t running.',
  'signed-out': 'The cache is available once HyperDrive has finished starting.'
};

export const BYPASS_LABELS: Record<CacheBypassReason, string> = {
  provider_not_version_bound: 'Google Drive: reads can’t be pinned to a file version, so they’re never cached',
  version_unknown: 'No file version was known for the read',
  cache_key_unavailable: 'No cache key was available',
  cache_disabled: 'Cache turned off',
  cache_folder_unavailable: 'The cache folder’s drive couldn’t be reached'
};

const ERRORS: Record<CacheError, string> = {
  'agent-unavailable': 'HyperDrive’s background service isn’t running, so cache details aren’t available. Restart HyperDrive and try again.',
  'signed-out': 'The cache isn’t ready yet. Try again in a moment.',
  'invalid-request': 'That value isn’t valid.',
  'not-enough-disk':
    'There isn’t enough free space on that drive even for the smallest cache (256 MB). Free some space, choose another folder, or turn the cache off.',
  'folder-not-allowed':
    'That folder can’t hold the cache. Choose a folder on a local, fixed NTFS drive (not the HyperDrive drive, a network drive, a USB stick or a CD/DVD).',
  'folder-not-writable': 'HyperDrive can’t save files in that folder. Choose another one.',
  unknown: 'The cache details couldn’t be read. Try again.'
};

function useCacheStatus(cache: CacheApi) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'ready'; view: CacheStatusView } | { status: 'error'; error: CacheError }>({
    status: 'loading'
  });
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    const result = await cache.getStatus().catch(() => ({ ok: false as const, error: 'unknown' as const }));
    if (mine !== seq.current) return;
    setState(result.ok ? { status: 'ready', view: result.value } : { status: 'error', error: result.error });
  }, [cache]);
  useEffect(() => {
    let active = true;
    void cache.getStatus().then(
      (result) => {
        if (active) setState(result.ok ? { status: 'ready', view: result.value } : { status: 'error', error: result.error });
      },
      () => {
        if (active) setState({ status: 'error', error: 'unknown' });
      }
    );
    return () => {
      active = false;
    };
  }, [cache]);
  return { state, setState, reload: load };
}

/** The low-disk pause is shown as its own, highlighted state (Settings and Performance). */
export const LOW_DISK_STATUS = 'Cache paused: low disk space';

function CacheState({ view }: { view: CacheStatusView }) {
  if (view.disabledReason === 'low-disk') {
    return (
      <div data-testid="cache-state" className="notice notice-warn" role="status">
        <p>
          <strong>{LOW_DISK_STATUS}</strong>
          <span> — {DISABLED_MESSAGES['low-disk']}</span>
        </p>
      </div>
    );
  }
  return (
    <p data-testid="cache-state">
      Cache: {view.enabled ? 'On (encrypted)' : 'Off'}
      {view.disabledReason ? <span className="muted"> — {DISABLED_MESSAGES[view.disabledReason]}</span> : null}
    </p>
  );
}

/** Performance page: real, process-lifetime counters plus the persistent on-disk totals. */
export function CacheMetrics({ cache }: { cache: CacheApi }) {
  const { state, reload } = useCacheStatus(cache);
  if (state.status === 'loading') return <p className="muted">Loading cache status…</p>;
  if (state.status === 'error') {
    return (
      <Problem
        key={state.error}
        code={state.error}
        actions={
          <button type="button" className="button" onClick={() => void reload()}>
            Try again
          </button>
        }
      >
        {ERRORS[state.error]}
      </Problem>
    );
  }
  const v = state.view;
  const c = v.counters;
  const bypasses = Object.entries(v.bypasses) as [CacheBypassReason, number][];
  return (
    <article className="card" aria-labelledby="cache-metrics-title">
      <h2 id="cache-metrics-title">Local chunk cache</h2>
      <CacheState view={v} />
      <h3 className="subheading">On disk now</h3>
      <dl className="facts small" aria-label="On disk now">
        <dt>Size limit</dt>
        <dd>{v.budgetBytes === 0 ? 'Off' : formatSize(v.budgetBytes)}</dd>
        <dt>Encrypted chunks on disk</dt>
        <dd>
          {formatSize(v.encryptedBytesOnDisk)} in {v.entryCount.toLocaleString('en-US')} chunk file
          {v.entryCount === 1 ? '' : 's'} (ciphertext, including 32 bytes per chunk)
        </dd>
        <dt>Being written</dt>
        <dd>{formatSize(v.tempBytes)}</dd>
        {v.overBudgetBytes > 0 && (
          <>
            <dt>Over limit (in use)</dt>
            <dd>{formatSize(v.overBudgetBytes)}, removed as soon as those chunks are no longer being read</dd>
          </>
        )}
      </dl>
      <h3 className="subheading">Since the local agent started</h3>
      <dl className="facts small" aria-label="Since the local agent started">
        <dt>Chunk hits</dt>
        <dd>{c.hits.toLocaleString('en-US')}</dd>
        <dt>Chunk misses</dt>
        <dd>{c.misses.toLocaleString('en-US')}</dd>
        <dt>Fetched but not stored</dt>
        <dd>{c.notAdmitted.toLocaleString('en-US')}</dd>
        <dt>Evictions</dt>
        <dd>{c.evictions.toLocaleString('en-US')}</dd>
        <dt>Corrupt chunks rejected</dt>
        <dd>{c.corruptions.toLocaleString('en-US')}</dd>
        <dt>Bytes requested</dt>
        <dd>{c.bytesRequested.toLocaleString('en-US')}</dd>
        <dt>Bytes fetched from providers</dt>
        <dd>{c.providerBytesFetched.toLocaleString('en-US')}</dd>
        <dt>Bytes served from cache</dt>
        <dd>{c.bytesServedFromCache.toLocaleString('en-US')}</dd>
      </dl>
      {bypasses.length > 0 && (
        <>
          <h3 className="subheading">Reads that bypassed the cache</h3>
          <ul className="small" aria-label="Cache bypasses">
            {bypasses.map(([reason, count]) => (
              <li key={reason}>
                {BYPASS_LABELS[reason]}: {count.toLocaleString('en-US')}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small">
        Google Drive reads are never cached: Drive can’t serve a byte range pinned to one file version. Dropbox reads are
        cached only when Dropbox confirms the exact version that was read. Fetched bytes can exceed requested bytes because
        cached reads fetch whole 4 MiB chunks. Counters reset when the agent restarts.
      </p>
      <button type="button" className="button button-secondary button-small" onClick={() => void reload()}>
        Refresh
      </button>
    </article>
  );
}

const GIB = 1024 * MIB;

/** Size presets (GB here means GiB, like the rest of the app's sizes). */
export const CACHE_PRESETS: readonly { readonly label: string; readonly bytes: number }[] = [
  { label: 'Off', bytes: 0 },
  { label: '1 GB', bytes: GIB },
  { label: '5 GB (default)', bytes: DEFAULT_CACHE_BUDGET },
  { label: '20 GB', bytes: 20 * GIB },
  { label: '50 GB', bytes: 50 * GIB },
  { label: '100 GB', bytes: 100 * GIB }
];

/** Custom size in GB with up to two decimals ("0.25", "12", "1024"); null when malformed or zero. */
export function parseCustomGb(text: string): number | null {
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text.trim())) return null;
  const bytes = Math.round(Number(text) * 1024) * MIB;
  return bytes > 0 ? bytes : null;
}

export function clampMessage(result: CacheBudgetResult): string {
  const applied = formatSize(result.appliedBytes);
  switch (result.clamped) {
    case 'min':
      return `The smallest cache is ${formatSize(MIN_CACHE_BUDGET)}, so the limit was set to ${applied}.`;
    case 'max':
      return `The largest cache is ${formatSize(MAX_CACHE_BUDGET)}, so the limit was set to ${applied}.`;
    case 'disk':
      return `Only ${applied} fits on the cache drive (the cache’s current size plus the free space), so the limit was set to ${applied}.`;
    default:
      return result.appliedBytes === 0 ? 'Cache turned off. Files are downloaded each time you open them.' : `Cache limit set to ${applied}.`;
  }
}

type Confirming = 'clear' | 'folder' | 'default-folder' | null;

/** Settings: cache size limit (presets, custom, Off), folder, free space and Clear cache. */
export function CacheSettingsPanel({ cache }: { cache: CacheApi }) {
  const { state, setState } = useCacheStatus(cache);
  const [custom, setCustom] = useState('');
  const [message, setMessage] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const [success, reportSuccess] = useSuccessMessage();
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [busy, setBusy] = useState(false);
  /** Done messages go to a short toast; warnings stay here until the next action. */
  const say = (m: { kind: 'info' | 'warn'; text: string }) => {
    if (m.kind === 'info') {
      setMessage(null);
      reportSuccess(m.text);
    } else {
      reportSuccess(null);
      setMessage(m);
    }
  };

  if (state.status === 'loading') return <p className="muted">Loading cache settings…</p>;
  if (state.status === 'error') {
    return (
      <Problem key={state.error} code={state.error}>
        {ERRORS[state.error]}
      </Problem>
    );
  }
  const view = state.view;
  const locked = view.keyProtection === 'unavailable';
  const customBytes = parseCustomGb(custom);

  const refresh = async () => {
    const refreshed = await cache.getStatus().catch(() => null);
    if (refreshed?.ok) setState({ status: 'ready', view: refreshed.value });
  };

  const apply = async (bytes: number) => {
    if (busy) return;
    setBusy(true);
    const result = await cache.setBudget({ budgetBytes: bytes }).catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setBusy(false);
    if (!result.ok) {
      say({ kind: 'warn', text: ERRORS[result.error] });
      return;
    }
    setState({ status: 'ready', view: result.value.status });
    setCustom('');
    say({ kind: result.value.clamped ? 'warn' : 'info', text: clampMessage(result.value) });
  };

  const clear = async () => {
    if (busy) return;
    setBusy(true);
    const result = await cache.clear().catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setBusy(false);
    setConfirming(null);
    if (!result.ok) {
      say({ kind: 'warn', text: `The cache couldn’t be cleared. ${ERRORS[result.error]}` });
      return;
    }
    const { removed, failed } = result.value;
    say(
      failed > 0
        ? { kind: 'warn', text: `Removed ${removed} saved file piece(s); ${failed} couldn’t be deleted yet and will be retried.` }
        : { kind: 'info', text: `Cache cleared: removed ${removed} saved file piece(s).` }
    );
    await refresh();
  };

  const changeFolder = async (useDefault: boolean) => {
    if (busy) return;
    setBusy(true);
    const result = await cache.changeFolder({ useDefault }).catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setBusy(false);
    setConfirming(null);
    if (!result.ok) {
      say({ kind: 'warn', text: `The cache folder wasn’t changed. ${ERRORS[result.error]}` });
      return;
    }
    const r = result.value;
    if (!r.changed) {
      say({ kind: 'info', text: 'The cache folder wasn’t changed.' });
      return;
    }
    const parts = [`The cache now uses ${r.path}.`, `Removed ${r.removed} file(s) from the old folder.`];
    if (r.failed > 0) parts.push(`${r.failed} couldn’t be deleted; they hold only encrypted data.`);
    if (r.driveUnmounted) parts.push('The drive was turned off: turn it on again on Home.');
    say({ kind: r.failed > 0 ? 'warn' : 'info', text: parts.join(' ') });
    await refresh();
  };

  const presetSelected = (bytes: number) => view.budgetBytes === bytes;

  return (
    <article className="card" aria-labelledby="cache-settings-title">
      <h2 id="cache-settings-title">Cache</h2>
      <p className="muted small">
        Makes Dropbox files you opened before open faster: HyperDrive keeps pieces of them on this PC, encrypted. Google Drive
        files are never saved. The cache isn’t offline access: the account must still be connected. “Remove all accounts from
        this PC” deletes the cache and the key that encrypts it.
      </p>
      <CacheState view={view} />
      {view.budgetBytes > 0 && (
        <div className="usage-bar" aria-hidden="true">
          <span style={{ width: `${Math.min(100, (view.encryptedBytesOnDisk / view.budgetBytes) * 100).toFixed(1)}%` }} />
        </div>
      )}

      <dl className="facts small" aria-label="Cache usage">
        <dt>Used</dt>
        <dd data-testid="cache-usage">
          {formatSize(view.encryptedBytesOnDisk)} of {view.budgetBytes === 0 ? 'Off' : formatSize(view.budgetBytes)} used
          {view.overBudgetBytes > 0 ? ` (${formatSize(view.overBudgetBytes)} over while in use; removed when released)` : ''}
        </dd>
        <dt>Folder</dt>
        <dd data-testid="cache-folder">
          {view.folder.path || '—'}
          {view.folder.isDefault ? ' (default)' : ''}
        </dd>
        <dt>Free on that drive</dt>
        <dd data-testid="cache-disk">
          {view.disk
            ? `${formatSize(view.disk.freeBytes)} of ${formatSize(view.disk.totalBytes)}; the cache always leaves ${formatSize(view.disk.reserveBytes)} free`
            : 'Unknown (the folder’s drive can’t be reached)'}
        </dd>
      </dl>

      <fieldset className="fieldset" disabled={locked || busy}>
        <legend className="field-label">Cache size limit</legend>
        <div className="actions" role="group" aria-label="Cache size presets">
          {CACHE_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className={`button button-small ${presetSelected(p.bytes) ? '' : 'button-secondary'}`}
              aria-pressed={presetSelected(p.bytes)}
              onClick={() => void apply(p.bytes)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <label className="field-label" htmlFor="cache-custom">
          Custom size in GB (256 MB to 1 TB; if the drive can’t fit it, HyperDrive uses what fits)
        </label>
        <div className="actions">
          <input
            id="cache-custom"
            className="input"
            inputMode="decimal"
            placeholder="e.g. 12.5"
            value={custom}
            onChange={(e) => setCustom(e.target.value.trim())}
          />
          <button type="button" className="button button-small" disabled={customBytes === null} onClick={() => customBytes !== null && void apply(customBytes)}>
            Set
          </button>
        </div>
        {custom !== '' && customBytes === null && (
          <p className="field-error" role="alert">
            Enter a size in GB, for example 0.5 or 20 (up to two decimals). To turn the cache off, choose Off.
          </p>
        )}
      </fieldset>

      <div className="actions">
        <button type="button" className="button button-secondary button-small" disabled={busy || locked} onClick={() => setConfirming('clear')}>
          Clear cache…
        </button>
        <button type="button" className="button button-secondary button-small" disabled={busy || locked} onClick={() => setConfirming('folder')}>
          Change folder…
        </button>
        {!view.folder.isDefault && (
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={busy || locked}
            onClick={() => setConfirming('default-folder')}
          >
            Use default folder…
          </button>
        )}
      </div>

      {confirming === 'clear' && (
        <ConfirmPanel
          label="Confirm clearing the cache"
          title="Clear the cache?"
          removed={[`Saved file pieces on this PC (${formatSize(view.encryptedBytesOnDisk)})`]}
          notAffected={[
            'Your connected accounts',
            'Your files in Google Drive and Dropbox',
            'Files that are open: they keep working (a piece in use is deleted when its read finishes)'
          ]}
          note="Deleting doesn’t securely erase the disk, but what was saved there was encrypted."
          confirmLabel="Clear cache"
          busyLabel="Clearing…"
          cancelLabel="Keep cache"
          busy={busy}
          onConfirm={() => void clear()}
          onCancel={() => setConfirming(null)}
        />
      )}
      {(confirming === 'folder' || confirming === 'default-folder') && (
        <ConfirmPanel
          key={confirming}
          label="Confirm changing the cache folder"
          title={confirming === 'folder' ? 'Choose a new folder for the cache?' : 'Go back to the default cache folder?'}
          removed={[`The current cache (${formatSize(view.encryptedBytesOnDisk)}): it’s deleted, not moved`]}
          notAffected={['Your connected accounts', 'Your files in Google Drive and Dropbox']}
          note="The drive is turned off and HyperDrive’s background service restarts: turn the drive on again afterwards. Pick a folder on a local, fixed NTFS drive (not the HyperDrive drive, a network drive or a USB stick); the cache goes into a “HyperDrive cache” subfolder."
          confirmLabel={confirming === 'folder' ? 'Choose folder' : 'Use default folder'}
          busyLabel="Changing…"
          cancelLabel="Cancel"
          busy={busy}
          onConfirm={() => void changeFolder(confirming === 'default-folder')}
          onCancel={() => setConfirming(null)}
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
