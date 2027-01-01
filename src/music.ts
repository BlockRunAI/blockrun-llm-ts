import { resolveApiKeyAuth, requireWallet, type ApiKeyAuth } from "./api-key.js";
import { gatewayFetch } from "./gateway-fetch.js";
import { settlementSkipped } from "./receipt";
/**
 * BlockRun Music Client - Generate music tracks via x402 micropayments.
 *
 * SECURITY NOTE - Private Key Handling:
 * Your private key NEVER leaves your machine. Here's what happens:
 * 1. Key stays local - only used to sign an EIP-712 typed data message
 * 2. Only the SIGNATURE is sent in the PAYMENT-SIGNATURE header
 * 3. BlockRun verifies the signature on-chain via Coinbase CDP facilitator
 *
 * Usage:
 *   import { MusicClient } from '@blockrun/llm';
 *
 *   const client = new MusicClient({ privateKey: '0x...' });
 *   const result = await client.generate('upbeat synthwave with neon pads');
 *   console.log(result.data[0].url); // CDN URL — download within 24h
 */

import { privateKeyToAccount } from "viem/accounts";
import type { Account } from "viem/accounts";
import {
  type MusicClientOptions,
  type MusicResponse,
  type MusicGenerateOptions,
  type Spending,
  APIError,
  PaymentError,
  RedirectRefusedError,
} from "./types";
import {
  createPaymentPayload,
  parsePaymentRequired,
  extractPaymentDetails,
} from "./x402";
import {
  validatePrivateKey,
  validateApiUrl,
  sanitizeErrorResponse,
  buildPaymentRejectedError,
  paymentRejectedErrorFromBody,
  resolveMaxCostPerCall,
  resolvePollUrlOnOrigin,
} from "./validation";

const DEFAULT_API_URL = "https://blockrun.ai/api";
const DEFAULT_MODEL = "minimax/music-2.5+";
const DEFAULT_TIMEOUT = 210_000; // music gen takes 1-3 min
const POLL_INTERVAL_MS = 5_000;
const POLL_MAX_DURATION_MS = 300_000; // Tracks take 1-3 min, and POST already waited up to 60s.
const TRANSIENT_POLL_STATUSES = new Set([502, 503, 504]);

/** Fields a job response carries that a finished track's response does not. */
interface MusicJobFields {
  status?: string;
  poll_url?: string;
  error?: string;
  payment?: { tx_hash?: string };
}

/**
 * BlockRun Music Generation Client.
 *
 * Generate music tracks with automatic x402 micropayments on Base chain:
 * MiniMax Music 2.5+ (the default, full-length ~3 minute songs), Google
 * Lyria 3.5 (songs whose length follows `durationSeconds` approximately),
 * Google Lyria 3 Clip (30-second clips), or ElevenLabs Music v2.5 (exactly
 * `durationSeconds`, no lyrics).
 *
 * Pricing: per track; ElevenLabs per second of `durationSeconds` — see
 * https://blockrun.ai/models
 * Note: Generated URLs expire in ~24h — download immediately if needed.
 */
export class MusicClient {
  private _account?: Account;
  private get account(): Account { return requireWallet(this._account); }
  private apiAuth?: ApiKeyAuth;
  /** Active billing mode. */
  get authMode(): "api-key" | "wallet" { return this.apiAuth ? "api-key" : "wallet"; }
  private _privateKey?: `0x${string}`;
  private get privateKey(): `0x${string}` { return requireWallet(this._privateKey); }
  private apiUrl: string;
  private timeout: number;
  private sessionTotalUsd: number = 0;
  private sessionCalls: number = 0;

  /** `maxCostPerCall` in USDC micro-units; undefined = no limit. */
  private maxAmount?: bigint;

