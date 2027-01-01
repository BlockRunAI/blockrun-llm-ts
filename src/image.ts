import { resolveApiKeyAuth, requireWallet, type ApiKeyAuth } from "./api-key.js";
import { gatewayFetch } from "./gateway-fetch.js";
/**
 * BlockRun Image Client - Generate images via x402 micropayments.
 *
 * SECURITY NOTE - Private Key Handling:
 * Your private key NEVER leaves your machine. Here's what happens:
 * 1. Key stays local - only used to sign an EIP-712 typed data message
 * 2. Only the SIGNATURE is sent in the PAYMENT-SIGNATURE header
 * 3. BlockRun verifies the signature on-chain via Coinbase CDP facilitator
 *
 * Usage:
 *   import { ImageClient } from '@blockrun/llm';
 *
 *   const client = new ImageClient({ privateKey: '0x...' });
 *   const result = await client.generate('A cute cat in space');
 *   console.log(result.data[0].url);
 */

import { privateKeyToAccount } from "viem/accounts";
import type { Account } from "viem/accounts";
import {
  type ImageClientOptions,
  type ImageResponse,
  type ImageModel,
  type ImageGenerateOptions,
  type ImageEditOptions,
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
  validateResourceUrl,
  buildPaymentRejectedError,
  paymentRejectedErrorFromBody,
  resolveMaxCostPerCall,
  resolvePollUrlOnOrigin,
} from "./validation";

const DEFAULT_API_URL = "https://blockrun.ai/api";
const DEFAULT_MODEL = "google/nano-banana";
// Image models (GET /v1/models lists the current set): openai/gpt-image-1,
//   openai/gpt-image-2, openai/gpt-image-2.5-flare, openai/gpt-image-2.5-sunburst,
//   google/nano-banana, google/nano-banana-2, google/nano-banana-pro,
//   xai/grok-imagine-image, xai/grok-imagine-image-2.0, xai/grok-imagine-image-pro,
//   bytedance/seedream-5-pro, zai/cogview-4
const DEFAULT_SIZE = "1024x1024";
const DEFAULT_TIMEOUT = 200000; // gpt-image-2 at >=1536px can take ~180s server-side; 200s gives buffer

// Async polling configuration. The server returns 202 + poll_url for slow
// models (gpt-image-2 reasoning, grok-imagine-image-pro) that don't finish
// inside the inline window. We poll the GET endpoint until status=completed.
const POLL_INTERVAL_MS = 3_000;
const POLL_MAX_DURATION_MS = 300_000; // 5 minutes — enough for the slowest known image model
const TRANSIENT_POLL_STATUSES = new Set([502, 503, 504]);

/**
 * BlockRun Image Generation Client.
 *
 * Generate images using Nano Banana (Google Gemini), DALL-E 3, GPT Image,
 * or CogView-4 (Zhipu AI) with automatic x402 micropayments on Base chain.
 */
export class ImageClient {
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

  /**
   * Initialize the BlockRun Image client.
   *
   * @param options - Client configuration options
   */
  constructor(options: ImageClientOptions = {}) {
    this.maxAmount = resolveMaxCostPerCall(options.maxCostPerCall);
    this.apiAuth = resolveApiKeyAuth(options);
    if (!this.apiAuth) {
      // Get private key from options or environment variable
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

      // Validate private key format
      validatePrivateKey(privateKey);

      // Store private key for signing (never transmitted)
      this._privateKey = privateKey as `0x${string}`;

      // Initialize wallet account (key stays local, never transmitted)
      this._account = privateKeyToAccount(privateKey as `0x${string}`);
    }

    // Validate and set API URL
    const apiUrl = this.apiAuth?.apiUrl || options.apiUrl || DEFAULT_API_URL;
    validateApiUrl(apiUrl);
    this.apiUrl = apiUrl.replace(/\/$/, "");

    this.timeout = options.timeout || DEFAULT_TIMEOUT;
  }

  /**
   * Generate an image from a text prompt.
   *
   * @param prompt - Text description of the image to generate
   * @param options - Optional generation parameters
   * @returns ImageResponse with generated image URLs
   *
   * @example
   * const result = await client.generate('A sunset over mountains');
   * console.log(result.data[0].url);
   */
  async generate(
    prompt: string,
    options?: ImageGenerateOptions
  ): Promise<ImageResponse> {
    const body: Record<string, unknown> = {
      model: options?.model || DEFAULT_MODEL,
      prompt,
      size: options?.size || DEFAULT_SIZE,
      n: options?.n || 1,
    };

    if (options?.quality) {
      body.quality = options.quality;
    }

    return this.requestWithPayment("/v1/images/generations", body);
  }

