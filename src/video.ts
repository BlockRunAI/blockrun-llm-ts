import { resolveApiKeyAuth, requireWallet, type ApiKeyAuth } from "./api-key.js";
import { gatewayFetch } from "./gateway-fetch.js";
import { settlementSkipped } from "./receipt";
/**
 * BlockRun Video Client - Generate short AI videos via x402 micropayments.
 *
 * SECURITY NOTE - Private Key Handling:
 * Your private key NEVER leaves your machine. Here's what happens:
 * 1. Key stays local - only used to sign an EIP-712 typed data message
 * 2. Only the SIGNATURE is sent in the PAYMENT-SIGNATURE header
 * 3. BlockRun verifies the signature on-chain via Coinbase CDP facilitator
 *
 * Async flow (client-polled):
 *   POST /v1/videos/generations         -> 402 -> sign -> 202 { id, poll_url }
 *   GET  /v1/videos/generations/{id}    -> loop until status=completed
 *
 * The client signs once and replays the same PAYMENT-SIGNATURE on every poll,
 * re-signing automatically if the 600s authorization window lapses mid-poll.
 * Settlement happens only on the first completed poll, so upstream failure or
 * a client timeout alone cannot establish the final billing status.
 *
 * Usage:
 *   import { VideoClient } from '@blockrun/llm';
 *
 *   const client = new VideoClient({ privateKey: '0x...' });
 *   const result = await client.generate('a red apple slowly spinning on a wooden table');
 *   console.log(result.data[0].url);            // permanent MP4 URL
 *   console.log(result.data[0].duration_seconds);
 */

import { privateKeyToAccount } from "viem/accounts";
import type { Account } from "viem/accounts";
import {
  type VideoClientOptions,
  type VideoResponse,
  type VideoGenerateOptions,
  type Spending,
  type PaymentRequired,
  APIError,
  PaymentError,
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
  isPaymentReplay,
  paymentRejectedErrorFromBody,
  resolveMaxCostPerCall,
  resolvePollUrlOnOrigin,
} from "./validation";

const DEFAULT_API_URL = "https://blockrun.ai/api";
const DEFAULT_MODEL = "xai/grok-imagine-video";
// Per-HTTP-call timeout (submit or poll). Total budget for a generate() is
// `DEFAULT_GENERATE_BUDGET_MS` below, independent of this.
const DEFAULT_TIMEOUT = 120_000;
const POLL_INTERVAL_MS = 5_000;
// 15 min: generation itself is 1-3 min, but the upstream pipeline can lag the
// status read-path several minutes behind actual completion (observed: video
// done in 100s, status flipped ~7.5min later). Jobs stay claimable ~48h, so a
// patient default beats a premature give-up.
const DEFAULT_GENERATE_BUDGET_MS = 900_000;
// Advertised signed-auth window. Server default is 300s; we bump to 600s so
// the signature stays valid across the async polling window. Budgets longer
// than this window are handled by re-signing mid-poll (see submitAndPoll).
const MAX_TIMEOUT_SECONDS = 600;
// Max mid-poll re-signs after a 402 (signature expiry). A fresh signature
// that 402s again means a genuine payment problem, not expiry.
const MAX_POLL_RESIGNS = 2;
// A mid-poll 402 is read as expiry once the authorization is within this many
// seconds of its validBefore. The Base gateway stops verifying an authorization
// with less than 120s left (`PAYMENT_WINDOW_TOO_SHORT`, blockrun's
// DEFAULT_MIN_AUTH_WINDOW_SECONDS; specs/media.md IMAGE-029: "stops verifying
// about 480s after signing" a 600s one), so a 402 arrives with ~115-120s left;
// 180s is that floor plus room for a gateway clock running ahead of ours.
// Inside the window the client still waits for validBefore to pass before it
// signs again (at most ~180s of a 900s budget), so two authorizations are never
// live at once. A 402 earlier than that, without the gateway's own
// window-too-short code, is a refusal, not an expiry, and is raised.
const RESIGN_EXPIRY_WINDOW_SECONDS = 180;
/** The gateway's code for "this authorization has too little time left to verify". */
const PAYMENT_WINDOW_TOO_SHORT = "PAYMENT_WINDOW_TOO_SHORT";

