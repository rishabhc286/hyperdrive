import { useEffect, useState } from 'react';
import type { DiagnosticsApi, DiagnosticsStatus } from '../../shared/diagnostics';
import { Problem } from './Problem';

/**
 * Batch 17 (ADR 0013): the user hands the log to support themselves. HyperDrive uploads nothing; the
 * main process copies the redacted log to the clipboard, and the renderer never sees its text.
 */
export function ReportProblemCard({ diagnostics }: { diagnostics: DiagnosticsApi | undefined }) {
  const [message, setMessage] = useState<{ kind: 'done' | 'failed'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!diagnostics) return null;

  const copy = async () => {
    setBusy(true);
    setMessage(null);
    const result = await diagnostics.copyLogForSupport().catch(() => null);
    setBusy(false);
    setMessage(
      result?.ok
        ? { kind: 'done', text: `Copied (${result.value.lines} lines). Paste it into your message to support.` }
        : { kind: 'failed', text: 'The log couldn’t be copied. Use “Open logs folder” and attach hyperdrive.log instead.' }
    );
  };
  const open = async () => {
    setMessage(null);
    const result = await diagnostics.openLogsFolder().catch(() => null);
    if (!result?.ok) setMessage({ kind: 'failed', text: 'The logs folder couldn’t be opened. It is %APPDATA%\\HyperDrive\\logs.' });
  };

  return (
    <article className="card" aria-labelledby="report-problem-title">
      <h2 id="report-problem-title">Report a problem</h2>
      <p>
        HyperDrive keeps a log on this PC to help find problems. <strong>Copy log for support</strong> copies it with
        sign-in codes, tokens, email addresses, file and folder names and your Windows user name removed. Nothing is sent
        anywhere: you paste it where you want.
      </p>
      <div className="actions">
        <button type="button" className="button" disabled={busy} onClick={() => void copy()}>
          {busy ? 'Copying…' : 'Copy log for support'}
        </button>
        <button type="button" className="button button-secondary" onClick={() => void open()}>
          Open logs folder
        </button>
      </div>
      <p className="muted small">
        The log is in <code>%APPDATA%\HyperDrive\logs</code> and never grows past about 20 MB. Look it over before you
        share it. Never share passwords or codes from your browser.
      </p>
      {message?.kind === 'done' && (
        <p role="status" className="notice-ok">
          {message.text}
        </p>
      )}
      {message?.kind === 'failed' && <Problem role="status">{message.text}</Problem>}
    </article>
  );
}

/** Settings → Advanced: debug-level logging, applied at the next start. */
export function DetailedLoggingCard({ diagnostics }: { diagnostics: DiagnosticsApi | undefined }) {
  const [status, setStatus] = useState<DiagnosticsStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    diagnostics
      ?.getStatus()
      .then((s) => live && setStatus(s))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [diagnostics]);
  if (!diagnostics) return null;

  const change = async (enabled: boolean) => {
    setFailed(false);
    const saved = await diagnostics.setDebugLogging({ enabled }).catch(() => null);
    if (saved) setStatus(saved);
    else setFailed(true);
  };

  const pending = status !== null && status.debugLogging !== status.debugActive;
  return (
    <article className="card" aria-labelledby="detailed-logging-title">
      <h2 id="detailed-logging-title">Detailed logging</h2>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={status?.debugLogging === true}
          disabled={status === null}
          onChange={(e) => void change(e.target.checked)}
        />
        Write detailed information to the log
      </label>
      <p className="muted small">
        Only turn this on if support asks for it: the log fills up faster. It takes effect the next time HyperDrive starts.
      </p>
      {pending && (
        <p role="status" className="small">
          Restart HyperDrive to apply this.
        </p>
      )}
      {failed && <Problem role="status">The setting couldn’t be saved. Try again.</Problem>}
    </article>
  );
}
