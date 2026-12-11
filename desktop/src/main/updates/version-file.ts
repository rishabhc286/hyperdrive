/**
 * The version file attached to every GitHub release (Batch 20, ADR 0012). Everything in it is
 * untrusted: versions must be plain MAJOR.MINOR.PATCH, and links only count when they point into this
 * project's own releases, so a tampered file can't send anyone to a fake download.
 */
export const RELEASES_URL = 'https://github.com/rishabhc286/hyperdrive/releases';
export const VERSION_FILE_URL = `${RELEASES_URL}/latest/download/version.json`;
export const DOWNLOAD_PAGE_URL = `${RELEASES_URL}/latest`;

export interface VersionFile {
  readonly latest: string;
  readonly minimumSupported: string;
  readonly downloadPage: string;
  readonly releaseNotes: string | null;
}

type Version = readonly [number, number, number];

export function parseVersion(value: unknown): Version | null {
  if (typeof value !== 'string') return null;
  const m = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(value);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative: a is older than b. Both must be valid versions. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new Error('invalid version');
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** The normalized address when it is inside this project's releases, otherwise null. */
export function trustedReleaseUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300) return null;
  let url: URL;
  try {
    url = new URL(value); // also resolves ".." before the check below
  } catch {
    return null;
  }
  if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) return null;
  return url.href === RELEASES_URL || url.href.startsWith(`${RELEASES_URL}/`) ? url.href : null;
}

/** Null for anything that isn't a valid version file. */
export function parseVersionFile(text: string): VersionFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const file = parsed as Record<string, unknown>;
  const { latest, minimumSupported } = file;
  if (file['schema'] !== 1 || !parseVersion(latest) || !parseVersion(minimumSupported)) return null;
  if (compareVersions(minimumSupported as string, latest as string) > 0) return null;
  return {
    latest: latest as string,
    minimumSupported: minimumSupported as string,
    downloadPage: trustedReleaseUrl(file['downloadPage']) ?? DOWNLOAD_PAGE_URL,
    releaseNotes: trustedReleaseUrl(file['releaseNotes'])
  };
}