  /**
   * Edit an image using img2img, optionally fusing multiple source images.
   *
   * Pass a single `data:image/...` base64 data URI to edit one image, or an
   * array of 2–4 data URIs to fuse them (image fusion) — e.g. a reference photo
   * plus a brand logo. The server caps fusion per provider: `openai/*` accepts
   * up to 4 source images, `google/*` (Nano Banana) up to 3. A `mask` cannot be
   * combined with multiple source images.
   *
   * Edit-capable models: `openai/gpt-image-1`, `openai/gpt-image-2`,
   * `openai/gpt-image-2.5-sunburst`, `google/nano-banana`, `google/nano-banana-2`,
   * `google/nano-banana-pro`. `mask` is OpenAI-only.
   *
   * @param prompt - Text description of the desired edit
   * @param image - A base64 `data:image/...` URI, or an array of 2–4 such URIs to fuse
   * @param options - Optional edit parameters
   * @returns ImageResponse with edited image URLs
   *
   * @example
   * // Single-image edit
   * const result = await client.edit('Make it a painting', imageDataUri);
   *
   * @example
   * // Multi-image fusion (Nano Banana): blend a subject with a brand logo
   * const fused = await client.edit(
   *   'Place the logo on the t-shirt',
   *   [subjectDataUri, logoDataUri],
   *   { model: 'google/nano-banana' }
   * );
   */
  async edit(
    prompt: string,
    image: string | string[],
    options?: ImageEditOptions
  ): Promise<ImageResponse> {
    const body: Record<string, unknown> = {
      model: options?.model || "openai/gpt-image-2",
      prompt,
      image,
      size: options?.size || "1024x1024",
      n: options?.n || 1,
    };

    if (options?.mask !== undefined) {
      body.mask = options.mask;
    }

    return this.requestWithPayment("/v1/images/image2image", body);
  }

