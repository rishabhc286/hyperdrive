import { useCallback, useEffect, useState } from 'react';
import type { StreamingApi, StreamingError, StreamingStatusView } from '../../shared/streaming';
import { DEFAULT_STREAMING_SETTINGS, isValidStreamingSettings, STREAMING_BOUNDS } from '../../shared/streaming';
import { formatSize } from './storage-format';

const MIB = 1024 * 1024;

const ERRORS: Record<StreamingError, string> = {
  'invalid-request': 'Those values are outside the allowed ranges.',
  'agent-unavailable': 'The local HyperDrive agent isn’t running.',
  unknown: 'Something went wrong. Try again.'
};

type State = { status: 'loading' } | { status: 'ready'; view: StreamingStatusView } | { status: 'error'; error: StreamingError };

function useStreamingStatus(streaming: StreamingApi) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const load = useCallback(async () => {
    const result = await streaming.getStatus().catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setState(result.ok ? { status: 'ready', view: result.value } : { status: 'error', error: result.error });
  }, [streaming]);
  useEffect(() => {
    let active = true;
    void streaming.getStatus().then(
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
  }, [streaming]);
  return { state, setState, load };
}

/** Performance: what the memory buffer and read-ahead did (agent lifetime counters). */
export function StreamingMetrics({ streaming }: { streaming: StreamingApi }) {
  const { state, load } = useStreamingStatus(streaming);
  if (state.status !== 'ready') return null;
  const { settings, counters } = state.view;
  return (
    <article className="card" aria-labelledby="streaming-metrics-title">
      <h2 id="streaming-metrics-title">Streaming buffer</h2>
      <p className="muted small">
        {settings.enabled
          ? 'On: recently read parts of open files are kept in memory, and files read in order are fetched a little ahead.'
          : 'Off: every read goes to the cloud provider (or the encrypted cache) as it happens.'}
      </p>
      {counters ? (
        <dl className="facts">
          <dt>Read through the drive</dt>
          <dd>{formatSize(counters.bytesRequested)}</dd>
          <dt>Answered from memory</dt>
          <dd>{formatSize(counters.bytesFromBuffer)}</dd>
          <dt>Fetched ahead</dt>
          <dd>{formatSize(counters.readAheadBytesFetched)}</dd>
          <dt>Fetched ahead but not used</dt>
          <dd>{formatSize(counters.readAheadBytesWasted)}</dd>
          <dt>Memory in use now</dt>
          <dd>{formatSize(counters.bytesHeld)}</dd>
          <dt>Read-ahead pauses (provider limits)</dt>
          <dd>{counters.readAheadBackoffs}</dd>
          <dt>Video ends fetched at open</dt>
          <dd>{formatSize(counters.tailPrefetchBytes)}</dd>
          <dt>Video ends fetched but not used</dt>
          <dd>{formatSize(counters.tailPrefetchBytesWasted)}</dd>
        </dl>
      ) : (
        <p className="muted small">The local agent isn’t running, so there are no counters.</p>
      )}
      <p className="muted small">Counters start again from zero when the local agent restarts.</p>
      <div className="actions">
        <button type="button" className="button button-secondary button-small" onClick={() => void load()}>
          Refresh
        </button>
      </div>
    </article>
  );
}

function mibField(value: string): number {
  return /^\d{1,5}$/.test(value) ? Number(value) * MIB : NaN;
}