/**
 * Whether a 402 body is the gateway's minimum-remaining-window refusal: an
 * expiry signal, not a payment problem. The code arrives as `code`, or as the
 * prefix of `error` / `details` / `message` (blockrun's explainVerifyFailure
 * keeps it verbatim).
 */
function isWindowTooShort(body: Record<string, unknown>): boolean {
  if (body.code === PAYMENT_WINDOW_TOO_SHORT) return true;
  return ["error", "details", "message"].some(
    (key) => typeof body[key] === "string" && (body[key] as string).includes(PAYMENT_WINDOW_TOO_SHORT)
  );
}

/** The `validBefore` (unix seconds) of a signed EVM payment payload, or undefined. */
function signedValidBefore(paymentPayload: string): number | undefined {
  try {
    const decoded = JSON.parse(atob(paymentPayload)) as {
      payload?: { authorization?: { validBefore?: string } };
    };
    const value = Number(decoded.payload?.authorization?.validBefore);
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * BlockRun Video Generation Client.
 *
 * Supports xAI Grok Imagine Video and ByteDance Seedance (1.5 Pro /
 * 2.0 Fast / 2.0 Pro) with automatic x402 micropayments on Base.
 */
export class VideoClient {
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

  constructor(options: VideoClientOptions = {}) {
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
   * Generate a short video clip from a text prompt (or text + image).
   *
   * Submits an async job, then polls until the video is ready. Typical total
   * wall-time is 60-180s, but upstream status can lag several minutes behind
   * actual completion. If upstream runs past the budget (default 15min),
   * throws with the existing poll URL; check billing before submitting again.
   *
   * @param prompt - Text description of the video
   * @param options - Optional generation parameters
   */
  async generate(
    prompt: string,
    options?: VideoGenerateOptions & { budgetMs?: number }
  ): Promise<VideoResponse> {
    if (options?.imageUrl && options?.realFaceAssetId) {
      throw new Error(
        "imageUrl and realFaceAssetId are mutually exclusive; pass at most one."
      );
    }
    if (options?.realFaceAssetId && !/^ta_[A-Za-z0-9]+$/.test(options.realFaceAssetId)) {
      throw new Error(
        "realFaceAssetId must be a Token360 asset id matching 'ta_[A-Za-z0-9]+' (e.g. 'ta_abc123xyz')"
      );
    }
    if (options?.lastFrameUrl && !options?.imageUrl) {
      throw new Error(
        "lastFrameUrl requires imageUrl: imageUrl seeds the FIRST frame and lastFrameUrl the FINAL frame — send both."
      );
    }
    if (options?.lastFrameUrl && options?.realFaceAssetId) {
      throw new Error(
        "lastFrameUrl and realFaceAssetId are mutually exclusive; first-and-last-frame uses imageUrl + lastFrameUrl."
      );
    }
    if (options?.referenceImageUrls?.length) {
      if (options.imageUrl || options.lastFrameUrl || options.realFaceAssetId) {
        throw new Error(
          "referenceImageUrls is mutually exclusive with imageUrl, lastFrameUrl, and realFaceAssetId."
        );
      }
      const imageLimit = options.model?.replace(/^bytedance\//, "") === "seedance-2.5" ? 30 : 9;
      if (options.referenceImageUrls.length > imageLimit) {
        throw new Error(`referenceImageUrls accepts at most ${imageLimit} images.`);
      }
    }

    // Reference-to-video (Seedance 2.0): video/audio clips are their own mode,
    // like referenceImageUrls — never mixed with frame seeds. Mirrors the
    // gateway's pre-payment checks so a bad request fails before the 402.
    for (const [field, clips] of [
      ["referenceVideos", options?.referenceVideos],
      ["referenceAudios", options?.referenceAudios],
    ] as const) {
      if (clips === undefined) continue;
      if (clips.length < 1 || clips.length > 3) {
        throw new Error(`${field} accepts 1 to 3 clips.`);
      }
      for (const clip of clips) {
        if (typeof clip?.url !== "string" || !/^https?:\/\//i.test(clip.url)) {
          throw new Error(`${field} URLs must be http(s).`);
        }
        if (clip.role !== undefined && clip.role !== "reference") {
          throw new Error(`${field} role must be "reference" (or omitted).`);
        }
      }
    }
    if (options?.referenceVideos?.length || options?.referenceAudios?.length) {
      if (options.imageUrl || options.lastFrameUrl || options.realFaceAssetId) {
        throw new Error(
          "referenceVideos / referenceAudios are mutually exclusive with imageUrl, lastFrameUrl, and realFaceAssetId; combine them with referenceImageUrls instead."
        );
      }
      if (options.referenceAudios?.length && !options.referenceImageUrls?.length && !options.referenceVideos?.length) {
        throw new Error("referenceAudios requires referenceImageUrls or referenceVideos.");
      }
    }

    const body: Record<string, unknown> = {
      model: options?.model || DEFAULT_MODEL,
      prompt,
    };
    if (options?.imageUrl) body.image_url = options.imageUrl;
    if (options?.lastFrameUrl) body.last_frame_url = options.lastFrameUrl;
    if (options?.referenceImageUrls?.length) body.reference_image_urls = options.referenceImageUrls;
    if (options?.realFaceAssetId) body.real_face_asset_id = options.realFaceAssetId;
    if (options?.durationSeconds !== undefined) body.duration_seconds = options.durationSeconds;
    // ── Token360 / Seedance passthroughs (gateway silently ignores for xAI) ─
    if (options?.aspectRatio) body.aspect_ratio = options.aspectRatio;
    if (options?.resolution) body.resolution = options.resolution;
    if (options?.generateAudio !== undefined) body.generate_audio = options.generateAudio;
    if (options?.seed !== undefined) body.seed = options.seed;
    if (options?.watermark !== undefined) body.watermark = options.watermark;
    if (options?.returnLastFrame !== undefined) body.return_last_frame = options.returnLastFrame;
    if (options?.referenceVideos !== undefined) body.reference_videos = options.referenceVideos;
    if (options?.referenceAudios !== undefined) body.reference_audios = options.referenceAudios;
    if (options?.bitrateMode !== undefined) body.bitrate_mode = options.bitrateMode;
    if (options?.outputFormat !== undefined) body.output_format = options.outputFormat;
    if (options?.cameraFixed !== undefined) body.camera_fixed = options.cameraFixed;
    if (options?.safetyIdentifier !== undefined) body.safety_identifier = options.safetyIdentifier;
    if (options?.inputType !== undefined) body.input_type = options.inputType;

    const budgetMs = options?.budgetMs ?? DEFAULT_GENERATE_BUDGET_MS;
    return this.submitAndPoll(body, budgetMs);
  }

  /**
   * Generate a video from a standard Seedance `content[]` body.
   *
   * Targets the gateway's `POST /v1/videos` endpoint, which accepts the
   * mainstream multimodal `content` array used by other Seedance APIs. Items
   * may carry a `role` — `first_frame`, `last_frame`, `reference_image`,
   * `reference_video`, `reference_audio` — which the gateway maps to the same
   * validated fields as {@link generate}; a role-less single image keeps its
   * first-frame meaning — so callers already holding a
   * `content[]`-shaped request can submit it unchanged. The gateway validates
   * unsupported inputs *before* charging, then delegates to the same x402
   * submit+poll pipeline as {@link generate}.
   *
   * Most SDK users should prefer {@link generate} (structured options like
   * `imageUrl` / `lastFrameUrl`) — this exists for migrating existing
   * `content[]` payloads with no reshaping.
   *
   * @param content - The Seedance `content` array, e.g.
   *   `[{ type: "text", text: "a red apple spinning" }]` or a text item plus
   *   `{ type: "image_url", image_url: { url: "https://..." } }`.
   * @param options - `model`, `budgetMs`, plus the same camelCase render options
   *   as {@link generate} (`durationSeconds`, `aspectRatio`, `resolution`,
   *   `generateAudio`, `seed`, `watermark`, `returnLastFrame`, `bitrateMode`,
   *   `outputFormat`, `cameraFixed`, `safetyIdentifier`, `inputType`). These are mapped
   *   to the gateway's snake_case fields for you. Any other keys you pass are
   *   forwarded verbatim (use snake_case for those, since the gateway reads
   *   snake_case only).
   */
  async generateFromContent(
    content: Array<Record<string, unknown>>,
    options?: {
      model?: string;
      budgetMs?: number;
      durationSeconds?: number;
      aspectRatio?: string;
      resolution?: string;
      generateAudio?: boolean;
      seed?: number;
      watermark?: boolean;
      returnLastFrame?: boolean;
      bitrateMode?: "standard" | "high";
      outputFormat?: "mp4" | "mov";
      cameraFixed?: boolean;
      safetyIdentifier?: string;
      inputType?: "text" | "image" | "first_last_frame" | "reference";
    } & Record<string, unknown>
  ): Promise<VideoResponse> {
    if (!Array.isArray(content) || content.length === 0) {
      throw new Error("content must be a non-empty array of Seedance content items.");
    }

    const {
      model,
      budgetMs,
      durationSeconds,
      aspectRatio,
      resolution,
      generateAudio,
      seed,
      watermark,
      returnLastFrame,
      bitrateMode,
      outputFormat,
      cameraFixed,
      safetyIdentifier,
      inputType,
      ...extra
    } = options ?? {};

    // Spread unknown keys FIRST so the validated positional `content` (and the
    // mapped options below) always win — a stray `content`/`model` inside
    // options can't clobber the real arguments. Then map the known camelCase
    // render options to the snake_case the gateway actually reads (matches
    // generate()); these take precedence over any snake_case passed in extra.
    const body: Record<string, unknown> = { ...extra, content };
    if (model !== undefined) body.model = model;
    if (durationSeconds !== undefined) body.duration_seconds = durationSeconds;
    if (aspectRatio !== undefined) body.aspect_ratio = aspectRatio;
    if (resolution !== undefined) body.resolution = resolution;
    if (generateAudio !== undefined) body.generate_audio = generateAudio;
    if (seed !== undefined) body.seed = seed;
    if (watermark !== undefined) body.watermark = watermark;
    if (returnLastFrame !== undefined) body.return_last_frame = returnLastFrame;
    if (bitrateMode !== undefined) body.bitrate_mode = bitrateMode;
    if (outputFormat !== undefined) body.output_format = outputFormat;
    if (cameraFixed !== undefined) body.camera_fixed = cameraFixed;
    if (safetyIdentifier !== undefined) body.safety_identifier = safetyIdentifier;
    if (inputType !== undefined) body.input_type = inputType;

    return this.submitAndPoll(body, budgetMs ?? DEFAULT_GENERATE_BUDGET_MS, "/v1/videos");
  }

  // --------------------------------------------------------------------
  // Internal: async submit + poll
  // --------------------------------------------------------------------

  private async submitAndPoll(
    body: Record<string, unknown>,
    budgetMs: number,
    submitPath: string = "/v1/videos/generations"
  ): Promise<VideoResponse> {
    const submitUrl = `${this.apiUrl}${submitPath}`;

    // Step 1: 402 with payment requirements
    const resp402 = await this.fetchWithTimeout(submitUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (this.apiAuth) return this.apiAuth.poll<VideoResponse>(resp402, budgetMs, POLL_INTERVAL_MS);

    if (resp402.status !== 402) {
      await this.throwApiError(resp402, "Expected 402 on first POST");
    }

    let { payload: paymentPayload, details } = await this.signFromChallenge(
      resp402,
      submitUrl
    );
    // The terms the job was submitted (and will settle) on; every re-sign must match them.
    const submitTerms = details;

    // Step 2: submit with payment -> 202 { id, poll_url }
    const submitResp = await this.fetchWithTimeout(submitUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PAYMENT-SIGNATURE": paymentPayload,
      },
      body: JSON.stringify(body),
    });

    if (submitResp.status === 402) {
      throw await buildPaymentRejectedError(submitResp);
    }
    if (submitResp.status !== 200 && submitResp.status !== 202) {
      await this.throwApiError(submitResp, "Submit failed");
    }

    const submitData = (await submitResp.json()) as {
      id?: string;
      poll_url?: string;
      status?: string;
    };
    if (!submitData.id || !submitData.poll_url) {
      throw new APIError(
        "Submit response missing id/poll_url",
        submitResp.status,
        { response: submitData }
      );
    }

    const pollUrl = this.absolute(submitData.poll_url);

    // Step 3: poll with the same PAYMENT-SIGNATURE until completed. The
    // signed authorization is valid for MAX_TIMEOUT_SECONDS (600s); when a
    // poll 402s after that window, we fetch a fresh challenge from the same
    // poll_url and re-sign with the same wallet — the gateway enforces wallet
    // binding, not signature equality, so a fresh signature is accepted.
    const deadline = Date.now() + budgetMs;
    let lastStatus = submitData.status || "queued";
    let resignsLeft = MAX_POLL_RESIGNS;

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

      const pollResp = await this.fetchWithTimeout(pollUrl, {
        method: "GET",
        headers: { "PAYMENT-SIGNATURE": paymentPayload },
      });

      let pollData: Record<string, unknown> = {};
      try {
        pollData = (await pollResp.json()) as Record<string, unknown>;
      } catch {
        /* keep empty */
      }

      lastStatus = (pollData.status as string) || lastStatus;

      if (pollResp.status === 202 && (lastStatus === "queued" || lastStatus === "in_progress")) {
        continue;
      }

      if (lastStatus === "failed") {
        throw new APIError(
          `Upstream generation failed: ${(pollData.error as string) || "unknown"}`,
          pollResp.status,
          sanitizeErrorResponse(pollData)
        );
      }

      // Terminal success is keyed on status, NOT the HTTP code — the gateway
      // settles the moment a poll reports completed, so coupling success to a
      // literal 200 would spin to the deadline (and report "not charged") on a
      // completed-but-non-200 poll the caller was already charged for.
      if (lastStatus === "completed") {
        const data = pollData as unknown as VideoResponse;
        // Account the actual settled amount (micro-USDC from the signed 402),
        // not a hardcoded per-second rate. Seedance is flat-token priced, so
        // the old xAI formula misreported every non-Grok video.
        // A skipped settlement (X-Settlement-Skipped / X-Payment-Waived) moved nothing: book nothing.
        if (!settlementSkipped(pollResp)) {
          this.sessionCalls++;
          this.sessionTotalUsd += Number(details.amount) / 1e6;
        }
        const txHash =
          pollResp.headers.get("x-payment-receipt") ||
          pollResp.headers.get("X-Payment-Receipt");
        if (txHash) data.txHash = txHash;
        return data;
      }

      if (pollResp.status === 402) {
        // PAYMENT_REPLAY is never an expiry: the authorization was already
        // used, and a fresh signature here can be a second charge. Surface it
        // with its recovery fields, sign nothing.
        if (isPaymentReplay(pollData)) {
          throw paymentRejectedErrorFromBody(pollData, pollResp.status, { replay: true });
        }
        // Mid-poll 402 = the signed authorization expired (600s window) on a
        // budget longer than that. Re-challenge + re-sign and keep going. A
        // fresh signature that 402s again is a genuine payment problem.
        //
        // A 402 is read as expiry when the gateway says so
        // (PAYMENT_WINDOW_TOO_SHORT: under its 120s verify floor) or when the
        // authorization is within RESIGN_EXPIRY_WINDOW_SECONDS of validBefore.
        // Either way its successor is signed only once validBefore has passed:
        // signing while it is still live would leave two spendable
        // authorizations for one job. Any other 402 is a refusal.
        const validBefore = signedValidBefore(paymentPayload);
        if (
          resignsLeft > 0 &&
          validBefore !== undefined &&
          (isWindowTooShort(pollData) ||
            Date.now() / 1000 >= validBefore - RESIGN_EXPIRY_WINDOW_SECONDS)
        ) {
          resignsLeft--;
          const untilExpiredMs = (validBefore + 1) * 1000 - Date.now();
          if (untilExpiredMs > 0) {
            if (Date.now() + untilExpiredMs >= deadline) break;
            await new Promise((r) => setTimeout(r, untilExpiredMs));
          }
          const challenge = await this.fetchWithTimeout(pollUrl, { method: "GET" });
          if (challenge.status === 402) {
            // The successor must pay the same amount to the same payee on the
            // same network as the submit: a re-sign renews the job's payment,
            // it never takes new terms.
            ({ payload: paymentPayload, details } = await this.signFromChallenge(
              challenge,
              pollUrl,
              submitTerms
            ));
            continue;
          }
        }
        // A fresh signature that 402s again: the gateway's reason, not a guess.
        throw paymentRejectedErrorFromBody(pollData, pollResp.status);
      }

      if (pollResp.status !== 200 && pollResp.status !== 202 && pollResp.status !== 504) {
        await this.throwApiError(pollResp, "Poll failed");
      }
      // 504 on poll = transient upstream hiccup; retry
    }

    throw new APIError(
      `Video generation did not complete within ${Math.round(budgetMs / 1000)}s ` +
        `(last status: ${lastStatus}). A polling timeout does not confirm billing status. ` +
        `Resume the existing poll_url using the same account or wallet; check ` +
        `account Activity or wallet receipts before submitting another job.`,
      504,
      { id: submitData.id, last_status: lastStatus, poll_url: pollUrl }
    );
  }

  /**
   * Parse an x402 challenge response and sign a payment payload for it.
   * Used for the initial submit AND for mid-poll re-signing after the 600s
   * authorization window lapses on long polls.
   */
  private async signFromChallenge(
    resp402: Response,
    fallbackUrl: string,
    mustMatch?: ReturnType<typeof extractPaymentDetails>
  ): Promise<{ payload: string; details: ReturnType<typeof extractPaymentDetails> }> {
    const paymentRequired = await this.extractPaymentRequired(resp402);
    const details = extractPaymentDetails(paymentRequired);
    if (
      mustMatch &&
      (details.amount !== mustMatch.amount ||
        (details.network || "eip155:8453") !== (mustMatch.network || "eip155:8453") ||
        String(details.recipient).toLowerCase() !== String(mustMatch.recipient).toLowerCase())
    ) {
      throw new PaymentError(
        `Refusing to re-sign: the poll's payment challenge asks for ${details.amount} to ${details.recipient} ` +
          `on ${details.network}, but the job was submitted for ${mustMatch.amount} to ${mustMatch.recipient} ` +
          `on ${mustMatch.network}. Nothing new was signed. Resume the job by polling its poll_url ` +
          `with the same wallet before submitting again.`
      );
    }
    const payload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: details.resource?.url || fallbackUrl,
        resourceDescription: details.resource?.description || "BlockRun Video Generation",
        // Ensure signed auth covers as much of the polling window as allowed.
        // Capped at MAX_AUTHORIZATION_SECONDS by the signer.
        maxTimeoutSeconds: Math.max(details.maxTimeoutSeconds || 0, MAX_TIMEOUT_SECONDS),
        extra: details.extra,
        maxAmount: this.maxAmount,
      }
    );
    return { payload, details };
  }

  /** The job's poll URL, on the API origin or refused before any request. */
  private absolute(url: string): string {
    return resolvePollUrlOnOrigin(url, this.apiUrl);
  }

  private async extractPaymentRequired(resp: Response): Promise<PaymentRequired> {
    const header = resp.headers.get("payment-required");
    if (header) return parsePaymentRequired(header);
    try {
      const body = (await resp.json()) as Record<string, unknown>;
      if (body && (body.x402Version !== undefined || body.accepts !== undefined)) {
        return body as unknown as PaymentRequired;
      }
    } catch {
      /* fall through */
    }
    throw new PaymentError("402 response but no payment requirements found");
  }

  private async throwApiError(resp: Response, prefix: string): Promise<never> {
    let errorBody: unknown;
    try {
      errorBody = await resp.json();
    } catch {
      errorBody = { error: "Request failed" };
    }
    throw new APIError(
      `${prefix}: HTTP ${resp.status}`,
      resp.status,
      sanitizeErrorResponse(errorBody)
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

export default VideoClient;