  /**
   * List available image generation models with pricing.
   *
   * The dedicated `/v1/images/models` endpoint was deprecated server-side;
   * image models live in the unified `/v1/models` catalog under
   * `categories: ["image", ...]`. This method filters that catalog so
   * existing callers keep working.
   */
  async listImageModels(): Promise<ImageModel[]> {
    const response = await this.fetchWithTimeout(
      `${this.apiUrl}/v1/models`,
      { method: "GET" }
    );

    if (!response.ok) {
      throw new APIError(
        `Failed to list image models: ${response.status}`,
        response.status
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = (await response.json()) as { data?: any[] };
    return (data.data || [])
      .filter((m) => Array.isArray(m.categories) && m.categories.includes("image"))
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        provider: m.provider || m.owned_by || "",
        description: m.description || "",
        pricePerImage:
          m.pricePerImage ?? m.price_per_image ?? m.pricing?.per_image ?? m.pricing?.perImage ??
          m.pricing?.flat ?? m.flatPrice ?? m.flat_price ?? 0,
        supportedSizes: m.supportedSizes ?? m.supported_sizes,
        maxPromptLength: m.maxPromptLength ?? m.max_prompt_length,
        available: true,
      }));
  }

  /**
   * Make a request with automatic x402 payment handling.
   */
  private async requestWithPayment(
    endpoint: string,
    body: Record<string, unknown>
  ): Promise<ImageResponse> {
    const url = `${this.apiUrl}${endpoint}`;

    // First attempt (will likely return 402)
    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    // Handle 402 Payment Required
    if (response.status === 402) {
      return this.handlePaymentAndRetry(url, body, response);
    }

    // Handle other errors
    if (!response.ok) {
      let errorBody: unknown;
      try {
        errorBody = await response.json();
      } catch {
        errorBody = { error: "Request failed" };
      }
      throw new APIError(
        `API error: ${response.status}`,
        response.status,
        sanitizeErrorResponse(errorBody)
      );
    }

    if (this.apiAuth) return this.apiAuth.poll<ImageResponse>(response, POLL_MAX_DURATION_MS, POLL_INTERVAL_MS);
    return response.json() as Promise<ImageResponse>;
  }

  /**
   * Handle 402 response: parse requirements, sign payment, retry.
   */
  private async handlePaymentAndRetry(
    url: string,
    body: Record<string, unknown>,
    response: Response
  ): Promise<ImageResponse> {
    // Get payment required header
    let paymentHeader = response.headers.get("payment-required");

    if (!paymentHeader) {
      try {
        const respBody = (await response.json()) as Record<string, unknown>;
        if (respBody.x402 || respBody.accepts) {
          paymentHeader = btoa(JSON.stringify(respBody));
        }
      } catch {
        // Ignore parse errors
      }
    }

    if (!paymentHeader) {
      throw new PaymentError("402 response but no payment requirements found");
    }

    // Parse payment requirements
    const paymentRequired = parsePaymentRequired(paymentHeader);

    // Extract payment details
    const details = extractPaymentDetails(paymentRequired);

    // Create signed payment payload
    const extensions = (paymentRequired as unknown as Record<string, unknown>)
      .extensions as Record<string, unknown> | undefined;
    const paymentPayload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: validateResourceUrl(
          details.resource?.url || `${this.apiUrl}/v1/images/generations`,
          this.apiUrl
        ),
        resourceDescription:
          details.resource?.description || "BlockRun Image Generation",
        maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
        maxAmount: this.maxAmount,
        extra: details.extra,
        asset: details.asset,
        extensions,
      }
    );

    // Retry with payment
    const retryResponse = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "PAYMENT-SIGNATURE": paymentPayload,
      },
      body: JSON.stringify(body),
    });

    // Check for errors
    if (retryResponse.status === 402) {
      throw await buildPaymentRejectedError(retryResponse);
    }

    if (!retryResponse.ok) {
      let errorBody: unknown;
      try {
        errorBody = await retryResponse.json();
      } catch {
        errorBody = { error: "Request failed" };
      }
      throw new APIError(
        `API error after payment: ${retryResponse.status}`,
        retryResponse.status,
        sanitizeErrorResponse(errorBody)
      );
    }

    const responseBody = (await retryResponse.json()) as ImageResponse & {
      status?: string;
      id?: string;
      poll_url?: string;
      error?: string;
    };

    // Async path: server returned 202 (or 200 with status=queued) and a
    // poll_url. Slow models (gpt-image-2 reasoning, grok-imagine-image-pro)
    // need this so we don't get cut by Cloudflare's 100s edge timeout. Poll
    // the GET endpoint with the same payment header until status=completed.
    if (
      retryResponse.status === 202 ||
      responseBody.status === "queued" ||
      responseBody.status === "in_progress"
    ) {
      if (!responseBody.poll_url) {
        throw new APIError(
          `Server returned ${retryResponse.status} but no poll_url to follow.`,
          retryResponse.status,
          sanitizeErrorResponse(responseBody)
        );
      }
      return this.pollImageJob(responseBody.poll_url, paymentPayload);
    }

    return responseBody;
  }

  /**
   * Poll the async image generation endpoint until the job reaches a terminal
   * state (completed/failed). Used when the POST returns 202 + poll_url for
   * slow models that exceeded the server's inline window.
   *
   * Sends the SAME payment header on every poll — the server binds the payer
   * to the job id and re-verifies on each call. Settlement happens server-side
   * on the first poll where status=completed.
   */
  private async pollImageJob(
    pollPath: string,
    paymentHeader: string
  ): Promise<ImageResponse> {
    const pollUrl = resolvePollUrlOnOrigin(pollPath, this.apiUrl);

    const startedAt = Date.now();
    while (Date.now() - startedAt < POLL_MAX_DURATION_MS) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));

      let pollResp: Response;
      try {
        pollResp = await this.fetchWithTimeout(pollUrl, {
          method: "GET",
          headers: {
            "PAYMENT-SIGNATURE": paymentHeader,
            "X-PAYMENT": paymentHeader,
          },
        });
      } catch (err) {
        if (err instanceof RedirectRefusedError) throw err;
        continue;
      }

      // 202 = still queued/in_progress; 502/503/504 = transient gateway hiccup.
      if (pollResp.status === 202 || TRANSIENT_POLL_STATUSES.has(pollResp.status)) {
        continue;
      }

      const pollBody = (await pollResp.json().catch(() => ({}))) as ImageResponse & {
        status?: string;
        error?: string;
      };

      // A refused payment on a poll (settlement failed, or PAYMENT_REPLAY):
      // the gateway's reason and recovery fields, never a re-sign.
      if (pollResp.status === 402) throw paymentRejectedErrorFromBody(pollBody, 402);

      if (!pollResp.ok) {
        throw new APIError(
          `API error during poll: ${pollResp.status}`,
          pollResp.status,
          sanitizeErrorResponse(pollBody)
        );
      }

      if (pollBody.status === "failed") {
        throw new APIError(
          pollBody.error || "Upstream image generation failed",
          200,
          sanitizeErrorResponse(pollBody)
        );
      }

      // Terminal success: route returns the legacy { created, data } shape
      // when the job is completed (and settled).
      if (pollBody.data) {
        return pollBody as ImageResponse;
      }

      // Defensive: body wasn't terminal and wasn't 202 — keep polling.
      if (pollBody.status === "queued" || pollBody.status === "in_progress") {
        continue;
      }
    }

    throw new APIError(
      `Image generation poll timed out after ${POLL_MAX_DURATION_MS / 1000}s`,
      504,
      { error: "poll_timeout", poll_url: pollPath }
    );
  }

  /**
   * Fetch with timeout.
   */
  private async fetchWithTimeout(
    url: string,
    options: RequestInit
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await (this.apiAuth ? this.apiAuth.fetch.bind(this.apiAuth) : gatewayFetch)(url, {
        ...options,
        signal: controller.signal,
      });
      return response;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Get the wallet address being used for payments.
   */
  getWalletAddress(): string {
    return this.account.address;
  }

  /**
   * Get session spending information.
   */
  getSpending(): Spending {
    if (this.apiAuth) throw new Error("Account usage is available at https://user.blockrun.ai/dashboard; getSpending() tracks x402 settlements only.");
    return {
      totalUsd: this.sessionTotalUsd,
      calls: this.sessionCalls,
    };
  }
}

export default ImageClient;
