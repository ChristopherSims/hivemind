/**
 * Preview URL admission shared by the App Viewer and the agent studio.
 *
 * The dashboard previews *operator-supplied* targets only: an https:// URL, or
 * plain http:// on a loopback host. Nothing here fetches, resolves, or
 * authorizes the target; the frame is sandboxed and receives no credentials.
 *
 * Explicit non-HTTP schemes are refused rather than coerced: turning
 * `javascript:...` or `data:...` into `https://javascript:...` would either
 * fail confusingly or silently rewrite the operator's input into a different
 * URL. Only host-like input (`example.com`, `localhost:3000`) may be given a
 * default scheme.
 */
const HTTP_URL = /^https?:\/\//i;
const SCHEME_WITH_AUTHORITY = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const LOOPBACK_START = /^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?([/?#]|$)/i;
const FOREIGN_SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):(?!\/\/)/;

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

const SCHEME_ERROR = "Only http:// on a loopback host and https:// preview URLs are allowed; "
  + "other schemes (javascript:, data:, file:, ftp:, …) are refused.";

/** True for `javascript:` / `data:` / `mailto:` style input, but not `host:port`. */
function isForeignScheme(trimmed: string): boolean {
  const match = FOREIGN_SCHEME.exec(trimmed);
  if (!match) return false;
  const prefix = match[1].toLowerCase();
  // `localhost:3000`, `127.0.0.1:5173`, and `example.com:8443` are host:port
  // forms, not schemes: a dotted prefix is a hostname.
  return prefix !== "localhost" && !prefix.includes(".");
}

export function validatePreviewUrl(raw: string): {ok: true; url: string} | {ok: false; error: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {ok: false, error: "Enter a local dev server URL (e.g. http://localhost:3000) or an https:// preview URL."};
  let candidate: string;
  if (HTTP_URL.test(trimmed)) {
    candidate = trimmed;
  } else if (SCHEME_WITH_AUTHORITY.test(trimmed) || isForeignScheme(trimmed)) {
    // ftp://, file://, ws://, javascript:, data:, mailto:, … — refused, never coerced.
    return {ok: false, error: SCHEME_ERROR};
  } else if (LOOPBACK_START.test(trimmed)) {
    candidate = `http://${trimmed}`;
  } else {
    candidate = `https://${trimmed}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {ok: false, error: "Invalid URL format."};
  }
  if (parsed.protocol === "https:") {
    return {ok: true, url: parsed.toString()};
  }
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
    return {ok: true, url: parsed.toString()};
  }
  return {
    ok: false,
    error: "Only http://localhost, http://127.0.0.1, http://[::1], or https:// URLs are allowed in previews (loopback HTTP or HTTPS).",
  };
}
