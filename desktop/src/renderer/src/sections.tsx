import type { AgentStatus } from '../../shared/agent';
import { AgentStatusCard, agentStateLabel } from './AgentStatusCard';
import type { StorageApi, StorageProvider } from '../../shared/storage';
import type { CacheApi } from '../../shared/cache';
import type { StreamingApi } from '../../shared/streaming';
import { StreamingMetrics, StreamingSettingsPanel } from './StreamingPanels';
import { CacheMetrics, CacheSettingsPanel } from './CachePanels';
import { RemoveAllAccountsCard } from './RemoveAllAccounts';
import type { VirtualDriveApi } from '../../shared/vfs';
import { VirtualDriveCard } from './VirtualDriveCard';
import { CloudAccounts } from './CloudAccounts';
import { FilesBrowser } from './FilesBrowser';
import { accountTitle } from './storage-format';
import type { AccountsState, ConnectionFlow } from './useStorage';

export const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'files', label: 'Files' },
  { id: 'accounts', label: 'Cloud Accounts' },
  { id: 'performance', label: 'Performance' },
  { id: 'settings', label: 'Settings' }
] as const;

export type SectionId = (typeof SECTIONS)[number]['id'];

interface SectionViewProps {
  readonly section: SectionId;
  readonly onNavigate: (section: SectionId) => void;
  readonly storage: StorageApi;
  readonly cache: CacheApi;
  readonly streaming: StreamingApi;
  readonly vfs: VirtualDriveApi;
  readonly accounts: AccountsState;
  readonly onReloadAccounts: () => void;
  readonly connection: ConnectionFlow;
  readonly availability: ReadonlyMap<StorageProvider, boolean> | null;
  readonly onConnect: (provider: StorageProvider) => void;
  readonly onCancelConnection: () => void;
  readonly onDismissConnection: () => void;
  readonly agentStatus: AgentStatus | null;
  readonly agentRestarting: boolean;
  readonly onRestartAgent: () => void;
}

export function SectionView(props: SectionViewProps) {
  switch (props.section) {
    case 'overview':
      return <Overview {...props} />;
    case 'files':
      return (
        <FilesBrowser
          storage={props.storage}
          accounts={props.accounts}
          onReloadAccounts={props.onReloadAccounts}
          onOpenAccounts={() => props.onNavigate('accounts')}
        />
      );
    case 'accounts':
      return (
        <CloudAccounts
          storage={props.storage}
          accounts={props.accounts}
          onReloadAccounts={props.onReloadAccounts}
          connection={props.connection}
          availability={props.availability}
          onConnect={props.onConnect}
          onCancelConnection={props.onCancelConnection}
          onDismissConnection={props.onDismissConnection}
        />
      );
    case 'performance':
      return <Performance cache={props.cache} streaming={props.streaming} />;
    case 'settings':
      return (
        <Settings
          agentStatus={props.agentStatus}
          cache={props.cache}
          streaming={props.streaming}
          storage={props.storage}
          onAccountsRemoved={props.onReloadAccounts}
        />
      );
  }
}

const NO_ACCOUNTS = 'No cloud accounts connected.';

function Overview({
  onNavigate,
  accounts,
  agentStatus,
  agentRestarting,
  onRestartAgent,
  vfs
}: SectionViewProps) {
  const connected = accounts.accounts;
  return (
    <section aria-labelledby="overview-title">
      <h1 id="overview-title">Overview</h1>
      <p className="muted">Everything runs on this PC: no HyperDrive account and no server.</p>
      <div className="cards">
        <article className="card" aria-labelledby="accounts-card-title">
          <h2 id="accounts-card-title">Cloud accounts</h2>
          {connected.length === 0 ? (
            <>
              <p className="empty-title">{accounts.status === 'loading' ? 'Loading…' : NO_ACCOUNTS}</p>
              <p className="muted">Connect Google Drive or Dropbox to browse it here (read-only).</p>
            </>
          ) : (
            <>
              <p>
                {connected.length} storage {connected.length === 1 ? 'account' : 'accounts'} connected (read-only).
              </p>
              <ul className="small">
                {connected.map((a) => (
                  <li key={a.id}>
                    {accountTitle(a)}
                    {a.status === 'NEEDS_RECONNECT' ? ' (needs reconnect)' : ''}
                  </li>
                ))}
              </ul>
            </>
          )}
          <button type="button" className="button button-secondary" onClick={() => onNavigate('accounts')}>
            View Cloud Accounts
          </button>
        </article>

        <AgentStatusCard status={agentStatus} restarting={agentRestarting} onRestart={onRestartAgent} />

        <VirtualDriveCard vfs={vfs} />
      </div>
    </section>
  );
}

function Performance({ cache, streaming }: { cache: CacheApi; streaming: StreamingApi }) {
  return (
    <section aria-labelledby="performance-title">
      <h1 id="performance-title">Performance</h1>
      <p className="muted small">
        Real counters from the local agent: the streaming memory buffer and the encrypted file cache. They count reads
        through the virtual drive and “Verify file read”, and reset when the agent restarts.
      </p>
      <StreamingMetrics streaming={streaming} />
      <CacheMetrics cache={cache} />
    </section>
  );
}

function Settings({
  agentStatus,
  cache,
  streaming,
  storage,
  onAccountsRemoved
}: {
  agentStatus: AgentStatus | null;
  cache: CacheApi;
  streaming: StreamingApi;
  storage: StorageApi;
  onAccountsRemoved: () => void;
}) {
  return (
    <section aria-labelledby="settings-title">
      <h1 id="settings-title">Settings</h1>
      <StreamingSettingsPanel streaming={streaming} />
      <CacheSettingsPanel cache={cache} />
      <RemoveAllAccountsCard storage={storage} onRemoved={onAccountsRemoved} />
      <h2 className="subheading">About this build</h2>
      <dl className="facts">
        <dt>Build</dt>
        <dd>Development build</dd>
        <dt>Sign-in</dt>
        <dd>Directly with Google Drive and Dropbox from this app (no HyperDrive server)</dd>
        <dt>Local agent</dt>
        <dd>
          {agentStateLabel(agentStatus)}
          {agentStatus?.state === 'ready' && agentStatus.agentVersion ? ` (version ${agentStatus.agentVersion})` : ''}
        </dd>
        <dt>Virtual drive</dt>
        <dd>Read-only, metadata only (manage it on Overview)</dd>
      </dl>
    </section>
  );
}
