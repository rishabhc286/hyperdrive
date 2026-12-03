import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * Batch UI-1: the same confirmation for every destructive action. It lists what is removed from this PC
 * and what is not affected, takes focus when it opens (so keyboard and screen reader users land on it),
 * closes with Escape, and gives focus back to the button that opened it.
 */
export function ConfirmPanel({
  label,
  title,
  removed,
  notAffected,
  note,
  confirmLabel,
  busyLabel,
  cancelLabel,
  busy,
  onConfirm,
  onCancel
}: {
  /** Accessible name of the group, e.g. "Confirm clearing the cache". */
  readonly label: string;
  readonly title: string;
  readonly removed: readonly ReactNode[];
  readonly notAffected: readonly ReactNode[];
  readonly note?: ReactNode;
  readonly confirmLabel: string;
  readonly busyLabel: string;
  readonly cancelLabel: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const titleRef = useRef<HTMLParagraphElement>(null);
  const removedId = useId();
  const keptId = useId();

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleRef.current?.focus();
    return () => {
      // Back to the opener when it still exists (after a disconnect it may be gone).
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <div
      className="confirm"
      role="group"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <p className="confirm-title" tabIndex={-1} ref={titleRef}>
        {title}
      </p>
      <div className="confirm-lists">
        <div>
          <p className="confirm-list-title" id={removedId}>
            Removed from this PC
          </p>
          <ul className="small" aria-labelledby={removedId}>
            {removed.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
        <div>
          <p className="confirm-list-title" id={keptId}>
            Not affected
          </p>
          <ul className="small" aria-labelledby={keptId}>
            {notAffected.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
      {note && <p className="small muted">{note}</p>}
      <div className="actions">
        <button type="button" className="button button-danger" onClick={onConfirm} disabled={busy}>
          {busy ? busyLabel : confirmLabel}
        </button>
        <button type="button" className="button button-secondary" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
