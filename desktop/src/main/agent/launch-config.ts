import { isAbsolute, join, resolve } from 'node:path';
import type { LaunchConfig } from './agent-manager';
import { bundledJava, resolveJava, type JavaEnv } from './java-discovery';

export interface LaunchEnv extends JavaEnv {
  /** Absolute path of hyperdrive-agent.jar (overrides the development default). */
  readonly HYPERDRIVE_AGENT_JAR?: string | undefined;
  readonly HYPERDRIVE_AGENT_LOG_LEVEL?: string | undefined;
}

const LEVELS = ['ERROR', 'WARN', 'INFO', 'DEBUG'] as const;

/**
 * Where the agent jar, Java and the agent's data directory come from. All inputs are trusted
 * main-process configuration (environment of the Electron process, Electron's own paths); the
 * renderer has no say. Batch 18: an installed app uses the agent jar and the Java runtime from its
 * own resources folder (`resources\agent`, `resources\runtime`), never a user-installed Java; without
 * a resources folder it reports not-packaged unless HYPERDRIVE_AGENT_JAR is set explicitly.
 */
export function resolveLaunchConfig(options: {
  readonly env: LaunchEnv;
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  /** Electron app.getAppPath(): the desktop/ folder during development. */
  readonly appPath: string;
  /** Electron process.resourcesPath of an installed app (Batch 18). */
  readonly resourcesPath?: string | undefined;
  /** Electron app.getPath('userData'). */
  readonly userData: string;
  readonly fileExists: (path: string) => boolean;
}): LaunchConfig {
  const { env } = options;
  const explicitJar = env.HYPERDRIVE_AGENT_JAR?.trim();
  const installed = options.isPackaged && !explicitJar && options.resourcesPath ? options.resourcesPath : null;
  let jarPath: string;
  if (explicitJar) {
    if (!isAbsolute(explicitJar)) return { error: 'artifact-missing' };
    jarPath = explicitJar;
  } else if (options.isPackaged) {
    if (!installed) return { error: 'not-packaged' };
    jarPath = join(installed, 'agent', 'hyperdrive-agent.jar');
  } else {
    jarPath = resolve(options.appPath, '..', 'agent', 'target', 'hyperdrive-agent.jar');
  }
  const level = (env.HYPERDRIVE_AGENT_LOG_LEVEL ?? 'INFO').toUpperCase();
  return {
    java: installed ? bundledJava(installed, options.fileExists) : resolveJava(env, options.platform, options.fileExists),
    jarPath,
    dataDir: join(options.userData, 'agent'),
    logLevel: (LEVELS as readonly string[]).includes(level) ? (level as (typeof LEVELS)[number]) : 'INFO'
  };
}
