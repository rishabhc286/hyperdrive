import type { VirtualDriveState } from '../../shared/vfs';

/**
 * Batch UI-2: "Turn on the drive when HyperDrive starts" (a setting, off by default). At most one
 * automatic turn-on per app start, and only while nothing else has happened to the drive:
 * - it waits until the drive can be turned on (agent ready, accounts loaded): state "ready";
 * - it gives up when the user turns the drive on or off themselves, when the drive failed or needs
 *   something (WinFsp missing), or after a time limit (nothing happens later by surprise);
 * - a failure is shown on Home like any other, and is not retried.
 */
export interface AutoStartDeps {
  readonly enabled: () => Promise<boolean>;
  readonly state: () => Promise<VirtualDriveState>;
  readonly mount: () => Promise<unknown>;
  readonly now: () => number;
}

/** How long after the app starts the drive may still be turned on automatically. */
export const AUTO_START_WINDOW_MS = 120_000;

/** States that mean "not yet": the agent or the account list is still starting. */
const WAITING: readonly VirtualDriveState[] = ['no-accounts', 'signed-out', 'prerequisite-missing'];

export class DriveAutoStart {
  private finished = false;
  private checking = false;
  private recheck = false;
  private readonly deadline: number;

  constructor(private readonly deps: AutoStartDeps) {
    this.deadline = deps.now() + AUTO_START_WINDOW_MS;
  }

  /** The user acted on the drive (turned it on or off, changed the letter): never auto-start after that. */
  cancel(): void {
    this.finished = true;
  }

  get done(): boolean {
    return this.finished;
  }

  /** Call whenever the drive's situation may have changed (agent ready, accounts loaded). */
  async check(): Promise<void> {
    if (this.finished) return;
    if (this.checking) {
      this.recheck = true;
      return;
    }
    this.checking = true;
    try {
      do {
        this.recheck = false;
        await this.checkOnce();
      } while (this.recheck && !this.finished);
    } finally {
      this.checking = false;
    }
  }

  private async checkOnce(): Promise<void> {
    if (this.finished) return;
    if (this.deps.now() > this.deadline || !(await this.deps.enabled().catch(() => false))) {
      this.finished = true;
      return;
    }
    if (this.finished) return; // cancelled while reading the setting
    const state = await this.deps.state().catch(() => null);
    if (this.finished || state === null) return;
    if (state === 'ready') {
      this.finished = true;
      await this.deps.mount().catch(() => undefined);
      return;
    }
    // "prerequisite-missing" also covers "agent not running yet": keep waiting until the deadline.
    if (!WAITING.includes(state)) this.finished = true; // mounted, mounting, unmounting, failed
  }
}
