// Owner rule (2026-12-06, ADR 0010): the Google client secret is embedded only in release builds made by
// the release workflow from a GitHub secret; never in the repository, a local file or any other installer.
// Used by prepare.mjs and as electron-builder's beforePack hook (electron-builder.yml), so no other installer
// can be built from an app that contains it, whichever command is run. Never prints the secret.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]
  );
}

/** Values to look for: the `GOCSPX-` prefix Google uses, and the configured secret from env or .env.local. */
function knownSecrets() {
  const values = [];
  const fromEnv = process.env.MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET?.trim();
  if (fromEnv) values.push(fromEnv);
  const envLocal = join(desktop, '.env.local');
  if (existsSync(envLocal)) {
    const match = /^\s*MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET\s*=\s*"?([^"\r\n]*)"?\s*$/m.exec(readFileSync(envLocal, 'utf8'));
    if (match?.[1]?.trim()) values.push(match[1].trim());
  }
  return values.filter((v) => v.length >= 16);
}

/**
 * Owner decision 2026-12-06 (ADR 0010): the secret is embedded in **release** builds only. That means the
 * release workflow (`HYPERDRIVE_RELEASE_BUILD=true`) running in GitHub Actions for a `v*` tag. Anything else
 * (local builds, PR CI, manual runs) is refused. This guards against accidents; it isn't a security boundary.
 */
export function googleSecretAllowed(env = process.env) {
  return env.HYPERDRIVE_RELEASE_BUILD === 'true' && env.GITHUB_ACTIONS === 'true' && /^refs\/tags\/v/.test(env.GITHUB_REF ?? '');
}

/** Throws if the built app (desktop/out) contains a Google client secret, except in a release build. */
export function refuseGoogleSecret(env = process.env) {
  const out = join(desktop, 'out');
  if (!existsSync(join(out, 'main'))) throw new Error('missing desktop/out: run npm run build first');
  if (googleSecretAllowed(env)) {
    console.log('release build: the Google client secret may be embedded (ADR 0010)');
    return;
  }
  const values = knownSecrets();
  for (const file of filesUnder(out)) {
    const text = readFileSync(file, 'utf8');
    if (/GOCSPX-[A-Za-z0-9_-]{8,}/.test(text) || values.some((v) => text.includes(v))) {
      throw new Error(
        `the built app contains a Google client secret (${file.slice(desktop.length + 1)}); only release builds may. ` +
          'Rebuild with MAIN_VITE_HYPERDRIVE_GOOGLE_CLIENT_SECRET=unset (see docs/installer.md)'
      );
    }
  }
}

/** electron-builder beforePack hook. */
export default async function beforePack() {
  refuseGoogleSecret();
}
