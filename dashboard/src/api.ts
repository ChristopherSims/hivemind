let csrf = "";
const instance = crypto.randomUUID().replaceAll("-", "");
export type Operator = {user_hash?: string; instance_hash?: string};
export let currentOperator: Operator = {};

export function operatorLabel(author?: Operator) {
  if (!author?.user_hash) return "Operator";
  if (author.user_hash !== currentOperator.user_hash) return "#" + author.user_hash.slice(0, 6).toUpperCase();
  return !author.instance_hash || author.instance_hash === currentOperator.instance_hash
    ? "YOU" : "YOU #" + author.instance_hash.slice(0, 4).toUpperCase();
}
let authorizationHandler: ((error: ApiError) => void) | null = null;

export function setCsrf(value: string) { csrf = value; }
export function setAuthorizationHandler(handler: ((error: ApiError) => void) | null) {
  authorizationHandler = handler;
}
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(`${status}: ${message}`); }
}

// Two pages opened together must not each replace the browser's session cookie.
// When Web Locks are unavailable (insecure context or older browser), fall back to a
// best-effort localStorage lease and re-check the session after creating it so a racing
// tab cannot leave this page with a CSRF token bound to another tab's session cookie.
const SESSION_LOCK_KEY = "hivemind.session.lock.v1";
const SESSION_LOCK_LEASE_MS = 4000;
const SESSION_LOCK_WAIT_MS = 5000;

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms));
}

async function withLocalStorageLock<T>(run: () => Promise<T>): Promise<T> {
  const owner = crypto.randomUUID();
  let held = false;
  const deadline = Date.now() + SESSION_LOCK_WAIT_MS;
  try {
    while (Date.now() < deadline) {
      if (typeof localStorage === "undefined") break;
      const now = Date.now();
      let current: {owner?: unknown; expires?: unknown} | null = null;
      let raw: string | null = null;
      try { raw = localStorage.getItem(SESSION_LOCK_KEY); } catch { break; }
      if (raw) {
        try { current = JSON.parse(raw) as {owner?: unknown; expires?: unknown}; }
        catch { current = null; }
      }
      const expired = !current || typeof current.expires !== "number" || current.expires <= now;
      if (!expired) {
        await sleep(25 + Math.floor(Math.random() * 25));
        continue;
      }
      const record = JSON.stringify({owner, expires: now + SESSION_LOCK_LEASE_MS});
      try { localStorage.setItem(SESSION_LOCK_KEY, record); } catch { break; }
      let confirmed = false;
      try { confirmed = localStorage.getItem(SESSION_LOCK_KEY) === record; } catch { /* ignore */ }
      if (confirmed) { held = true; break; }
    }
  } catch { /* storage denied: proceed with reconciliation only */ }
  try {
    return await run();
  } finally {
    if (held) {
      try {
        const raw = localStorage.getItem(SESSION_LOCK_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as {owner?: unknown};
          if (parsed.owner === owner) localStorage.removeItem(SESSION_LOCK_KEY);
        }
      } catch { /* ignore */ }
    }
  }
}

export async function openBrowserSession(credential?: string) {
  type Session = {role: string; csrf_token: string} & Operator;
  async function reconcile(created: Session): Promise<Session> {
    try {
      const current = await api<Session>("session");
      if (current && typeof current.csrf_token === "string" && current.csrf_token) return current;
    } catch { /* keep the created session when the re-check cannot read it */ }
    return created;
  }
  async function open() {
    try { return await api<Session>("session"); }
    catch {
      const created = await api<Session>("session", "POST", {}, credential);
      return reconcile(created);
    }
  }
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return locks ? locks.request("hivemind.session", open) : withLocalStorageLock(open);
}

export type ApiOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  // Action-level 403s (for example a role limit on one endpoint) should render inline
  // instead of tearing down the whole dashboard session. 401 always revokes.
  skipForbiddenRevocation?: boolean;
};

/**
 * Raw-body request for the one upload that cannot ride JSON (media clips).
 *
 * Same auth, CSRF, idempotency, and error handling as `api`; the body is sent
 * verbatim with its real content type instead of being JSON-encoded.
 */
export async function sendRaw<T>(path: string, body: Blob, contentType: string,
  idempotencyKey?: string): Promise<T> {
  const onAuthorizationError = authorizationHandler;
  const response = await fetch(`/v1/${path}`, {
    method: "POST", credentials: "same-origin", body,
    headers: {
      "Content-Type": contentType,
      "X-Hivemind-Instance": instance,
      ...(csrf ? {"X-CSRF-Token": csrf} : {}),
      "Idempotency-Key": idempotencyKey ?? crypto.randomUUID(),
    },
  });
  let result: {data?: T; error?: {message?: string; code?: string}} = {};
  try { result = await response.json(); } catch { /* a non-JSON error body is still an error */ }
  if (!response.ok) {
    const error = new ApiError(response.status, result.error?.message ?? "Upload failed",
      result.error?.code);
    if (response.status === 401 || response.status === 403) onAuthorizationError?.(error);
    throw error;
  }
  return result.data as T;
}

export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  token?: string,
  idempotencyKey?: string,
  options?: ApiOptions,
): Promise<T> {
  // Capture the request's access context, not the handler of a later project/session.
  const onAuthorizationError = authorizationHandler;
  const timeoutMs = options?.timeoutMs ?? 30_000;
  let signal = options?.signal;
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" && timeoutMs > 0) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    signal = signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([signal, timeoutSignal])
      : (signal ?? timeoutSignal);
  }
  const response = await fetch(`/v1/${path}`, {
    method, credentials: "same-origin", signal,
    headers: {
      "Content-Type": "application/json",
      "X-Hivemind-Instance": instance,
      ...(csrf ? {"X-CSRF-Token": csrf} : {}),
      ...(token ? {Authorization: `Bearer ${token}`} : {}),
      ...(method !== "GET" ? {"Idempotency-Key": idempotencyKey ?? crypto.randomUUID()} : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) {
    return undefined as T;
  }
  let result;
  try { result = await response.json(); }
  catch (error) { if (response.ok) throw error; result = {}; }
  if (!response.ok) {
    const error = new ApiError(response.status, result.error?.message ?? "Request failed", result.error?.code);
    if (response.status === 401
        || (response.status === 403 && !options?.skipForbiddenRevocation)) {
      onAuthorizationError?.(error);
    }
    throw error;
  }
  if (path === "session" || path === "phone-pairing/redeem") {
    const identity = result.data as Operator | undefined;
    currentOperator = {user_hash: identity?.user_hash, instance_hash: identity?.instance_hash};
  }
  return result.data as T;
}
