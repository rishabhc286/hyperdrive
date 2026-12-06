#!/usr/bin/env node
// Batch 18: puts together everything the Windows installer ships besides the Electron app itself, in
// desktop/installer-staging/ (git-ignored), for electron-builder (electron-builder.yml):
//   agent/hyperdrive-agent.jar   the local agent (built by `agent\mvnw.cmd package`)
//   vfs/hyperdrive-vfs.exe       the drive program (built by `vfs\build.cmd`)
//   runtime/                     a private Java runtime made with jlink from a Temurin 21 JDK
//   winfsp/winfsp.msi            the pinned WinFsp installer (checked by SHA-256), embedded in Setup.exe
//   licenses/                    notices for every bundled open-source component
// Used the same way locally and in GitHub Actions. Nothing is installed on this PC.
//
// Usage: node scripts/installer/prepare.mjs --jdk <Temurin 21 JDK folder> [--winfsp-msi <file>]
//   --jdk defaults to JAVA_HOME. Without --winfsp-msi the pinned MSI is downloaded from GitHub.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuseGoogleSecret } from './no-google-secret.mjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const repo = resolve(desktop, '..');
const staging = join(desktop, 'installer-staging');

/** WinFsp 2.1 (owner decision Q1-A, 2026-12-06): the version CI and every drive check use. */
export const WINFSP = {
  version: '2.1.25156',
  url: 'https://github.com/winfsp/winfsp/releases/download/v2.1/winfsp-2.1.25156.msi',
  sha256: '073a70e00f77423e34bed98b86e600def93393ba5822204fac57a29324db9f7a'
};

/**
 * Java modules the agent needs: from `jdeps --print-module-deps` on the agent jar and its libraries
 * (java.base, java.desktop, java.net.http, java.sql, jdk.httpserver; java.desktop and java.sql are
 * referenced by Jackson), plus jdk.crypto.ec, which Java 21 needs for elliptic-curve TLS (Google
 * and Dropbox HTTPS) and jdeps can't see because it is loaded as a security provider.
 */
export const JAVA_MODULES = ['java.base', 'java.desktop', 'java.net.http', 'java.sql', 'jdk.httpserver', 'jdk.crypto.ec'];
const JAVA_MAJOR = 21;

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function need(file, hint) {
  if (!existsSync(file)) throw new Error(`missing ${file}: ${hint}`);
  return file;
}

function javaMajor(jdk) {
  const release = readFileSync(need(join(jdk, 'release'), 'not a JDK folder'), 'utf8');
  const match = /JAVA_VERSION="(\d+)/.exec(release);
  return match ? Number(match[1]) : NaN;
}

