import { useEffect, useState } from 'react';
import type { AgentStatus } from '../../shared/agent';
import { AgentStatusCard, agentStateLabel } from './AgentStatusCard';
import type { StorageApi, StorageProvider } from '../../shared/storage';
import type { CacheApi } from '../../shared/cache';
import type { StreamingApi } from '../../shared/streaming';
import { StreamingMetrics, StreamingSettingsPanel } from './StreamingPanels';
import { CacheMetrics, CacheSettingsPanel } from './CachePanels';
import { RemoveAllAccountsCard } from './RemoveAllAccounts';
import type { VirtualDriveApi } from '../../shared/vfs';
import { VirtualDriveCard, type DriveStatusState } from './VirtualDriveCard';
import { accountChip, CloudAccounts, connectionBusy, ConnectButtons, ConnectionNotice, PROVIDERS } from './CloudAccounts';
import { FilesBrowser } from './FilesBrowser';
import { DriveMap } from './DriveMap';
import { Problem } from './Problem';
import { Help } from './Help';
import { DetailedLoggingCard } from './SupportLog';
import type { DiagnosticsApi } from '../../shared/diagnostics';
import type { UpdatesApi, UpdateStatus } from '../../shared/updates';
import { UpdatesCard } from './Updates';
import { ProviderIcon } from './ProviderIcon';
import { accountLabel, providerName } from './storage-format';
import { clickOrigin, type ThemeChoice } from './theme';
import type { AccountsState, ConnectionFlow } from './useStorage';

/** Batch UI-1: sections for everyday use plus Help; developer tools live under Settings → Advanced. */
export const SECTIONS = [
  { id: 'home', label: 'Home' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'files', label: 'Files' },
  { id: 'settings', label: 'Settings' },
  { id: 'help', label: 'Help' }
] as const;

export type SectionId = (typeof SECTIONS)[number]['id'];

export interface ThemeControl {
  readonly choice: ThemeChoice;
  readonly select: (choice: ThemeChoice, origin?: { x: number; y: number }) => void;
}

interface SectionViewProps {
  readonly section: SectionId;
  readonly onNavigate: (section: SectionId) => void;
  readonly storage: StorageApi;
  readonly cache: CacheApi;
  readonly streaming: StreamingApi;
  readonly vfs: VirtualDriveApi;
  readonly diagnostics?: DiagnosticsApi | undefined;
  readonly updates?: UpdatesApi | undefined;
  readonly updateStatus: UpdateStatus | null;
  readonly drive: DriveStatusState;
  readonly theme: ThemeControl;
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
    case 'home':
      return <Home {...props} />;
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
    case 'settings':
      return <Settings {...props} />;
    case 'help':
      return <Help onNavigate={props.onNavigate} diagnostics={props.diagnostics} />;
  }
}

