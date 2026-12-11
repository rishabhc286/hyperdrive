import { useState, type ReactNode } from 'react';
import type { ConnectedAccount, RevokeResult, StorageApi, StorageError, StorageProvider } from '../../shared/storage';
import { ConfirmPanel } from './ConfirmPanel';
import { Problem } from './Problem';
import { SuccessNotice, useSuccessMessage } from './Toasts';
import { ProviderIcon } from './ProviderIcon';
import {
  accountLabel,
  connectionFailureMessage,
  formatDate,
  providerName,
  storageErrorMessage
} from './storage-format';
import type { AccountsState, ConnectionFlow } from './useStorage';

export interface CloudAccountsProps {
  readonly storage: StorageApi;
  readonly accounts: AccountsState;
  readonly onReloadAccounts: () => void;
  readonly connection: ConnectionFlow;
  /** null until the app has said which providers this build can connect. */
  readonly availability: ReadonlyMap<StorageProvider, boolean> | null;
  readonly onConnect: (provider: StorageProvider) => void;
  readonly onCancelConnection: () => void;
  readonly onDismissConnection: () => void;
}

export const PROVIDERS: readonly StorageProvider[] = ['GOOGLE_DRIVE', 'DROPBOX'];

export function connectionBusy(connection: ConnectionFlow): boolean {
  return connection.phase === 'starting' || connection.phase === 'waiting' || connection.phase === 'cancelling';
}

export function CloudAccounts(props: CloudAccountsProps) {
  const busy = connectionBusy(props.connection);

  return (
    <section aria-labelledby="accounts-title">
      <h1 id="accounts-title">Accounts</h1>
      <p className="muted">
        Connect Google Drive or Dropbox: your browser opens the provider’s own sign-in page. Access is read-only and stays on
        this PC, encrypted for your Windows user. There’s no HyperDrive account or server.
      </p>

      <ConnectionNotice {...props} />

      <h2 className="subheading">Your accounts</h2>
      <AccountList {...props} busy={busy} />

      <h2 className="subheading">Add an account</h2>
      <ConnectButtons {...props} busy={busy} />
    </section>
  );
}

