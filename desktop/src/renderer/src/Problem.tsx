import { useId, useState, type ReactNode } from 'react';

/**
 * Batch UI-1: one pattern for every problem message. The main text says what happened and what to do
 * next, in plain words. "Show details" reveals only HyperDrive's own short code and the time it was
 * shown: never tokens, provider answers, file names or paths.
 */
/** Only short identifiers are ever shown as a code; anything else (free text, token-like values) is dropped. */
export function safeCode(code: string | null | undefined): string | null {
  return code && /^[a-z][a-z0-9_-]{0,47}$/i.test(code) && !/^(ya29|sl)[._]/i.test(code) ? code : null;
}

export function Problem({
  children,
  code: rawCode,
  role = 'alert',
  tone = 'warn',
  actions
}: {
  readonly children: ReactNode;
  /** HyperDrive's own error code (e.g. "drive-letter-in-use"); omitted = no details. */
  readonly code?: string | null | undefined;
  readonly role?: 'alert' | 'status';
  readonly tone?: 'warn' | 'bad';
  readonly actions?: ReactNode;
}) {
  const code = safeCode(rawCode);
  const [open, setOpen] = useState(false);
  // The time this message first appeared (a new code remounts the component via its key).
  const [shownAt] = useState(() => new Date());
  const detailsId = useId();
  return (
    <div className={`notice notice-${tone}`} role={role}>
      <p>{children}</p>
      {(actions || code) && (
        <div className="actions">
          {actions}
          {code && (
            <button
              type="button"
              className="link-button small"
              aria-expanded={open}
              aria-controls={detailsId}
              onClick={() => setOpen((o) => !o)}
            >
              {open ? 'Hide details' : 'Show details'}
            </button>
          )}
        </div>
      )}
      {code && open && (
        <dl className="facts small details" id={detailsId} aria-label="Problem details">
          <dt>Code</dt>
          <dd>
            <code>{code}</code>
          </dd>
          <dt>Time</dt>
          <dd>{shownAt.toLocaleTimeString()}</dd>
        </dl>
      )}
    </div>
  );
}