  constructor(options: MusicClientOptions = {}) {
    this.maxAmount = resolveMaxCostPerCall(options.maxCostPerCall);
    this.apiAuth = resolveApiKeyAuth(options);
    if (!this.apiAuth) {
      const envKey =
        typeof process !== "undefined" && process.env
          ? process.env.BLOCKRUN_WALLET_KEY || process.env.BASE_CHAIN_WALLET_KEY
          : undefined;
      const privateKey = options.privateKey || envKey;

      if (!privateKey) {
        throw new Error(
          "Private key required. Pass privateKey in options or set BLOCKRUN_WALLET_KEY environment variable."
        );
      }

      validatePrivateKey(privateKey);
      this._privateKey = privateKey as `0x${string}`;
      this._account = privateKeyToAccount(privateKey as `0x${string}`);
    }

    const apiUrl = this.apiAuth?.apiUrl || options.apiUrl || DEFAULT_API_URL;
    validateApiUrl(apiUrl);
    this.apiUrl = apiUrl.replace(/\/$/, "");

    this.timeout = options.timeout || DEFAULT_TIMEOUT;
  }

  /**
   * Generate a music track from a text prompt.
   *
   * Takes 1-3 minutes on MiniMax, ~15-60s on Lyria. Returns a CDN URL valid for ~24h.
   *
   * @param prompt - Music style, mood, or description
   * @param options - Optional generation parameters
   * @returns MusicResponse with track URL and metadata
   *
   * @example
   * const result = await client.generate('chill lo-fi beats with piano');
   * console.log(result.data[0].url); // Download this URL — expires in 24h
   *
   * @example Google Lyria 3.5, about a minute long
   * const result = await client.generate('indie pop about rain', {
   *   model: 'google/lyria-3.5',
   *   durationSeconds: 60,
   * });
   *
   * @example With lyrics
   * const result = await client.generate('upbeat pop song', {
   *   instrumental: false,
   *   lyrics: 'Hello world, this is my song...'
   * });
   */
  async generate(
    prompt: string,
    options?: MusicGenerateOptions
  ): Promise<MusicResponse> {
    const instrumental = options?.instrumental ?? true;
    const lyrics = options?.lyrics?.trim();

    if (instrumental && lyrics) {
      throw new Error("Cannot specify lyrics when instrumental is true");
    }

    const body: Record<string, unknown> = {
      model: options?.model || DEFAULT_MODEL,
      prompt,
      instrumental,
    };
    if (lyrics) body.lyrics = lyrics;
    if (options?.durationSeconds !== undefined) body.duration_seconds = options.durationSeconds;

    return this.requestWithPayment("/v1/audio/generations", body);
  }

  private async requestWithPayment(
    endpoint: string,
    body: Record<string, unknown>
  ): Promise<MusicResponse> {
    const url = `${this.apiUrl}${endpoint}`;

    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (response.status === 402) {
      return this.handlePaymentAndRetry(url, body, response);
    }

    if (!response.ok) {
      let errorBody: unknown;
      try { errorBody = await response.json(); } catch { errorBody = { error: "Request failed" }; }
      throw new APIError(`API error: ${response.status}`, response.status, sanitizeErrorResponse(errorBody));
    }

    if (this.apiAuth) return this.apiAuth.poll<MusicResponse>(response, this.timeout, 5_000);
    return response.json() as Promise<MusicResponse>;
  }

