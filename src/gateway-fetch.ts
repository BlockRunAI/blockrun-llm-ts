/**
 * The one `fetch` every wallet-rail gateway request goes through.
 *
 * `fetch`'s default redirect mode (follow) is unsafe for a request that carries
 * a payment: Node's fetch forwards custom headers across origins (only
 * `Authorization` is stripped), so a 30x carries a signed `PAYMENT-SIGNATURE`
 * / `X-PAYMENT` (a live EIP-3009 authorization or Solana transaction) to
 * whatever host its `Location` names, and a 307/308 re-sends the body as well.
 * A body can carry an authorization of its own (a Polymarket deposit through
 * `BlockrunClient.post`), so the unpaid first request of an exchange is held
 * to the same rule.
 *
 * {@link gatewayFetch} follows redirects by hand (`redirect: "manual"`) and
 * only on the request's own origin, because the gateway does answer a trailing
 * slash with a same-origin 308, which a blanket `redirect: "error"` would
 * break:
 *
 * - a redirect to another origin (scheme, host or port) is refused before
 *   anything is sent there;
 * - a 307/308 is followed with the same method, headers and body;
 * - a 301/302/303 is followed only for GET/HEAD (as GET/HEAD); on any other
 *   method it is refused, since following would turn it into a bodiless GET;
 * - at most {@link MAX_REDIRECT_HOPS} redirects are followed per request;
 * - the caller's `signal` (its timeout) rides every hop.
 *
 * A refusal throws {@link RedirectRefusedError}. The account rail
 * (`ApiKeyAuth.fetch`, `redirect: "error"`) and the RPC reads (no payment)
 * do not come through here; `test/unit/paid-fetch-guard.test.ts` fails when
 * any other `fetch` appears in `src/`.
 */

import { RedirectRefusedError, withDisposition, type RedirectRefusal } from "./types";

/** The most redirects one gateway request follows. */
export const MAX_REDIRECT_HOPS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Header names that carry a signed payment, lower-cased. */
const PAYMENT_HEADERS = ["payment-signature", "x-payment"];

/** True when the headers carry a signed payment. */
function carriesPayment(headers: RequestInit["headers"]): boolean {
  if (!headers) return false;
  const h = new Headers(headers);
  return PAYMENT_HEADERS.some((name) => h.has(name));
}

/**
 * A body `fetch` can send again unchanged. An allow-list, not a deny-list: a
 * stream or an async iterable is consumed by the first send and would be
 * re-sent empty on a 307/308.
 */
function isReplayable(body: RequestInit["body"]): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body === "string") return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true;
  if (typeof FormData !== "undefined" && body instanceof FormData) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  return false;
}

/**
 * `fetch`, following redirects only on the request's own origin.
 *
 * Takes what `fetch` takes. A `Request` input is unpacked (its URL, method,
 * headers, body and signal; `init` overrides them as `fetch` would), so its
 * body can be re-sent on a 307/308.
 *
 * @throws RedirectRefusedError on a redirect it will not follow; nothing is
 *   sent to the redirect's target.
 */
export async function gatewayFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  let target: string;
  let rest: RequestInit;
  if (input instanceof Request) {
    const method = (init.method ?? input.method).toUpperCase();
    let body = init.body;
    if (body === undefined && method !== "GET" && method !== "HEAD" && input.body !== null) {
      body = await input.arrayBuffer();
    }
    target = input.url;
    rest = {
      ...init,
      method,
      headers: init.headers ?? input.headers,
      body,
      signal: init.signal ?? input.signal,
    };
  } else {
    target = input instanceof URL ? input.href : input;
    rest = init;
  }

  const paid = carriesPayment(rest.headers);
  const method = (rest.method ?? "GET").toUpperCase();
  const keepsBody = method === "GET" || method === "HEAD";
  const origin = new URL(target).origin;
  let current = target;

  const refuse = (
    response: Response,
    reason: RedirectRefusal,
    detail: string,
    location?: string
  ): never => {
    // Free the connection; the body is never read.
    response.body?.cancel().catch(() => {});
    let there = "the redirect's target";
    if (location !== undefined) there = new URL(location).host;
    const outcome = paid ? `The payment was not sent to ${there}.` : `Nothing was sent to ${there}.`;
    const err = new RedirectRefusedError(
      `Refused a ${response.status} redirect from ${current}: ${detail}. ${outcome}`,
      { reason, statusCode: response.status, from: current, location, paid }
    );
    // Only a request that carried a payment gets a disposition. An unpaid
    // request here can still belong to a call that already paid (a Solana proof
    // poll after a settled submit, a Base re-sign challenge), so "unpaid" would
    // tell a caller a retry is free when it may be a second charge. Untagged
    // reads as paid-or-in-doubt; the SDK tags genuine first-leg probes itself.
    if (paid) throw withDisposition(err, "paid-or-in-doubt");
    throw err;
  };

  for (let hops = 0; ; hops++) {
    const response = await globalThis.fetch(current, { ...rest, redirect: "manual" });
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    const location = response.headers?.get("location");
    // A 3xx without a Location is an answer, as `fetch` itself treats it.
    if (location === null || location === undefined) return response;

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      return refuse(response, "invalid_location", `its Location (${location}) is not a URL`);
    }
    if (next.origin !== origin) {
      return refuse(
        response,
        "cross_origin",
        `it points to ${next.origin}, not the request's origin ${origin}`,
        next.href
      );
    }
    const preservesMethod = response.status === 307 || response.status === 308;
    if (!preservesMethod && !keepsBody) {
      return refuse(
        response,
        "method_change",
        `following a ${response.status} would re-send the ${method} as a GET without its body`,
        next.href
      );
    }
    if (preservesMethod && !isReplayable(rest.body)) {
      return refuse(response, "unreplayable_body", "the request body is a stream or iterable and cannot be re-sent", next.href);
    }
    if (hops >= MAX_REDIRECT_HOPS) {
      return refuse(response, "too_many_redirects", `more than ${MAX_REDIRECT_HOPS} redirects`, next.href);
    }
    response.body?.cancel().catch(() => {});
    current = next.href;
  }
}
