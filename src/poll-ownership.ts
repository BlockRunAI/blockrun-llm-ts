/**
 * Proof of job ownership for Solana async media polls, WITHOUT a payment.
 *
 * On Solana a signed payment is a transaction pinned to a recent blockhash
 * (~60-90s of life), so polling a multi-minute job with x402 meant signing a
 * fresh payment on every poll. sol.blockrun.ai also accepts this proof instead:
 * the wallet that paid the submit POST signs a short text message naming the
 * job with its ed25519 key. No transaction, no blockhash, nothing a facilitator
 * can settle.
 *
 *   message   = "blockrun-poll:v1:<kind>:<job id from the poll_url path>:<unix seconds>"
 *   headers   x-poll-wallet:    base58 32-byte public key of the submitting wallet
 *             x-poll-timestamp: the <unix seconds> in the message
 *             x-poll-signature: base58 64-byte ed25519 signature over the UTF-8 message
 *
 * Mirrors sol's `src/lib/poll-ownership.ts`; the server accepts a timestamp
 * within ±300s of its clock, so a fresh proof is signed for every poll.
 * Solana (sol.blockrun.ai) only — the Base gateway does not read these headers.
 */
import { createPrivateKey, createPublicKey, sign as ed25519Sign } from "crypto";
import { bs58 } from "./bs58";

/** The job types the gateway accepts a poll proof for. Music jobs are `audio`. */
export type PollKind = "video" | "audio" | "image";

export const POLL_AUTH_HEADERS = {
  wallet: "x-poll-wallet",
  timestamp: "x-poll-timestamp",
  signature: "x-poll-signature",
} as const;

/** The exact string the wallet signs. Byte-for-byte what the gateway verifies. */
export function pollAuthMessage(kind: PollKind, jobId: string, timestampS: number): string {
  return `blockrun-poll:v1:${kind}:${jobId}:${timestampS}`;
}

/**
 * The job id the gateway verifies the proof against: the last path segment of
 * `poll_url`, URL-decoded (the route reads `decodeURIComponent(params.id)`).
 * The query string (video's signed `?model=&duration=&sig=`) is not part of it.
 */
export function pollJobIdFromUrl(pollUrl: string): string {
  const path = new URL(pollUrl, "https://placeholder.invalid").pathname.replace(/\/+$/, "");
  const segment = path.slice(path.lastIndexOf("/") + 1);
  if (!segment) throw new Error(`poll_url has no job id segment: ${pollUrl}`);
  return decodeURIComponent(segment);
}

/** sol's POLL_AUTH_MAX_SKEW_S: how far a proof's timestamp may sit from the gateway's clock. */
export const POLL_AUTH_MAX_SKEW_S = 300;

/**
 * The smallest skew {@link PollClock} corrects for. A Date header has
 * one-second resolution and arrives after a network trip, so a smaller offset
 * is noise; anything under it is far inside {@link POLL_AUTH_MAX_SKEW_S}.
 */
const POLL_CLOCK_MIN_CORRECTION_MS = 60_000;

/**
 * Dates ownership proofs on the gateway's clock rather than the local one.
 *
 * A local clock more than {@link POLL_AUTH_MAX_SKEW_S} off makes the gateway
 * refuse every proof as stale, which would push a job onto pay-per-poll for
 * nothing. Every response carries the gateway's clock in its `Date` header
 * (the paid submit's included), so the first proof is already corrected.
 * Mirrors the Go SDK's pollClock.
 */
export class PollClock {
  private offsetMs = 0;

  /** The local time shifted onto the gateway's clock, in ms. */
  now(): number {
    return Date.now() + this.offsetMs;
  }

  /**
   * Read a response's `Date` header and report whether the correction
   * changed. Offsets under a minute count as none, so a well-synced machine
   * signs exactly as before.
   */
  observe(headers: Headers | undefined): boolean {
    const raw = headers?.get("date");
    if (!raw) return false;
    const served = Date.parse(raw);
    if (!Number.isFinite(served)) return false;
    let offset = Math.round((served - Date.now()) / 1000) * 1000;
    if (Math.abs(offset) < POLL_CLOCK_MIN_CORRECTION_MS) offset = 0;
    if (Math.abs(offset - this.offsetMs) < POLL_CLOCK_MIN_CORRECTION_MS / 2) return false;
    this.offsetMs = offset;
    return true;
  }
}

/**
 * How to fetch a job by hand once the SDK has stopped following it: the poll
 * URL, the job id the proof signs, and the exact proof. The SDK has no public
 * resume call, so this is the way back to a job that is already paid for.
 */
export function pollProofResumeSteps(kind: PollKind, jobId: string, pollUrl: string): string {
  const steps =
    `To resume job ${jobId}: GET ${pollUrl} with headers ${POLL_AUTH_HEADERS.wallet} (the paying wallet's ` +
    `base58 public key), ${POLL_AUTH_HEADERS.timestamp} (unix seconds, within ${POLL_AUTH_MAX_SKEW_S}s of the ` +
    `gateway's clock: check this machine's clock) and ${POLL_AUTH_HEADERS.signature} (base58 ed25519 ` +
    `signature by that wallet over "${pollAuthMessage(kind, jobId, 0).replace(/:0$/, ":<unix seconds>")}"). ` +
    `Repeat until it answers status "completed" or "failed".`;
  return kind === "video"
    ? `${steps} When the clip is ready that GET answers 402: pay it once, from the same wallet, to receive it.`
    : steps;
}

// RFC 8410 PKCS#8 prefix for an Ed25519 private key; the 32-byte seed follows.
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/**
 * Sign a poll-ownership proof with a Solana secret key.
 *
 * @param secretKey - the wallet's 64-byte Solana secret key (seed ‖ public key)
 *   or its 32-byte seed. The public key is derived from the seed — the same
 *   seed that signs the wallet's payments — so `x-poll-wallet` is always the
 *   address that paid the submit.
 * @param kind - `video`, `audio` (music) or `image`.
 * @param jobId - see {@link pollJobIdFromUrl}.
 * @param nowMs - clock override for tests.
 * @returns the three `x-poll-*` headers.
 */
export function signPollOwnership(
  secretKey: Uint8Array,
  kind: PollKind,
  jobId: string,
  nowMs: number = Date.now()
): Record<string, string> {
  if (secretKey.length !== 64 && secretKey.length !== 32) {
    throw new Error(`Solana secret key must be 64 bytes (or a 32-byte seed), got ${secretKey.length}`);
  }
  const seed = Buffer.from(secretKey.subarray(0, 32));
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const jwk = createPublicKey(privateKey).export({ format: "jwk" }) as { x?: string };
  if (!jwk.x) throw new Error("Could not derive the Ed25519 public key");
  const publicKey = Buffer.from(jwk.x, "base64url");

  const timestampS = Math.floor(nowMs / 1000);
  const signature = ed25519Sign(null, Buffer.from(pollAuthMessage(kind, jobId, timestampS), "utf8"), privateKey);

  return {
    [POLL_AUTH_HEADERS.wallet]: bs58.encode(publicKey),
    [POLL_AUTH_HEADERS.timestamp]: String(timestampS),
    [POLL_AUTH_HEADERS.signature]: bs58.encode(signature),
  };
}