/** First run: three numbered steps. Afterwards: the drive first, then the accounts at a glance. */
function Home(props: SectionViewProps) {
  const { accounts, drive, vfs, onNavigate, onConnect, connection } = props;
  const connected = accounts.accounts;
  const busy = connectionBusy(connection);
  const notice = (
    <ConnectionNotice
      connection={connection}
      onCancelConnection={props.onCancelConnection}
      onDismissConnection={props.onDismissConnection}
      onConnect={onConnect}
      nextStep="Next: turn on the drive below."
    />
  );

  if (connected.length === 0) {
    return (
      <section aria-labelledby="home-title">
        <div className="drive-hero drive-hero-on welcome">
          <div className="drive-hero-text">
            <h1 id="home-title">Welcome to HyperDrive</h1>
            <p className="lead">See your Google Drive and Dropbox files as one drive in File Explorer.</p>
            <p className="muted">Read-only: HyperDrive never changes or deletes your cloud files. Everything runs on this PC.</p>
          </div>
          <DriveMap providers={PROVIDERS} letter={drive.status?.driveLetter ?? 'H'} tone="on" />
        </div>
        {notice}
        {accounts.status === 'loading' ? (
          <p className="muted" role="status">
            Loading your accounts…
          </p>
        ) : (
          <ol className="steps" aria-label="Getting started">
            <li className="step step-current">
              <p className="step-title">Connect an account</p>
              <p className="muted small">Your browser opens the provider’s own sign-in page.</p>
              <ConnectButtons availability={props.availability} onConnect={onConnect} busy={busy} />
            </li>
            <li className="step">
              <p className="step-title">Turn on the drive</p>
              <p className="muted small">Available after step 1.</p>
            </li>
            <li className="step">
              <p className="step-title">Open it in File Explorer</p>
              <p className="muted small">Your cloud files appear like any other drive.</p>
            </li>
          </ol>
        )}
      </section>
    );
  }

  return (
    <section aria-labelledby="home-title">
      <h1 id="home-title">Home</h1>
      {notice}
      <>
        <VirtualDriveCard
          vfs={vfs}
          drive={drive}
          nextStep={connection.phase === 'completed'}
          providers={connected.map((a) => a.provider)}
        />
        <article className="card" aria-labelledby="accounts-card-title">
          <h2 id="accounts-card-title">Accounts</h2>
          <ul className="account-summary" aria-label="Your accounts">
            {connected.map((a) => {
              const chip = accountChip(a);
              return (
                <li key={a.id}>
                  <span className="account-summary-name">
                    <ProviderIcon provider={a.provider} /> {providerName(a.provider)} · {accountLabel(a)}
                  </span>
                  <span className={`chip chip-${chip.tone}`}>{chip.text}</span>
                  {chip.tone === 'warn' && (
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => onConnect(a.provider)}
                      disabled={busy}
                      aria-label={`Reconnect ${providerName(a.provider)} ${accountLabel(a)}`}
                    >
                      Reconnect
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <button type="button" className="button button-secondary" onClick={() => onNavigate('accounts')}>
            Manage accounts
          </button>
        </article>
      </>
    </section>
  );
}

const THEMES: readonly { readonly id: ThemeChoice; readonly label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' }
];

function Appearance({ theme }: { theme: ThemeControl }) {
  return (
    <article className="card" aria-labelledby="appearance-title">
      <h2 id="appearance-title">Appearance</h2>
      <div className="segmented" role="group" aria-label="Theme">
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            className="segment"
            aria-pressed={theme.choice === t.id}
            onClick={(e) => theme.select(t.id, clickOrigin(e))}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="muted small">System follows your Windows setting (Settings → Personalization → Colors).</p>
    </article>
  );
}

/** Batch UI-2: "Turn on the drive when HyperDrive starts" (off by default). */
function DriveStartup({ vfs }: { vfs: VirtualDriveApi }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    vfs
      .getAutoStart()
      .then((value) => live && setEnabled(value))
      .catch(() => live && setEnabled(false));
    return () => {
      live = false;
    };
  }, [vfs]);

  const change = async (next: boolean) => {
    setFailed(false);
    setEnabled(next);
    const saved = await vfs.setAutoStart({ enabled: next }).catch(() => null);
    if (saved === null) {
      setFailed(true);
      setEnabled(!next);
    } else {
      setEnabled(saved);
    }
  };

  return (
    <article className="card" aria-labelledby="drive-startup-title">
      <h2 id="drive-startup-title">Drive</h2>
      <label className="checkbox">
        <input type="checkbox" checked={enabled === true} disabled={enabled === null} onChange={(e) => void change(e.target.checked)} />
        Turn on the drive when HyperDrive starts
      </label>
      <p className="muted small">
        HyperDrive turns the drive on once your accounts are ready. If it can’t, Home says why. The drive letter is chosen on
        Home.
      </p>
      {failed && <Problem role="status">The setting couldn’t be saved. Try again.</Problem>}
    </article>
  );
}

function Settings(props: SectionViewProps) {
  const { agentStatus, cache, streaming, storage, onReloadAccounts, theme } = props;
  const [advanced, setAdvanced] = useState(false);
  return (
    <section aria-labelledby="settings-title">
      <h1 id="settings-title">Settings</h1>
      {/* Cache first: on wide windows it is the left column, Appearance and Remove all on the right. */}
      <div className="stack settings-grid">
        <CacheSettingsPanel cache={cache} />
        <Appearance theme={theme} />
        <DriveStartup vfs={props.vfs} />
        <UpdatesCard updates={props.updates} status={props.updateStatus} />
        <RemoveAllAccountsCard storage={storage} onRemoved={onReloadAccounts} />
      </div>

      <button
        type="button"
        className="disclosure"
        aria-expanded={advanced}
        aria-controls="advanced-settings"
        onClick={() => setAdvanced((a) => !a)}
      >
        <span aria-hidden="true">›</span> Advanced (for troubleshooting)
      </button>
      {advanced && (
        <div id="advanced-settings" className="stack">
          <p className="muted small">
            Details for troubleshooting and testing. You don’t need to change anything here for normal use.
          </p>
          <StreamingSettingsPanel streaming={streaming} />
          <DetailedLoggingCard diagnostics={props.diagnostics} />
          <AgentStatusCard status={agentStatus} restarting={props.agentRestarting} onRestart={props.onRestartAgent} />
          <h2 className="subheading">Performance</h2>
          <p className="muted small">
            Real counters from HyperDrive’s background service: the streaming memory buffer and the encrypted file cache. They
            count reads through the drive and “Verify file read”, and reset when the service restarts.
          </p>
          <StreamingMetrics streaming={streaming} />
          <CacheMetrics cache={cache} />
          <h2 className="subheading">About this build</h2>
          <dl className="facts">
            <dt>Build</dt>
            <dd>{import.meta.env.DEV ? 'Development build' : 'Release build'}</dd>
            <dt>Sign-in</dt>
            <dd>Directly with Google Drive and Dropbox from this app: no HyperDrive account and no server</dd>
            <dt>Background service</dt>
            <dd>
              {agentStateLabel(agentStatus)}
              {agentStatus?.state === 'ready' && agentStatus.agentVersion ? ` (version ${agentStatus.agentVersion})` : ''}
            </dd>
            <dt>Drive</dt>
            <dd>Read-only (turn it on or off on Home)</dd>
          </dl>
        </div>
      )}
    </section>
  );
}
