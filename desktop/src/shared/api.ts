/**
 * The only API exposed to the renderer through the context bridge. Types only (no runtime imports),
 * so it can be used in every context. Batch 14 (model C): no HyperDrive sign-in and no backend;
 * cloud accounts are connected straight from the app (see `storage`).
 */
import type { AgentApi } from './agent';
import type { AppearanceApi } from './appearance';
import type { CacheApi } from './cache';
import type { DiagnosticsApi } from './diagnostics';
import type { VirtualDriveApi } from './vfs';
import type { StreamingApi } from './streaming';
import type { StorageApi } from './storage';
import type { UpdatesApi } from './updates';

export interface HyperdriveApi {
  readonly storage: StorageApi;
  readonly agent: AgentApi;
  readonly cache: CacheApi;
  readonly vfs: VirtualDriveApi;
  readonly streaming: StreamingApi;
  /** Batch UI-2: theme for the title bar and window background. */
  readonly appearance: AppearanceApi;
  /** Batch 17: detailed-logging setting, copy the redacted log, open the logs folder. */
  readonly diagnostics: DiagnosticsApi;
  /** Batch 20: tells the user about newer versions; never downloads or installs. */
  readonly updates: UpdatesApi;
}