/** "Connect Google Drive" / "Connect Dropbox" (Accounts and the first-run steps on Home). */
export function ConnectButtons({
  availability,
  onConnect,
  busy
}: Pick<CloudAccountsProps, 'availability' | 'onConnect'> & { busy: boolean }) {
  return (
    <ul className="providers" aria-label="Cloud storage providers">
      {PROVIDERS.map((provider) => {
        const unavailable = availability?.get(provider) === false;
        const noteId = `${provider.toLowerCase()}-unavailable-note`;
        return (
          <li className="provider" key={provider}>
            <span className="provider-name">
              <ProviderIcon provider={provider} /> {providerName(provider)}
            </span>
            {unavailable && (
              <span className="muted small" id={noteId}>
                Not available in this build.
              </span>
            )}
            <button
              type="button"
              className="button"
              onClick={() => onConnect(provider)}
              disabled={busy || unavailable}
              aria-describedby={unavailable ? noteId : undefined}
            >
              Connect {providerName(provider)}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Progress and result of a connection attempt (shown on Accounts and on Home). */
export function ConnectionNotice({
  connection,
  onCancelConnection,
  onDismissConnection,
  onConnect,
  nextStep
}: Pick<CloudAccountsProps, 'connection' | 'onCancelConnection' | 'onDismissConnection' | 'onConnect'> & {
  /** Optional hint after a successful connection (e.g. "Next: turn on the drive"). */
  nextStep?: ReactNode;
}) {
  if (connection.phase === 'idle') return null;
  const name = providerName(connection.provider);
  const retry = () => onConnect(connection.provider);
  switch (connection.phase) {
    case 'starting':
      return (
        <div className="notice notice-info" role="status">
          Opening your browser for {name}…
        </div>
      );
    case 'waiting':
    case 'cancelling':
      return (
        <div className="notice notice-info" role="status">
          <p>
            {connection.phase === 'cancelling'
              ? 'Cancelling…'
              : `Your browser opened. Sign in to ${name} there and allow access, then come back here.`}
          </p>
          <div className="actions">
            <button type="button" className="button button-secondary" onClick={onCancelConnection} disabled={connection.phase === 'cancelling'}>
              Cancel
            </button>
          </div>
        </div>
      );
    case 'completed':
      return (
        <Dismissable kind="ok" onDismiss={onDismissConnection}>
          {connection.reconnected ? `${name} reconnected. It was already connected, so its connection was renewed.` : `${name} connected.`}
          {nextStep ? <> {nextStep}</> : null}
        </Dismissable>
      );
    case 'failed':
      return (
        <Dismissable kind="warn" onDismiss={onDismissConnection} onRetry={retry} code={connection.errorCode ?? 'connection-failed'}>
          {connectionFailureMessage(connection.provider, connection.errorCode)}
        </Dismissable>
      );
    case 'cancelled':
      return (
        <Dismissable kind="info" onDismiss={onDismissConnection}>
          Connection cancelled. Nothing was connected.
        </Dismissable>
      );
    case 'expired':
      return (
        <Dismissable kind="warn" onDismiss={onDismissConnection} onRetry={retry} code="connection-expired">
          The browser sign-in took too long, so it was stopped. Nothing was connected. Try again.
        </Dismissable>
      );
    case 'stopped':
      return (
        <Dismissable kind="warn" onDismiss={onDismissConnection} code={connection.reason}>
          {connection.reason === 'cancel-unconfirmed'
            ? 'Stopped waiting, but HyperDrive couldn’t confirm the cancellation. If you finish in the browser, the account may still be connected.'
            : 'Stopped checking because HyperDrive didn’t get an answer. If you finished in the browser, the account may still appear: check again in a moment.'}
        </Dismissable>
      );
    case 'start-failed':
      return (
        <Dismissable kind="warn" onDismiss={onDismissConnection} onRetry={retry} code={connection.error}>
          {storageErrorMessage(connection.error)}
        </Dismissable>
      );
  }
}

function Dismissable({
  kind,
  children,
  onDismiss,
  onRetry,
  code
}: {
  kind: 'info' | 'ok' | 'warn';
  children: ReactNode;
  onDismiss: () => void;
  onRetry?: () => void;
  code?: string;
}) {
  const actions = (
    <>
      {onRetry && (
        <button type="button" className="button" onClick={onRetry}>
          Try again
        </button>
      )}
      <button type="button" className="button button-secondary" onClick={onDismiss}>
        Dismiss
      </button>
    </>
  );
  if (kind === 'warn') {
    return (
      <Problem key={code} code={code} actions={actions}>
        {children}
      </Problem>
    );
  }
  return (
    <div className={`notice notice-${kind}`} role="status">
      <p>{children}</p>
      <div className="actions">{actions}</div>
    </div>
  );
}

/** How to remove HyperDrive at the provider yourself (official account pages). */
export function manualRevokeHint(provider: StorageProvider): string {
  return provider === 'DROPBOX'
    ? 'To remove it yourself, open dropbox.com/account/connected_apps (Settings → Connected apps), choose HyperDrive and click Disconnect.'
    : 'To remove it there too, open myaccount.google.com/permissions and remove HyperDrive. That removes it for this Google account everywhere, also on your other PCs.';
}

/** Why an account needs reconnecting. Google is in Testing status: its sign-in ends about every 7 days. */
export function reconnectReason(provider: StorageProvider): string {
  return provider === 'GOOGLE_DRIVE'
    ? 'Google asks you to reconnect about once a week while HyperDrive is in testing (or after you removed HyperDrive in your Google account). Click Reconnect: it takes a few seconds.'
    : 'Dropbox stopped accepting this connection (for example, access was removed in Dropbox). Click Reconnect to keep using it.';
}

/** What the user is told after "Remove access at Dropbox". Never claims more than Dropbox reported. */
export function revokeOutcomeMessage(label: string, result: RevokeResult): string {
  const local = result.disconnected
    ? `${label} was disconnected and its saved access was deleted from this PC.`
    : `${label} was already removed from this PC.`;
  switch (result.revocation) {
    case 'confirmed':
      return `Dropbox confirmed that HyperDrive’s access was removed. ${local}`;
    case 'failed':
      return `Dropbox didn’t confirm that HyperDrive’s access was removed. ${local} ${manualRevokeHint('DROPBOX')}`;
    case 'unknown':
      return `Dropbox didn’t answer clearly, so it’s unknown whether HyperDrive’s access was removed. ${local} ${manualRevokeHint('DROPBOX')}`;
  }
}

/** The account's status in one word, as a coloured chip. */
export function accountChip(account: ConnectedAccount): { tone: 'ok' | 'warn'; text: string } {
  if (account.status === 'NEEDS_RECONNECT') return { tone: 'warn', text: 'Needs reconnect' };
  if (!account.contentReadGranted) return { tone: 'warn', text: 'Can’t open files' };
  return { tone: 'ok', text: 'Connected' };
}

type Confirming = { readonly id: string; readonly mode: 'disconnect' | 'revoke' };

function AccountList({ storage, accounts, onReloadAccounts, onConnect, busy }: CloudAccountsProps & { busy: boolean }) {
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<StorageError | null>(null);
  const [outcome, setOutcome] = useState<{ text: string; warn: boolean } | null>(null);
  const [success, reportSuccess] = useSuccessMessage();

  if (accounts.status === 'loading' && accounts.accounts.length === 0) {
    return (
      <p className="muted" role="status">
        Loading your accounts…
      </p>
    );
  }
  if (accounts.status === 'error' && accounts.accounts.length === 0) {
    return (
      <Problem
        key={accounts.error}
        code={accounts.error}
        actions={
          <button type="button" className="button" onClick={onReloadAccounts}>
            Try again
          </button>
        }
      >
        Your accounts couldn’t be loaded. {storageErrorMessage(accounts.error)}
      </Problem>
    );
  }
  const outcomeNotice = (
    <>
      {outcome && (
        <Problem role="status" code="dropbox-revoke-unconfirmed">
          {outcome.text}
        </Problem>
      )}
      <SuccessNotice text={success} />
    </>
  );
  if (accounts.accounts.length === 0) {
    return (
      <>
        {outcomeNotice}
        <div className="empty">
          <p className="empty-title">No cloud accounts connected.</p>
          <p className="muted small">Connect one below to see its files in HyperDrive.</p>
        </div>
      </>
    );
  }

  const disconnect = async (account: ConnectedAccount) => {
    setRemoving(account.id);
    setError(null);
    setOutcome(null);
    const result = await storage
      .disconnectAccount({ accountId: account.id })
      .catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setRemoving(null);
    setConfirming(null);
    reportSuccess(null);
    if (result.ok) reportSuccess(`${accountLabel(account)} was disconnected and its saved access was deleted from this PC.`);
    else if (result.error !== 'not-found') setError(result.error);
    onReloadAccounts();
  };

  const revoke = async (account: ConnectedAccount) => {
    setRemoving(account.id);
    setError(null);
    setOutcome(null);
    const result = await storage
      .revokeAndDisconnect({ accountId: account.id })
      .catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setRemoving(null);
    setConfirming(null);
    reportSuccess(null);
    if (result.ok) {
      const text = revokeOutcomeMessage(accountLabel(account), result.value);
      if (result.value.revocation === 'confirmed') reportSuccess(text);
      else setOutcome({ text, warn: true });
    } else if (result.error !== 'not-found') {
      setError(result.error);
    }
    onReloadAccounts();
  };

  return (
    <>
      {outcomeNotice}
      {error && (
        <Problem key={error} code={error}>
          The account couldn’t be disconnected. {storageErrorMessage(error)}
        </Problem>
      )}
      <ul className="accounts" aria-label="Connected accounts">
        {accounts.accounts.map((account) => {
          const name = providerName(account.provider);
          const label = accountLabel(account);
          const chip = accountChip(account);
          const needsReconnect = account.status === 'NEEDS_RECONNECT' || !account.contentReadGranted;
          return (
            <li key={account.id} className="account-row">
              <div className="account-head">
                <span className="provider-tile">
                  <ProviderIcon provider={account.provider} />
                </span>
                <div className="account-info">
                  <span className="provider-name">
                    {name}
                    {account.rootType === 'TEAM' ? ' (team space)' : ''}
                  </span>
                  <span>{label}</span>
                  {account.displayName && account.email && <span className="muted small">{account.displayName}</span>}
                  <span className="muted small">Connected {formatDate(account.connectedAt)} · read-only</span>
                </div>
                <span className={`chip chip-${chip.tone}`}>{chip.text}</span>
              </div>
              {account.status === 'NEEDS_RECONNECT' ? (
                <p className="small">{reconnectReason(account.provider)}</p>
              ) : (
                !account.contentReadGranted && (
                  <p className="small">
                    You can see the file list, but HyperDrive isn’t allowed to open files. Click Reconnect and allow file access
                    (still read-only).
                  </p>
                )
              )}
              <div className="actions">
                {needsReconnect && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => onConnect(account.provider)}
                    disabled={busy}
                    aria-label={`Reconnect ${name} ${label}`}
                  >
                    Reconnect
                  </button>
                )}
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setConfirming({ id: account.id, mode: 'disconnect' })}
                  disabled={removing === account.id}
                  aria-label={`Disconnect ${name} ${label}`}
                >
                  Disconnect…
                </button>
                {account.provider === 'DROPBOX' && (
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => setConfirming({ id: account.id, mode: 'revoke' })}
                    disabled={removing === account.id}
                    aria-label={`Remove HyperDrive’s access at Dropbox and disconnect ${label}`}
                  >
                    Remove access at Dropbox…
                  </button>
                )}
              </div>
              {confirming?.id === account.id && confirming.mode === 'disconnect' && (
                <ConfirmPanel
                  key="disconnect"
                  label={`Confirm disconnecting ${name} ${label}`}
                  title={`Disconnect ${name} (${label})?`}
                  removed={[
                    'HyperDrive’s saved access to this account',
                    'This account’s cached file pieces',
                    'The drive is turned off (turn it on again for your other accounts)'
                  ]}
                  notAffected={[`Your files in ${name}`, 'Your other accounts', 'HyperDrive on your other PCs']}
                  note={`${account.provider === 'DROPBOX' ? 'Dropbox' : 'Google'} still lists HyperDrive as allowed. ${manualRevokeHint(account.provider)}`}
                  confirmLabel="Disconnect"
                  busyLabel="Disconnecting…"
                  cancelLabel="Keep connected"
                  busy={removing === account.id}
                  onConfirm={() => void disconnect(account)}
                  onCancel={() => setConfirming(null)}
                />
              )}
              {confirming?.id === account.id && confirming.mode === 'revoke' && (
                <ConfirmPanel
                  key="revoke"
                  label={`Confirm removing Dropbox access for ${label}`}
                  title={`Remove HyperDrive’s access at Dropbox and disconnect ${label}?`}
                  removed={[
                    'HyperDrive’s permission at Dropbox for this PC (HyperDrive asks Dropbox to cancel it)',
                    'HyperDrive’s saved access and this account’s cached file pieces',
                    'The drive is turned off (turn it on again for your other accounts)'
                  ]}
                  notAffected={['Your files in Dropbox', 'Your other accounts', 'HyperDrive on your other PCs (each has its own permission)']}
                  note="If Dropbox doesn’t confirm, HyperDrive still disconnects the account here and tells you how to finish at Dropbox. To use this account again, connect it and allow access again."
                  confirmLabel="Remove access and disconnect"
                  busyLabel="Removing access…"
                  cancelLabel="Keep connected"
                  busy={removing === account.id}
                  onConfirm={() => void revoke(account)}
                  onCancel={() => setConfirming(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
