// @vitest-environment node
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { challengeFor, createCodeVerifier, createState, safeEqual } from './pkce';
import { OAuthAbortedError, OAuthPortInUseError, OAuthTimeoutError, startOAuthListener, type OAuthListener } from './oauth-loopback';

const STATE = createState();
const open: OAuthListener[] = [];
afterEach(() => {
  for (const l of open.splice(0)) l.close();
});

async function listen(extra: Partial<Parameters<typeof startOAuthListener>[0]> = {}): Promise<OAuthListener> {
  const listener = await startOAuthListener({ expectedState: STATE, host: '127.0.0.1', ports: 'any', timeoutMs: 5_000, ...extra });
  open.push(listener);
  return listener;
}

/** A raw GET with an explicit Host header (fetch can't set Host). */
function get(port: number, path: string, host = `127.0.0.1:${port}`): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers: { Host: host } }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('PKCE helpers', () => {
  it('makes a 43-character base64url verifier and its S256 challenge (RFC 7636 appendix B)', () => {
    const verifier = createCodeVerifier();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(createCodeVerifier()).not.toBe(verifier); // random per attempt
    expect(createState()).not.toBe(createState());
  });

  it('compares state values in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('OAuth loopback listener', () => {
  it('binds 127.0.0.1, accepts exactly one valid callback, then closes', async () => {
    const l = await listen();
    expect(l.redirectUri).toBe(`http://127.0.0.1:${l.port}/callback`);
    const ok = await get(l.port, `/callback?state=${STATE}&code=4%2F0Abc-xyz`);
    expect(ok.status).toBe(200);
    expect(ok.body).not.toContain('4/0Abc-xyz'); // the page never shows the code
    await expect(l.result).resolves.toEqual({ type: 'code', code: '4/0Abc-xyz' });
    expect(l.isListening()).toBe(false);
  });

  it('refuses a wrong state, wrong host, wrong path or a missing code without ending the attempt', async () => {
    const l = await listen();
    expect((await get(l.port, `/callback?state=${createState()}&code=abc`)).status).toBe(400);
    expect((await get(l.port, `/callback?state=${STATE}&code=abc`, `evil.example:${l.port}`)).status).toBe(400);
    expect((await get(l.port, `/other?state=${STATE}&code=abc`)).status).toBe(404);
    expect((await get(l.port, `/callback?state=${STATE}`)).status).toBe(400);
    expect(l.isListening()).toBe(true);
    await get(l.port, `/callback?state=${STATE}&code=abc`);
    await expect(l.result).resolves.toEqual({ type: 'code', code: 'abc' });
  });

  it('reports "user denied access" and other provider errors (with the right state only)', async () => {
    const denied = await listen();
    await get(denied.port, `/callback?state=${STATE}&error=access_denied`);
    await expect(denied.result).resolves.toEqual({ type: 'error', error: 'access_denied' });

    const other = await listen();
    expect((await get(other.port, `/callback?state=wrong&error=access_denied`)).status).toBe(400); // can't cancel it
    await get(other.port, `/callback?state=${STATE}&error=server_error`);
    await expect(other.result).resolves.toEqual({ type: 'error', error: 'provider_error' });
  });

  it('times out, and can be cancelled', async () => {
    const slow = await listen({ timeoutMs: 30 });
    await expect(slow.result).rejects.toBeInstanceOf(OAuthTimeoutError);
    expect(slow.isListening()).toBe(false);

    const abort = new AbortController();
    const cancelled = await listen({ signal: abort.signal });
    abort.abort();
    await expect(cancelled.result).rejects.toBeInstanceOf(OAuthAbortedError);
    expect(cancelled.isListening()).toBe(false);
  });

  it('uses the next allowed fixed port when one is taken, and fails clearly when all are', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const busy = (blocker.address() as AddressInfo).port;
    const free = await new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const p = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    try {
      const l = await listen({ ports: [busy, free], host: 'localhost' });
      expect(l.port).toBe(free);
      expect(l.redirectUri).toBe(`http://localhost:${free}/callback`);
      // With host "localhost" the Host header must say localhost.
      expect((await get(l.port, `/callback?state=${STATE}&code=a`)).status).toBe(400);
      await get(l.port, `/callback?state=${STATE}&code=a`, `localhost:${free}`);
      await expect(l.result).resolves.toEqual({ type: 'code', code: 'a' });

      await expect(listen({ ports: [busy] })).rejects.toBeInstanceOf(OAuthPortInUseError);
    } finally {
      blocker.close();
    }
  });
});
