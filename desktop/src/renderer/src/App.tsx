import type { HyperdriveApi } from '../../shared/api';
import { Shell } from './Shell';

export interface AppProps {
  /** Preload bridge. Injected so tests can supply a mock. */
  readonly api: HyperdriveApi | undefined;
  /** Test hook: storage connection polling interval. */
  readonly pollIntervalMs?: number | undefined;
}

/**
 * Root. Batch 14 (model C): there is no HyperDrive account or sign-in; the app opens straight into
 * the shell, where cloud accounts are connected directly.
 */
export function App({ api, pollIntervalMs }: AppProps) {
  if (!api) {
    return (
      <main className="auth-main">
        <section className="auth-card" aria-labelledby="no-bridge-title">
          <h1 id="no-bridge-title">HyperDrive can’t start</h1>
          <p>The desktop bridge is unavailable. Restart HyperDrive.</p>
        </section>
      </main>
    );
  }
  return (
    <Shell
      storage={api.storage}
      agent={api.agent}
      cache={api.cache}
      streaming={api.streaming}
      vfs={api.vfs}
      appearance={api.appearance}
      diagnostics={api.diagnostics}
      updates={api.updates}
      pollIntervalMs={pollIntervalMs}
    />
  );
}
