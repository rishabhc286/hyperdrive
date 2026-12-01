import { useState } from 'react';
import type { AgentApi } from '../../shared/agent';
import type { StorageApi } from '../../shared/storage';
import type { CacheApi } from '../../shared/cache';
import type { StreamingApi } from '../../shared/streaming';
import type { VirtualDriveApi } from '../../shared/vfs';
import { useAgentStatus } from './useAgentStatus';
import { BrandMark } from './BrandMark';
import { SECTIONS, SectionView, type SectionId } from './sections';
import { useConnectedAccounts, useConnection, useProviderAvailability } from './useStorage';

export interface ShellProps {
  readonly storage: StorageApi;
  readonly cache: CacheApi;
  readonly streaming: StreamingApi;
  readonly vfs: VirtualDriveApi;
  readonly agent: AgentApi;
  /** Test hook: connection status polling interval. */
  readonly pollIntervalMs?: number | undefined;
}

/** The application layout (Batch 14: no HyperDrive sign-in; accounts are connected directly). */
export function Shell({ storage, agent, cache, streaming, vfs, pollIntervalMs }: ShellProps) {
  const agentState = useAgentStatus(agent);
  const [active, setActive] = useState<SectionId>('overview');
  // Owned here so a pending connection keeps polling while the user switches sections.
  const accounts = useConnectedAccounts(storage);
  const connection = useConnection(storage, () => void accounts.reload(), pollIntervalMs);
  const availability = useProviderAvailability(storage);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <BrandMark />
          <span className="brand-name">HyperDrive</span>
        </div>
        <nav aria-label="Main">
          <ul className="nav-list">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  className="nav-item"
                  aria-current={active === section.id ? 'page' : undefined}
                  onClick={() => setActive(section.id)}
                >
                  {section.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <div className="main">
        <header className="topbar">
          <span className="badge badge-dev">Development build</span>
        </header>
        <main className="content" id="content">
          <SectionView
            section={active}
            onNavigate={setActive}
            storage={storage}
            cache={cache}
            streaming={streaming}
            vfs={vfs}
            agentStatus={agentState.status}
            agentRestarting={agentState.restarting}
            onRestartAgent={() => void agentState.restart()}
            accounts={accounts.state}
            onReloadAccounts={() => void accounts.reload()}
            connection={connection.flow}
            availability={availability}
            onConnect={(provider) => void connection.start(provider)}
            onCancelConnection={() => void connection.cancel()}
            onDismissConnection={connection.dismiss}
          />
        </main>
      </div>
    </div>
  );
}
