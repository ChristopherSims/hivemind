let csrf = "";
let authorizationHandler: ((error: ApiError) => void) | null = null;

export function setCsrf(value: string) { csrf = value; }
export function setAuthorizationHandler(handler: ((error: ApiError) => void) | null) {
  authorizationHandler = handler;
}
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(`${status}: ${message}`); }
}

export type ApiOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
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
    if (response.status === 401 || response.status === 403) onAuthorizationError?.(error);
    throw error;
  }
  return result.data as T;
}
