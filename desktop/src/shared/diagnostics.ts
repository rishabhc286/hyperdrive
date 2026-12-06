/**
 * Diagnostics (Batch 17, ADR 0013): one local, rotating, redacted log file and a way for the user to
 * hand it to support themselves. Nothing is uploaded. The renderer never receives log text or paths:
 * main copies the redacted log to the clipboard and opens the folder itself.
 */
export interface DiagnosticsStatus {
  /** Detailed (debug) logging for the next start of HyperDrive. */
  readonly debugLogging: boolean;
  /** Whether debug logging is active in this run (the setting applies at the next start). */
  readonly debugActive: boolean;
}

export type DiagnosticsError = 'log-unavailable' | 'unknown';

export type DiagnosticsResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: DiagnosticsError };

export interface DiagnosticsApi {
  getStatus(): Promise<DiagnosticsStatus>;
  setDebugLogging(input: { enabled: boolean }): Promise<DiagnosticsStatus>;
  /** Copies the redacted log to the clipboard; returns how many lines were copied. */
  copyLogForSupport(): Promise<DiagnosticsResult<{ lines: number }>>;
  openLogsFolder(): Promise<DiagnosticsResult<null>>;
}

export const DiagnosticsIpcChannel = {
  getStatus: 'hyperdrive:diagnostics:get-status',
  setDebugLogging: 'hyperdrive:diagnostics:set-debug-logging',
  copyLog: 'hyperdrive:diagnostics:copy-log',
  openLogsFolder: 'hyperdrive:diagnostics:open-logs-folder'
} as const;
