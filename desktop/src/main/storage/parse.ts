import type { FileKind, FilePage, StorageFile } from '../../shared/storage';
import { isValidContinuation, isValidDirectory, PROVIDER_FILE_ID } from '../../shared/storage';

/**
 * Strict parsers for the agent's file-listing responses (Batch 14; formerly the backend's). Each copies only known fields, so anything
 * unexpected (including any token-like field a buggy backend might add) never reaches the renderer.
 */

export class StorageResponseError extends Error {
  constructor() {
    super('Storage response had an unexpected shape');
    this.name = 'StorageResponseError';
  }
}

type Json = Record<string, unknown>;

function object(value: unknown): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new StorageResponseError();
  return value as Json;
}

function str(v: Json, key: string): string {
  const value = v[key];
  if (typeof value !== 'string') throw new StorageResponseError();
  return value;
}

function optStr(v: Json, key: string, max = 2048): string | null {
  const value = v[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > max) throw new StorageResponseError();
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw new StorageResponseError();
  return value as T;
}

const KINDS: readonly FileKind[] = ['FILE', 'FOLDER', 'SHORTCUT', 'PROVIDER_DOCUMENT'];

export function parseFile(value: unknown): StorageFile {
  const v = object(value);
  const providerFileId = str(v, 'providerFileId');
  if (!PROVIDER_FILE_ID.test(providerFileId)) throw new StorageResponseError();
  const size = v['sizeBytes'];
  if (size !== null && size !== undefined && (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0)) {
    throw new StorageResponseError();
  }
  const canDownload = v['canDownload'];
  if (typeof canDownload !== 'boolean') throw new StorageResponseError();
  const target = optStr(v, 'shortcutTargetId', 256);
  const locator = optStr(v, 'directoryLocator', 4096);
  return {
    providerFileId,
    name: optStr(v, 'name', 4096) ?? '',
    kind: oneOf(v['kind'], KINDS),
    mimeType: optStr(v, 'mimeType', 255),
    sizeBytes: typeof size === 'number' ? size : null,
    modifiedAt: optStr(v, 'modifiedAt', 64),
    canDownload,
    directoryLocator: locator !== null && isValidDirectory(locator) ? locator : null,
    providerRevision: optStr(v, 'providerRevision', 256),
    contentHash: optStr(v, 'contentHash', 256),
    contentHashAlgorithm: optStr(v, 'contentHashAlgorithm', 64),
    shortcutTargetId: target !== null && PROVIDER_FILE_ID.test(target) ? target : null,
    shortcutTargetMimeType: optStr(v, 'shortcutTargetMimeType', 255)
  };
}

export function parseFilePage(value: unknown): FilePage {
  const v = object(value);
  const items = v['items'];
  if (!Array.isArray(items)) throw new StorageResponseError();
  const continuation = optStr(v, 'continuation', 8192);
  if (continuation !== null && !isValidContinuation(continuation)) throw new StorageResponseError();
  return { items: items.map(parseFile), continuation };
}
