import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { safeEqual } from './pkce';

export const CALLBACK_PATH = '/callback';
/** Authorization codes are opaque provider strings: printable ASCII, bounded. */
const CODE = /^[\x21-\x7e]{1,2048}$/;

export type OAuthCallback =
  | { readonly type: 'code'; readonly code: string }
  | { readonly type: 'error'; readonly error: 'access_denied' | 'provider_error' };

export class OAuthTimeoutError extends Error {
  constructor() {
    super('Timed out waiting for the browser sign-in');
    this.name = 'OAuthTimeoutError';
  }
}

export class OAuthAbortedError extends Error {
  constructor() {
    super('Sign-in was cancelled');
    this.name = 'OAuthAbortedError';
  }
}

/** None of the allowed fixed ports could be bound (another program uses them). */
export class OAuthPortInUseError extends Error {
  constructor() {
    super('No allowed loopback port is free');
    this.name = 'OAuthPortInUseError';
  }
}

export interface OAuthListener {
  readonly port: number;
  /** Exactly what is sent as redirect_uri (and registered at the provider for fixed ports). */
  readonly redirectUri: string;
  /** Settles once: the callback, or rejects on timeout/abort. */
  readonly result: Promise<OAuthCallback>;
  /** Idempotent: stops listening and drops open connections. */
  close(): void;
  isListening(): boolean;
}

export interface OAuthListenerOptions {
  readonly expectedState: string;
  /** Host name in redirect_uri; the socket is always bound to 127.0.0.1 only. */
  readonly host: '127.0.0.1' | 'localhost';
  /** 'any' = an OS-assigned free port; otherwise tried in order. */
  readonly ports: readonly number[] | 'any';
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  Connection: 'close'
};

function page(title: string, message: string): string {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>HyperDrive</title></head>' +
    '<body style="font-family:system-ui,sans-serif;background:#0f1217;color:#e6e9ee;max-width:36rem;margin:15vh auto;padding:0 1rem">' +
    `<h1 style="font-size:1.4rem">${title}</h1><p>${message}</p></body></html>`
  );
}

/**
 * One-shot loopback listener for a provider's OAuth redirect (RFC 8252 §7.3). Bound to 127.0.0.1
 * only. It settles on exactly one valid request (GET /callback, expected Host, matching state) and
 * then closes. Anything else (wrong path, host or state) is refused without ending the attempt, so a
 * stray or hostile local request can't cancel or hijack a sign-in. The page shows no code, token or
 * account detail.
 */
export async function startOAuthListener(options: OAuthListenerOptions): Promise<OAuthListener> {
  let settle: ((r: OAuthCallback) => void) | undefined;
  let fail: ((e: Error) => void) | undefined;
  const result = new Promise<OAuthCallback>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  result.catch(() => undefined); // no unhandled rejection if nobody awaits after close()

  let port = 0;
  let closed = false;
  const deadline: { timer?: ReturnType<typeof setTimeout> } = {};

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const outcome = handle(req, options.host, port, options.expectedState);
    res.writeHead(outcome.status, PAGE_HEADERS);
    res.end(page(outcome.title, outcome.message));
    if (outcome.result) {
      settle?.(outcome.result);
      close();
    }
  });

  const onAbort = (): void => {
    fail?.(new OAuthAbortedError());
    close();
  };

  function close(): void {
    if (closed) return;
    closed = true;
    if (deadline.timer) clearTimeout(deadline.timer);
    options.signal?.removeEventListener('abort', onAbort);
    server.close();
    server.closeAllConnections();
  }

  port = await bind(server, options.ports);

  deadline.timer = setTimeout(() => {
    fail?.(new OAuthTimeoutError());
    close();
  }, options.timeoutMs);
  if (options.signal?.aborted) {
    onAbort();
  } else {
    options.signal?.addEventListener('abort', onAbort, { once: true });
  }

  return {
    port,
    redirectUri: `http://${options.host}:${port}${CALLBACK_PATH}`,
    result,
    close,
    isListening: () => server.listening
  };
}

async function bind(server: Server, ports: readonly number[] | 'any'): Promise<number> {
  const candidates = ports === 'any' ? [0] : ports;
  for (const candidate of candidates) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(candidate, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      return (server.address() as AddressInfo).port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' && (error as NodeJS.ErrnoException).code !== 'EACCES') {
        throw error;
      }
    }
  }
  throw new OAuthPortInUseError();
}

interface Outcome {
  status: number;
  title: string;
  message: string;
  result?: OAuthCallback;
}

function handle(req: IncomingMessage, host: string, port: number, expectedState: string): Outcome {
  const rejected: Outcome = {
    status: 400,
    title: 'Invalid sign-in response',
    message: 'This page was not opened by a HyperDrive sign-in. Return to HyperDrive.'
  };
  // DNS-rebinding guard: only the exact host and port the redirect URI names.
  if (req.method !== 'GET' || req.headers.host !== `${host}:${port}`) return rejected;
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  if (url.pathname !== CALLBACK_PATH) return { status: 404, title: 'Not found', message: 'Return to HyperDrive.' };
  const state = url.searchParams.get('state');
  if (state === null || !safeEqual(state, expectedState)) return rejected;
  const error = url.searchParams.get('error');
  if (error !== null) {
    const denied = error === 'access_denied';
    return {
      status: 200,
      title: denied ? 'Access not allowed' : 'Sign-in didn’t complete',
      message: 'You can close this tab and return to HyperDrive.',
      result: { type: 'error', error: denied ? 'access_denied' : 'provider_error' }
    };
  }
  const code = url.searchParams.get('code');
  if (code === null || !CODE.test(code)) return rejected;
  return {
    status: 200,
    title: 'Almost done',
    message: 'HyperDrive is finishing the connection. You can close this tab and return to HyperDrive.',
    result: { type: 'code', code }
  };
}
