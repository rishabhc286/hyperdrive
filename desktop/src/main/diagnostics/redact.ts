/**
 * Batch 17 (ADR 0013): redaction applied to every log line before it is written, and again before the
 * log is copied for support. Defense in depth: the agent and the drive never log tokens, handles,
 * file names or contents; this still removes anything that looks like a secret or personal data.
 * Over-redacting is fine; leaking is not.
 */

const MAX_LINE = 2_000;

const RULES: readonly [RegExp, string][] = [
  // Authorization headers and bearer values.
  [/\bBearer\s+\S+/gi, 'Bearer [redacted]'],
  // Google access / refresh tokens, Dropbox short-lived tokens.
  [/\bya29\.[\w.-]+/g, '[redacted-token]'],
  [/\b1\/\/[\w-]{10,}/g, '[redacted-token]'],
  [/\bsl\.[\w.-]{10,}/g, '[redacted-token]'],
  // HyperDrive's own capabilities and handles (mount capability, file handles, old metadata grants).
  [/\bhd[vfm]_[\w-]{10,}/g, '[redacted-handle]'],
  // OAuth parameters in URLs or form bodies.
  [/\b(code|state|code_verifier|code_challenge|access_token|refresh_token|id_token|client_secret|token|secret)=[^&\s"']+/gi, '$1=[redacted]'],
  // The same as JSON fields.
  [
    /"(accessToken|refreshToken|sealedRefreshToken|secret|code|state|verifier|codeVerifier|clientSecret|capability|token|access_token|refresh_token|client_secret|id_token|email|displayName|name|path)"\s*:\s*"(?:[^"\\]|\\.)*"/gi,
    '"$1":"[redacted]"'
  ],
  // Email addresses (account names).
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  // The Windows user name in profile paths.
  [/\b([A-Za-z]:\\Users\\)[^\\\s"']+/gi, '$1[user]'],
  // Anything under another drive letter (the HyperDrive drive, a chosen cache folder): may name files,
  // and names may contain spaces, so everything up to a quote or the end of the line goes.
  [/\b([D-Zd-z]):\\[^"']*/g, '$1:\\[path]'],
  // Long opaque values (ids, hashes, keys, base64): not needed for support.
  [/\b[A-Za-z0-9_-]{32,}={0,2}/g, '[redacted-id]']
];

export function redactLine(line: string): string {
  let text = line.replace(/[\r\n]+/g, ' ');
  for (const [pattern, replacement] of RULES) text = text.replace(pattern, replacement);
  return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text;
}