async function winfspMsi(target) {
  const given = arg('--winfsp-msi');
  // The bytes are checked against the pinned SHA-256 BEFORE anything is written, so an unexpected
  // download (or file) never lands in the staging folder.
  let bytes;
  if (given) {
    bytes = readFileSync(need(resolve(given), 'the --winfsp-msi file'));
  } else {
    const response = await fetch(WINFSP.url);
    if (!response.ok) throw new Error(`WinFsp download failed: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== WINFSP.sha256) throw new Error(`WinFsp MSI checksum mismatch: ${got}`);
  writeFileSync(target, bytes);
}

/** META-INF/LICENSE and NOTICE of every library inside the agent jar (Apache-2.0 asks for them). */
function agentLibraryNotices(jdk, agentJar, out) {
  const jarTool = join(jdk, 'bin', 'jar.exe');
  const work = mkdtempSync(join(tmpdir(), 'hd-agent-notices-'));
  try {
    execFileSync(jarTool, ['xf', agentJar, 'BOOT-INF/lib/'], { cwd: work, stdio: 'ignore' });
    const libDir = join(work, 'BOOT-INF', 'lib');
    const libs = existsSync(libDir) ? readdirSync(libDir).filter((n) => n.endsWith('.jar')) : [];
    for (const lib of libs) {
      const dir = join(work, 'x', lib);
      mkdirSync(dir, { recursive: true });
      execFileSync(jarTool, ['xf', join(libDir, lib), 'META-INF/'], { cwd: dir, stdio: 'ignore' });
      for (const name of ['LICENSE', 'LICENSE.txt', 'NOTICE', 'NOTICE.txt']) {
        const file = join(dir, 'META-INF', name);
        if (existsSync(file)) cpSync(file, join(out, `${lib.replace(/\.jar$/, '')}-${name.replace(/\.txt$/, '')}.txt`));
      }
    }
    return libs;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  refuseGoogleSecret();
  const jdk = resolve(arg('--jdk') ?? process.env.JAVA_HOME ?? '');
  if (javaMajor(jdk) !== JAVA_MAJOR) throw new Error(`--jdk must be a Java ${JAVA_MAJOR} JDK (Temurin 21): ${jdk}`);
  need(join(jdk, 'jmods', 'java.base.jmod'), 'the JDK has no jmods folder (jlink needs a full JDK)');
  const agentJar = need(join(repo, 'agent', 'target', 'hyperdrive-agent.jar'), 'run agent\\mvnw.cmd package first');
  const vfsExe = need(join(repo, 'vfs', 'build', 'hyperdrive-vfs.exe'), 'run vfs\\build.cmd first');
  const nlohmann = need(join(repo, 'vfs', 'build', '_deps', 'nlohmann_json-src', 'LICENSE.MIT'), 'run vfs\\build.cmd first');

  rmSync(staging, { recursive: true, force: true });
  for (const dir of ['agent', 'vfs', 'winfsp', 'licenses']) mkdirSync(join(staging, dir), { recursive: true });

  cpSync(agentJar, join(staging, 'agent', 'hyperdrive-agent.jar'));
  cpSync(vfsExe, join(staging, 'vfs', 'hyperdrive-vfs.exe'));

  // --strip-debug and no headers/man pages; the legal/ folder (OpenJDK licences) is kept by jlink.
  execFileSync(
    join(jdk, 'bin', 'jlink.exe'),
    [
      '--add-modules', JAVA_MODULES.join(','),
      '--strip-debug', '--no-header-files', '--no-man-pages', '--compress=zip-6',
      '--output', join(staging, 'runtime')
    ],
    { stdio: 'inherit' }
  );

  await winfspMsi(join(staging, 'winfsp', 'winfsp.msi'));

  const licenses = join(staging, 'licenses');
  cpSync(join(repo, 'LICENSE'), join(licenses, 'HyperDrive-LICENSE.txt'));
  cpSync(join(desktop, 'build', 'licenses'), licenses, { recursive: true });
  cpSync(nlohmann, join(licenses, 'nlohmann-json-LICENSE.txt'));
  for (const pkg of ['react', 'react-dom', 'scheduler']) {
    cpSync(need(join(desktop, 'node_modules', pkg, 'LICENSE'), 'run npm ci first'), join(licenses, `${pkg}-LICENSE.txt`));
  }
  const libs = agentLibraryNotices(jdk, agentJar, licenses);

  const runtimeRelease = readFileSync(join(staging, 'runtime', 'release'), 'utf8');
  const summary = {
    javaVersion: /JAVA_VERSION="([^"]+)"/.exec(runtimeRelease)?.[1] ?? 'unknown',
    javaModules: JAVA_MODULES,
    winfsp: WINFSP.version,
    agentLibraries: libs,
    sha256: {
      agentJar: sha256(join(staging, 'agent', 'hyperdrive-agent.jar')),
      vfsExe: sha256(join(staging, 'vfs', 'hyperdrive-vfs.exe')),
      winfspMsi: WINFSP.sha256
    }
  };
  writeFileSync(join(staging, 'build-info.json'), `${JSON.stringify(summary, null, 2)}\n`);
  const size = (dir) =>
    readdirSync(dir, { withFileTypes: true }).reduce(
      (sum, e) => sum + (e.isDirectory() ? size(join(dir, e.name)) : statSync(join(dir, e.name)).size),
      0
    );
  console.log(JSON.stringify(summary, null, 2));
  console.log(`staging: runtime ${(size(join(staging, 'runtime')) / 2 ** 20).toFixed(1)} MiB, total ${(size(staging) / 2 ** 20).toFixed(1)} MiB`);
}

main().catch((error) => {
  console.error(`prepare failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