  private async handlePaymentAndRetry(
    url: string,
    body: Record<string, unknown>,
    response: Response
  ): Promise<MusicResponse> {
    let paymentHeader = response.headers.get("payment-required");

    if (!paymentHeader) {
      try {
        const respBody = (await response.json()) as Record<string, unknown>;
        if (respBody.x402 || respBody.accepts) {
          paymentHeader = btoa(JSON.stringify(respBody));
        }
      } catch { /* ignore */ }
    }

    if (!paymentHeader) {
      throw new PaymentError("402 response but no payment requirements found");
    }

    const paymentRequired = parsePaymentRequired(paymentHeader);
    const details = extractPaymentDetails(paymentRequired);

    const paymentPayload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: details.resource?.url || `${this.apiUrl}/v1/audio/generations`,
        resourceDescription: details.resource?.description || "BlockRun Music Generation",
        maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
        maxAmount: this.maxAmount,
        extra: details.extra,
      }
    );

    const retryResponse = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PAYMENT-SIGNATURE": paymentPayload,
      },
      body: JSON.stringify(body),
    });

    if (retryResponse.status === 402) {
      throw await buildPaymentRejectedError(retryResponse);
    }

    if (!retryResponse.ok) {
      let errorBody: unknown;
      try { errorBody = await retryResponse.json(); } catch { errorBody = { error: "Request failed" }; }
      throw new APIError(`API error after payment: ${retryResponse.status}`, retryResponse.status, sanitizeErrorResponse(errorBody));
    }

    const costUsd = Number(details.amount) / 1e6;
    const data = await retryResponse.json() as MusicResponse & MusicJobFields;

    // A track past the server's inline window answers 202 + poll_url. That is a
    // job pointer, not a track, and nothing has been charged yet.
    if (retryResponse.status === 202 || data.status === "queued" || data.status === "in_progress") {
      if (!data.poll_url) {
        throw new APIError(
          `Server returned ${retryResponse.status} but no poll_url to follow.`,
          retryResponse.status,
          sanitizeErrorResponse(data)
        );
      }
      return this.pollMusicJob(data.poll_url, paymentPayload, costUsd);
    }

    return this.finishPaidResponse(retryResponse, data, costUsd);
  }

  private finishPaidResponse(response: Response, data: MusicResponse, costUsd: number): MusicResponse {
    // A skipped settlement (X-Settlement-Skipped / X-Payment-Waived) moved nothing: book nothing.
    if (!settlementSkipped(response)) {
      this.sessionCalls++;
      this.sessionTotalUsd += costUsd;
    }

    const txHash = response.headers.get("x-payment-receipt");
    if (txHash) data.txHash = txHash;
    return data;
  }

  /**
   * Poll a slow track until it completes, sending the SAME payment header each
   * time: the server binds the payer to the job and settles on the first poll
   * that sees it completed.
   *
   * Network errors and 502/503/504 keep polling. A response lost on the settling
   * poll would otherwise drop a track that was paid for, and polling again returns
   * it as already settled, with no second charge.
   */
  private async pollMusicJob(
    pollPath: string,
    paymentHeader: string,
    costUsd: number
  ): Promise<MusicResponse> {
    const pollUrl = resolvePollUrlOnOrigin(pollPath, this.apiUrl);

    const startedAt = Date.now();
    while (Date.now() - startedAt < POLL_MAX_DURATION_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

      let pollResp: Response;
      try {
        pollResp = await this.fetchWithTimeout(pollUrl, {
          method: "GET",
          headers: { "PAYMENT-SIGNATURE": paymentHeader },
        });
      } catch (err) {
        if (err instanceof RedirectRefusedError) throw err;
        continue;
      }

      if (pollResp.status === 202 || TRANSIENT_POLL_STATUSES.has(pollResp.status)) continue;

      const pollBody = (await pollResp.json().catch(() => ({}))) as MusicResponse & MusicJobFields;

      // A refused payment on a poll (settlement failed, or PAYMENT_REPLAY):
      // the gateway's reason and recovery fields, never a re-sign.
      if (pollResp.status === 402) throw paymentRejectedErrorFromBody(pollBody, 402);

      if (!pollResp.ok) {
        throw new APIError(
          `API error during poll of ${pollPath}: ${pollResp.status}`,
          pollResp.status,
          sanitizeErrorResponse(pollBody)
        );
      }

      if (pollBody.status === "failed") {
        throw new APIError(
          pollBody.error || "Upstream music generation failed",
          200,
          sanitizeErrorResponse(pollBody)
        );
      }

      if (pollBody.data) {
        if (!pollBody.txHash && pollBody.payment?.tx_hash) pollBody.txHash = pollBody.payment.tx_hash;
        return this.finishPaidResponse(pollResp, pollBody, costUsd);
      }
    }

    throw new APIError(
      `Music generation did not finish within ${POLL_MAX_DURATION_MS / 1000}s. ` +
        `The job may still complete: poll poll_url with the same payment header before paying again.`,
      504,
      { error: "poll_timeout", poll_url: pollPath }
    );
  }

  private async fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);
    try {
      return await (this.apiAuth ? this.apiAuth.fetch.bind(this.apiAuth) : gatewayFetch)(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  getWalletAddress(): string {
    return this.account.address;
  }

  getSpending(): Spending {
    if (this.apiAuth) throw new Error("Account usage is available at https://user.blockrun.ai/dashboard; getSpending() tracks x402 settlements only.");
    return { totalUsd: this.sessionTotalUsd, calls: this.sessionCalls };
  }
}

export default MusicClient;
