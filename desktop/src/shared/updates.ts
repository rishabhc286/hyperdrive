/**
 * Update check (Batch 20, ADR 0012): HyperDrive only tells the user that a newer version exists and
 * opens the download page in their browser. Nothing is downloaded or installed automatically.
 */
export type UpdateState =
  /** Not checked yet in this run. */
  | 'unknown'
  | 'up-to-date'
  | 'available'
  /** Older than the minimum supported version: warn, never block (owner decision 2026-12-01). */
  | 'unsupported';

export interface UpdateStatus {
  readonly currentVersion: string;
  /** "Check for updates automatically" (default on). */
  readonly enabled: boolean;
  readonly state: UpdateState;
  readonly latestVersion: string | null;
  /** True when there is a trusted release-notes page to open. */
  readonly hasReleaseNotes: boolean;
  readonly checking: boolean;
  /** The last check didn't work (offline, no release yet, unreadable answer). */
  readonly lastCheckFailed: boolean;
}

export interface UpdatesApi {
  getStatus(): Promise<UpdateStatus>;
  checkNow(): Promise<UpdateStatus>;
  setEnabled(input: { enabled: boolean }): Promise<UpdateStatus>;
  /** Main opens its own, already checked address; the renderer supplies nothing. */
  openDownloadPage(): Promise<boolean>;
  openReleaseNotes(): Promise<boolean>;
  onChange(listener: (status: UpdateStatus) => void): () => void;
}

export const UpdatesIpcChannel = {
  getStatus: 'hyperdrive:updates:get-status',
  checkNow: 'hyperdrive:updates:check-now',
  setEnabled: 'hyperdrive:updates:set-enabled',
  openDownloadPage: 'hyperdrive:updates:open-download-page',
  openReleaseNotes: 'hyperdrive:updates:open-release-notes',
  changed: 'hyperdrive:updates:changed'
} as const;
