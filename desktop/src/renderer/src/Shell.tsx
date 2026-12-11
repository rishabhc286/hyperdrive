import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentApi } from '../../shared/agent';
import type { AppearanceApi } from '../../shared/appearance';
import type { DiagnosticsApi } from '../../shared/diagnostics';
import type { StorageApi } from '../../shared/storage';
import type { CacheApi } from '../../shared/cache';
import type { StreamingApi } from '../../shared/streaming';
import type { UpdatesApi } from '../../shared/updates';
import type { VirtualDriveApi } from '../../shared/vfs';
import { useAgentStatus } from './useAgentStatus';
import { Icon } from './icons';
import { BrandMark } from './BrandMark';
import { SECTIONS, SectionView, type SectionId } from './sections';
import { clickOrigin, useTheme, type ThemeChoice } from './theme';
import { ToastProvider } from './Toasts';
import { UpdateBanner, useUpdateStatus } from './Updates';
import { DriveStatusPill, useDriveStatus } from './VirtualDriveCard';
import { useConnectedAccounts, useConnection, useProviderAvailability } from './useStorage';

export interface ShellProps {
  readonly storage: StorageApi;
  readonly cache: CacheApi;
  readonly streaming: StreamingApi;
  readonly vfs: VirtualDriveApi;
  readonly agent: AgentApi;
  /** Batch UI-2: optional so a missing bridge part never breaks the screens. */
  readonly appearance?: AppearanceApi | undefined;
  /** Batch 17: support log and detailed logging; optional like appearance. */
  readonly diagnostics?: DiagnosticsApi | undefined;
  /** Batch 20: update check; optional like appearance. */
  readonly updates?: UpdatesApi | undefined;
  /** Test hook: connection status polling interval. */
  readonly pollIntervalMs?: number | undefined;
}

/** The application layout (Batch 14: no HyperDrive sign-in; Batch UI-1: Home/Accounts/Files/Settings, themes). */
export function Shell({ storage, agent, cache, streaming, vfs, appearance, diagnostics, updates, pollIntervalMs }: ShellProps) {
  const agentState = useAgentStatus(agent);
  const [active, setActive] = useState<SectionId>('home');
  // Owned here so a pending connection keeps polling while the user switches sections.
  const accounts = useConnectedAccounts(storage);
  const connection = useConnection(storage, () => void accounts.reload(), pollIntervalMs);
  const availability = useProviderAvailability(storage);
  // One subscription for the drive status: the sidebar pill and the Home card share it.
  const drive = useDriveStatus(vfs);
  const updateStatus = useUpdateStatus(updates);
  const theme = useTheme(
    useCallback((choice: ThemeChoice) => void appearance?.setTheme({ theme: choice }).catch(() => undefined), [appearance])
  );

  // After switching sections, move focus to the new page's heading (screen readers announce it).
  const contentRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const heading = contentRef.current?.querySelector('h1');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus();
    }
  }, [active]);

  const nextTheme = theme.resolved === 'dark' ? 'light' : 'dark';

  return (
    <ToastProvider>
      <div className="shell">
        <a
          className="skip-link"
          href="#content"
          onClick={(e) => {
            e.preventDefault();
            contentRef.current?.focus();
          }}
        >
          Skip to main content
        </a>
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
                    <Icon name={section.id} />
                    {section.label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <div className="sidebar-footer">
            {import.meta.env.DEV && <span className="badge badge-dev">Development build</span>}
            <div className="sidebar-status">
              <DriveStatusPill status={drive.status} onOpen={() => setActive('home')} />
              <button
                type="button"
                className="icon-button"
                aria-label={`Switch to ${nextTheme} theme`}
                title={`Switch to ${nextTheme} theme`}
                onClick={(e) => theme.select(nextTheme, clickOrigin(e))}
              >
                <Icon name={theme.resolved === 'dark' ? 'sun' : 'moon'} />
              </button>
            </div>
          </div>
        </aside>

        <div className="main">
          <main className="content" id="content" tabIndex={-1} ref={contentRef}>
            <UpdateBanner updates={updates} status={updateStatus} />
            <SectionView
              section={active}
              onNavigate={setActive}
              storage={storage}
              cache={cache}
              streaming={streaming}
              vfs={vfs}
              diagnostics={diagnostics}
              updates={updates}
              updateStatus={updateStatus}
              drive={drive}
              theme={theme}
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
    </ToastProvider>
  );
}
