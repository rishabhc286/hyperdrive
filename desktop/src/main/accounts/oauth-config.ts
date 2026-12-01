import type { StorageProvider } from '../../shared/storage';

/**
 * Batch 14 (model C, ADR 0010): how the app signs in to each provider directly.
 *
 * Client ids are public by design and come from build-time configuration (electron-vite exposes
 * `MAIN_VITE_*` variables from the environment or an untracked `desktop/.env.local`).
 *
 * Client secret: Dropbox's PKCE flow sends none. Google's token endpoint **does** require the
 * "Desktop app" client's secret (observed live 2026-12-01: "client_secret is missing"). Owner decision
 * (2026-12-01, option A): ship it. Google documents an installed app's secret as not confidential
 * (it is embedded in every copy); security rests on PKCE, `state`, the loopback redirect and the
 * user's consent. It is built in from `MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET`, sent only in the
 * body of Google token requests, and never logged, shown or put in a URL.
 */
export interface ProviderOAuthConfig {
  readonly provider: StorageProvider;
  readonly clientId: string;
  /** Google only (installed-app secret, not confidential; see above). Null for Dropbox. */
  readonly clientSecret: string | null;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  /** Exact scopes requested; connecting fails unless the content-read scope is granted. */
  readonly scopes: readonly string[];
  /** The scope without which file contents can't be read. */
  readonly contentScope: string;
  /** Loopback redirect: Google accepts any port; Dropbox needs URIs registered exactly (fixed ports). */
  readonly redirect: { readonly host: '127.0.0.1' | 'localhost'; readonly ports: readonly number[] | 'any' };
}

export type OAuthConfig = Readonly<Record<StorageProvider, ProviderOAuthConfig | null>>;

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const DROPBOX_SCOPES = ['account_info.read', 'files.metadata.read', 'files.content.read'] as const;
/** Default fixed loopback ports for Dropbox (register http://127.0.0.1:<port>/callback for each). */
export const DEFAULT_DROPBOX_PORTS = [53682, 53683, 53684] as const;

const GOOGLE_CLIENT_ID = /^[0-9]{6,32}-[a-z0-9]{16,64}\.apps\.googleusercontent\.com$/;
const DROPBOX_APP_KEY = /^[a-z0-9]{8,32}$/;
/** Google client secrets: "GOCSPX-…" today, older ones 24 characters; only these characters. */
const GOOGLE_CLIENT_SECRET = /^[A-Za-z0-9_-]{16,64}$/;

export interface OAuthEnv {
  readonly [key: string]: string | boolean | undefined;
}

/** Reads the build-time configuration; a provider with a missing or malformed id is unavailable. */
export function resolveOAuthConfig(env: OAuthEnv): OAuthConfig {
  const googleId = text(env['MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_ID']);
  const googleSecretText = text(env['MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET']);
  const googleSecret = googleSecretText && GOOGLE_CLIENT_SECRET.test(googleSecretText) ? googleSecretText : null;
  const dropboxKey = text(env['MAIN_VITE_HYPERDRIVE_DROPBOX_APP_KEY']);
  const ports = parsePorts(text(env['MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_PORTS']));
  const host = text(env['MAIN_VITE_HYPERDRIVE_DROPBOX_REDIRECT_HOST']) === 'localhost' ? 'localhost' : '127.0.0.1';
  return {
    GOOGLE_DRIVE:
      googleId && GOOGLE_CLIENT_ID.test(googleId)
        ? {
            provider: 'GOOGLE_DRIVE',
            clientId: googleId,
            clientSecret: googleSecret,
            authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
            tokenUrl: 'https://oauth2.googleapis.com/token',
            scopes: ['openid', 'email', 'profile', GOOGLE_DRIVE_SCOPE],
            contentScope: GOOGLE_DRIVE_SCOPE,
            redirect: { host: '127.0.0.1', ports: 'any' }
          }
        : null,
    DROPBOX:
      dropboxKey && DROPBOX_APP_KEY.test(dropboxKey) && ports
        ? {
            provider: 'DROPBOX',
            clientId: dropboxKey,
            clientSecret: null,
            authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
            tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
            scopes: [...DROPBOX_SCOPES],
            contentScope: 'files.content.read',
            redirect: { host, ports }
          }
        : null
  };
}

function text(value: string | boolean | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** "a,b,c" → 1–5 distinct ports in 1024–65535; default list when unset; null when malformed. */
export function parsePorts(value: string | null): readonly number[] | null {
  if (value === null) return DEFAULT_DROPBOX_PORTS;
  const parts = value.split(',').map((p) => p.trim());
  const ports = parts.map((p) => (/^[0-9]{4,5}$/.test(p) ? Number(p) : NaN));
  if (ports.length < 1 || ports.length > 5 || ports.some((p) => !(p >= 1024 && p <= 65535))) return null;
  return new Set(ports).size === ports.length ? ports : null;
}
