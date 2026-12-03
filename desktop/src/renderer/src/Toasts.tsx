import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Short "done" messages (Batch UI-1): "Cache cleared…", "Dropbox was disconnected…". They appear in a
 * corner and fade after a few seconds. Warnings and problems never go here: they stay on the page
 * next to what they are about, until the user acts on them.
 *
 * Screen readers: one polite live region that is always in the page, so every message is read out.
 * A message stays while the pointer or keyboard focus is on it, and has its own Dismiss button.
 */

export type ShowToast = (text: string) => void;

const ToastContext = createContext<ShowToast | null>(null);

/** How long a message stays: long enough to read (about 6 s, plus a little per word). */
export function toastDuration(text: string): number {
  const words = text.trim().split(/\s+/).length;
  return Math.min(12_000, 5_000 + words * 150);
}

const MAX_TOASTS = 3;

interface Toast {
  readonly id: number;
  readonly text: string;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const next = useRef(0);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const show = useCallback<ShowToast>((text) => {
    const id = ++next.current;
    setToasts((list) => [...list.filter((t) => t.text !== text), { id, text }].slice(-MAX_TOASTS));
  }, []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite" aria-label="Messages">
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => onDismiss(toast.id), toastDuration(toast.text));
    return () => clearTimeout(timer);
  }, [held, toast, onDismiss]);

  return (
    <div
      className="toast"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="toast-icon" aria-hidden="true">
        ✓
      </span>
      <p className="toast-text">{toast.text}</p>
      <button type="button" className="toast-close" aria-label="Dismiss message" onClick={() => onDismiss(toast.id)}>
        ×
      </button>
    </div>
  );
}

/**
 * A success message: a toast inside the app, or (when a panel is shown on its own, without the app
 * around it) the panel's own inline notice. Returns [inline text to show, function to report a success].
 */
export function useSuccessMessage(): [string | null, (text: string | null) => void] {
  const toast = useContext(ToastContext);
  const [inline, setInline] = useState<string | null>(null);
  const report = useCallback(
    (text: string | null) => {
      if (text !== null && toast) {
        toast(text);
        setInline(null);
      } else {
        setInline(text);
      }
    },
    [toast]
  );
  return [inline, report];
}

/** The inline fallback for useSuccessMessage. */
export function SuccessNotice({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="notice notice-ok" role="status">
      {text}
    </div>
  );
}