/** Settings: streaming on/off and its memory limits, validated against the agent's bounds. */
export function StreamingSettingsPanel({ streaming }: { streaming: StreamingApi }) {
  const { state, setState } = useStreamingStatus(streaming);
  const [draft, setDraft] = useState<{ enabled: boolean; perFile: string; total: string; ahead: string; tail: boolean } | null>(null);
  const [message, setMessage] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (state.status === 'loading') return <p className="muted">Loading streaming settings…</p>;
  if (state.status === 'error') {
    return (
      <div className="notice notice-warn" role="alert">
        {ERRORS[state.error]}
      </div>
    );
  }
  const saved = state.view.settings;
  const form = draft ?? {
    enabled: saved.enabled,
    perFile: String(saved.bufferBytesPerHandle / MIB),
    total: String(saved.bufferBytesTotal / MIB),
    ahead: String(saved.readAheadBytes / MIB),
    tail: saved.tailPrefetch
  };
  const candidate = {
    enabled: form.enabled,
    bufferBytesPerHandle: mibField(form.perFile),
    bufferBytesTotal: mibField(form.total),
    readAheadBytes: mibField(form.ahead),
    tailPrefetch: form.tail
  };
  const valid = isValidStreamingSettings(candidate);
  const b = STREAMING_BOUNDS;

  const save = async (next: typeof candidate) => {
    if (!isValidStreamingSettings(next) || busy) return;
    setBusy(true);
    const result = await streaming.setSettings(next).catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setBusy(false);
    if (result.ok) {
      setState({ status: 'ready', view: result.value });
      setDraft(null);
      setMessage({ kind: 'info', text: next.enabled ? 'Streaming settings saved.' : 'Streaming turned off.' });
    } else {
      setMessage({ kind: 'warn', text: ERRORS[result.error] });
    }
  };

  return (
    <article className="card" aria-labelledby="streaming-settings-title">
      <h2 id="streaming-settings-title">Streaming</h2>
      <p className="muted small">
        While a file is open, HyperDrive can keep parts of it in memory and, when the file is being read in order (like a video
        playing), fetch a little ahead. Nothing extra is written to disk, and nothing is fetched ahead for files read out of
        order. This memory is released when the file is closed, the drive is unmounted, you sign out or disconnect an account.
        It isn’t secure memory: Windows may page it to disk like any program memory.
      </p>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => setDraft({ ...form, enabled: e.target.checked })}
        />{' '}
        Use the streaming buffer and read-ahead
      </label>
      <label className="field-label" htmlFor="streaming-per-file">
        Memory per open file (MiB, {b.perHandle.min / MIB} – {b.perHandle.max / MIB})
      </label>
      <input id="streaming-per-file" className="input" inputMode="numeric" value={form.perFile} onChange={(e) => setDraft({ ...form, perFile: e.target.value.trim() })} />
      <label className="field-label" htmlFor="streaming-total">
        Memory for all open files (MiB, {b.total.min / MIB} – {b.total.max / MIB})
      </label>
      <input id="streaming-total" className="input" inputMode="numeric" value={form.total} onChange={(e) => setDraft({ ...form, total: e.target.value.trim() })} />
      <label className="field-label" htmlFor="streaming-ahead">
        Read ahead (MiB, 0 – {b.readAhead.max / MIB}, at most half the per-file memory; 0 = memory only)
      </label>
      <input id="streaming-ahead" className="input" inputMode="numeric" value={form.ahead} onChange={(e) => setDraft({ ...form, ahead: e.target.value.trim() })} />
      <label className="checkbox">
        <input type="checkbox" checked={form.tail} onChange={(e) => setDraft({ ...form, tail: e.target.checked })} /> Fetch the end
        of a video when it’s opened (MP4, M4V, MOV; at most 1 MiB on Google Drive, one 4 MiB piece on Dropbox; helps videos whose
        index is stored at the end)
      </label>
      {!valid && (
        <p className="field-error" role="alert">
          Use whole MiB within the ranges shown; per-file memory can’t exceed the total, and read-ahead can’t exceed half of the
          per-file memory.
        </p>
      )}
      <div className="actions">
        <button type="button" className="button button-small" disabled={!valid || busy || draft === null} onClick={() => void save(candidate)}>
          Save streaming settings
        </button>
        <button
          type="button"
          className="button button-secondary button-small"
          disabled={busy}
          onClick={() => void save({ ...DEFAULT_STREAMING_SETTINGS })}
        >
          Restore defaults ({formatSize(DEFAULT_STREAMING_SETTINGS.bufferBytesPerHandle)} per file, read ahead{' '}
          {formatSize(DEFAULT_STREAMING_SETTINGS.readAheadBytes)})
        </button>
      </div>
      {message && (
        <p className={message.kind === 'warn' ? 'field-error' : 'muted small'} role="status">
          {message.text}
        </p>
      )}
    </article>
  );
}
