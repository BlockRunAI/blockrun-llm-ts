import { toWireSearchParameters, toWireTools } from "./search-wire";
import { settlementSkipped, withCost } from "./receipt";
import { buildDecisionsBody } from "./decisions";
import { accountErrorDisposition, resolveApiKeyAuth, requireWallet, type ApiKeyAuth } from "./api-key.js";
import { gatewayFetch } from "./gateway-fetch.js";
/**
 * BlockRun LLM Client - Main SDK entry point.
 *
 * Usage:
 *   import { LLMClient } from '@blockrun/llm';
 *
 *   // Option 1: Use BASE_CHAIN_WALLET_KEY env var
 *   const client = new LLMClient();
 *
 *   // Option 2: Pass private key directly
 *   const client = new LLMClient({ privateKey: '0x...' });
 *
 *   const response = await client.chat('openai/gpt-5.2', 'Hello!');
 *   console.log(response);
 */

import { privateKeyToAccount } from "viem/accounts";
import type { Account } from "viem/accounts";
import {
  type ChatMessage,
  type ChatResponse,
  type ChatOptions,
  type ChatCompletionOptions,
  type LLMClientOptions,
  type Model,
  type ImageModel,
  type ImageResponse,
  type ImageEditOptions,
  type Spending,
  type SmartChatOptions,
  type SmartChatResponse,
  type SmartChatCompletionOptions,
  type SmartChatCompletionResponse,
  type RoutingDecision,
  type RoutingProfile,
  type SearchResult,
  type SearchOptions,
  type DecisionsRequest,
  type DecisionsResponse,
  type ExaSearchOptions,
  type ExaSearchResponse,
  type ExaAnswerResponse,
  type ExaContentsResponse,
  type ExaFindSimilarOptions,
  type OnrampResult,
  type OnchainStockQuote,
  APIError,
  PaymentError,
  RetiredEndpointError,
  withDisposition,
} from "./types";
import {
  BASE_MINIMUM_PAYMENT_USD,
  errSummary,
  isTransientError,
  platformFeePercentOf,
  registerSearchModels,
  routeWithCatalog,
  routingProfileForModel,
  routingText,
  type ModelPricing,
} from "./router-adapter";

/**
 * Normalise a raw `/v1/models` row into the SDK `Model` interface.
 *
 * The route emits snake_case keys and nests pricing under `pricing.{input,
 * output, flat}`. This helper flattens both legacy and current shapes so the
 * SDK surface stays stable. Unknown / missing fields fall back to safe
 * defaults so callers don't have to handle undefined.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRawToModel(m: any): Model {
  return {
    id: m.id,
    name: m.name || m.id,
    provider: m.provider || m.owned_by || "",
    description: m.description || "",
    inputPrice: m.inputPrice ?? m.input_price ?? m.pricing?.input ?? 0,
    outputPrice: m.outputPrice ?? m.output_price ?? m.pricing?.output ?? 0,
    contextWindow: m.contextWindow ?? m.context_window ?? 0,
    maxOutput: m.maxOutput ?? m.max_output ?? 0,
    categories: m.categories || [],
    available: true,
    billingMode: m.billingMode ?? m.billing_mode,
    flatPrice: m.flatPrice ?? m.flat_price ?? m.pricing?.flat,
    platformFeePercent: platformFeePercentOf(m),
    hidden: m.hidden,
  };
}

/**
 * Normalise a raw `/v1/models` row tagged with `categories: ["image"]`
 * into the SDK `ImageModel` interface. Image rows price per-image rather
 * than per-token, surfaced via `pricing.flat` (or legacy `price_per_image`).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRawToImageModel(m: any): ImageModel {
  return {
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
  };
}
import {
  createPaymentPayload,
  parsePaymentRequired,
  extractPaymentDetails,
} from "./x402";
import {
  validatePrivateKey,
  validateApiUrl,
  validateMaxTokens,
  sanitizeErrorResponse,
  validateResourceUrl,
  buildPaymentRejectedError,
  namesEarlierResult,
  resolveMaxCostPerCall,
} from "./validation";
import { logCost } from "./cost-log";
import { USER_AGENT } from "./version";

const DEFAULT_API_URL = "https://blockrun.ai/api";
const DEFAULT_MAX_TOKENS = 1024;

/**
 * Default chat HTTP timeout (milliseconds). Was 60s; reasoning models
 * (opus-4.8, deepseek-v4-pro) routinely take 200–300s, so 60s timed out
 * non-streaming calls. Override via the BLOCKRUN_CHAT_TIMEOUT env var
 * (in SECONDS) or the per-client / per-call `timeout` option (in ms).
 * Mirrors blockrun-llm (Python) DEFAULT_CHAT_TIMEOUT.
 */
function resolveDefaultTimeout(): number {
  const envVal =
    typeof process !== "undefined" && process.env
      ? process.env.BLOCKRUN_CHAT_TIMEOUT
      : undefined;
  if (envVal !== undefined) {
    const seconds = Number(envVal);
    if (Number.isFinite(seconds) && seconds > 0) {
      return seconds * 1000;
    }
  }
  return 600_000; // 600s
}

export const DEFAULT_TIMEOUT = resolveDefaultTimeout();

// SDK version for User-Agent header (client identification in server logs).
// Single source of truth in version.ts — this used to be a local "1.5.0".

/**
 * BlockRun LLM Gateway Client.
 *
 * Provides access to multiple LLM providers (OpenAI, Anthropic, Google, etc.)
 * with automatic x402 micropayments in USDC on Base (chain 8453) or, with
 * `apiUrl` pointed at arc.blockrun.ai, on Circle's Arc (chain 5042) — the
 * 402's `network` selects the chain (see EVM_NETWORKS in x402.ts).
 * API base: https://blockrun.ai/api
 */
export class LLMClient {
  static readonly DEFAULT_API_URL = DEFAULT_API_URL;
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
  private modelPricingCache: Map<string, ModelPricing> | null = null;
  private modelPricingPromise: Promise<Map<string, ModelPricing>> | null = null;
  /** `maxCostPerCall` in USDC micro-units; undefined = no limit. */
  private maxAmount?: bigint;

  // Pre-auth cache: avoids the 402 round-trip on repeat requests to the same model.
  // Key = "endpoint:model", value = cached payment header + timestamp + the
  // length of the request body it was quoted for.
  // TTL: 1 hour — pre-auth quotes are stable server-side on that horizon.
  //
  // A quote prices ONE request (input size + max_tokens), and exact settles
  // the whole signed amount, so reusing it for a smaller request overpaid and
  // for a larger one underpaid. The gateway refuses both with a 402 (an
  // over-signed payment since blockrun#874), so a reuse is only attempted for
  // a body the same size as the one that was quoted.
  private preAuthCache: Map<string, { paymentHeader: string; cachedAt: number; bodyLength: number }> = new Map();
  private static readonly PRE_AUTH_TTL_MS = 3_600_000;

  /**
   * Initialize the BlockRun LLM client.
   *
   * @param options - Client configuration options (optional if BLOCKRUN_API_KEY, BASE_CHAIN_WALLET_KEY or BLOCKRUN_WALLET_KEY is set)
   */
  constructor(options: LLMClientOptions = {}) {
    this.maxAmount = resolveMaxCostPerCall(options.maxCostPerCall);
    this.apiAuth = resolveApiKeyAuth(options);
    if (!this.apiAuth) {
      // Get private key from options or environment variable (browser-safe check).
      // BASE_CHAIN_WALLET_KEY keeps precedence so a process holding both never
      // switches the paying wallet; BLOCKRUN_WALLET_KEY, which every other
      // client already reads, is the fallback.
      const envKey = typeof process !== "undefined" && process.env
        ? process.env.BASE_CHAIN_WALLET_KEY || process.env.BLOCKRUN_WALLET_KEY
        : undefined;
      const privateKey = options.privateKey || envKey;

      if (!privateKey) {
        throw new Error(
          "Private key required. Pass privateKey in options or set BASE_CHAIN_WALLET_KEY (or BLOCKRUN_WALLET_KEY) environment variable."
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
   * Simple 1-line chat interface.
   *
   * @param model - Model ID (e.g., 'openai/gpt-5.2', 'anthropic/claude-sonnet-5.5')
   * @param prompt - User message
   * @param options - Optional chat parameters
   * @returns Assistant's response text
   *
   * @example
   * const response = await client.chat('gpt-5.2', 'What is the capital of France?');
   * console.log(response); // 'The capital of France is Paris.'
   */
  async chat(model: string, prompt: string, options?: ChatOptions): Promise<string> {
    const messages: ChatMessage[] = [];

    if (options?.system) {
      messages.push({ role: "system", content: options.system });
    }

    messages.push({ role: "user", content: prompt });

    const result = await this.chatCompletion(model, messages, {
      maxTokens: options?.maxTokens,
      temperature: options?.temperature,
      topP: options?.topP,
      frequencyPenalty: options?.frequencyPenalty,
      presencePenalty: options?.presencePenalty,
      search: options?.search,
      searchParameters: options?.searchParameters,
      responseFormat: options?.responseFormat,
      stop: options?.stop,
      reasoningEffort: options?.reasoningEffort,
      fallbackModels: options?.fallbackModels,
    });

    return result.choices[0].message.content || "";
  }

  private async makeRoutingDecision(
    prompt: string,
    systemPrompt: string | undefined,
    maxOutputTokens: number,
    options: {
      routingProfile?: RoutingProfile;
      requiresStructuredOutput?: boolean;
      tools?: ChatCompletionOptions["tools"];
      toolChoice?: ChatCompletionOptions["toolChoice"];
      search?: boolean;
      searchParameters?: ChatCompletionOptions["searchParameters"];
      conversationChars?: number;
      hasVision?: boolean;
    } = {},
  ): Promise<RoutingDecision> {
    return routeWithCatalog(
      prompt,
      systemPrompt,
      maxOutputTokens,
      await this.getModelPricing(),
      { ...options, minimumPaymentUsd: this.apiAuth ? 0 : BASE_MINIMUM_PAYMENT_USD },
    );
  }

  /**
   * Inspect a local routing decision without making or paying for a model call.
   * The first invocation may fetch the public model catalog for current prices.
   */
  async route(prompt: string, options?: SmartChatOptions): Promise<RoutingDecision> {
    return this.makeRoutingDecision(
      prompt,
      options?.system,
      options?.maxOutputTokens ?? options?.maxTokens ?? DEFAULT_MAX_TOKENS,
      {
        routingProfile: options?.routingProfile,
        requiresStructuredOutput: options?.responseFormat !== undefined,
        search: options?.search,
        searchParameters: options?.searchParameters,
      },
    );
  }

  /**
   * Smart chat with automatic model routing.
   *
   * Uses BlockRun's product-neutral Router Core portfolio strategy: it
   * classifies the task shape locally (no
   * extra model call), enforces capability constraints as hard filters, and
   * ranks an ordered candidate portfolio — the cheapest model that can handle
   * the request wins, and the rest become the transient-error fallback chain.
   *
   * @param prompt - User message
   * @param options - Optional chat and routing parameters
   * @returns SmartChatResponse with response text, selected model, and routing metadata
   *
   * @example Simple usage (auto profile)
   * ```ts
   * const result = await client.smartChat('What is 2+2?');
   * console.log(result.response); // '4'
   * console.log(result.model); // 'google/gemini-3.6-flash'
   * console.log(result.routing.method); // 'portfolio'
   * console.log(result.routing.savings); // 0.84 (84% savings)
   * ```
   *
   * @example With routing profile
   * ```ts
   * // Eco mode (budget optimized)
   * const result = await client.smartChat('Explain quantum computing', { routingProfile: 'eco' });
   *
   * // Premium mode (best quality)
   * const result = await client.smartChat('Write a business plan', { routingProfile: 'premium' });
   * ```
   */
  async smartChat(prompt: string, options?: SmartChatOptions): Promise<SmartChatResponse> {
    const decision = await this.route(prompt, options);

    // Make the chat request with the selected model, passing the fallback
    // chain so transient failures fall over instead of bubbling up.
    const response = await this.chat(decision.model, prompt, {
      system: options?.system,
      maxTokens: options?.maxTokens,
      temperature: options?.temperature,
      topP: options?.topP,
      frequencyPenalty: options?.frequencyPenalty,
      presencePenalty: options?.presencePenalty,
      search: options?.search,
      searchParameters: options?.searchParameters,
      responseFormat: options?.responseFormat,
      stop: options?.stop,
      reasoningEffort: options?.reasoningEffort,
      // An explicit caller-supplied chain wins over the routed one.
      fallbackModels: options?.fallbackModels ?? decision.fallbacks,
    });

    return {
      response,
      model: decision.model,
      routing: decision,
    };
  }

  /** Route a full Agent/tool conversation while preserving its complete response. */
  async smartChatCompletion(
    messages: ChatMessage[],
    options: SmartChatCompletionOptions = {},
  ): Promise<SmartChatCompletionResponse> {
    const { prompt, systemPrompt, conversationChars, hasVision } = routingText(messages);
    const decision = await this.makeRoutingDecision(
      prompt,
      systemPrompt,
      options.maxOutputTokens ?? options.maxTokens ?? DEFAULT_MAX_TOKENS,
      {
        routingProfile: options.routingProfile,
        requiresStructuredOutput: options.responseFormat !== undefined,
        tools: options.tools,
        toolChoice: options.toolChoice,
        search: options.search,
        searchParameters: options.searchParameters,
        conversationChars,
        hasVision,
      },
    );
    const response = await this.chatCompletion(decision.model, messages, {
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      topP: options.topP,
      frequencyPenalty: options.frequencyPenalty,
      presencePenalty: options.presencePenalty,
      search: options.search,
      searchParameters: options.searchParameters,
      tools: options.tools,
      toolChoice: options.toolChoice,
      responseFormat: options.responseFormat,
      stop: options.stop,
      reasoningEffort: options.reasoningEffort,
      timeout: options.timeout,
      // An explicit caller-supplied chain wins over the routed one.
      fallbackModels: options.fallbackModels ?? decision.fallbacks,
    });
    response.routing = decision;
    return { response, model: decision.model, routing: decision };
  }

  /**
   * Get model pricing map (cached).
   * Fetches from API on first call, then returns cached result.
   */
  private async getModelPricing(): Promise<Map<string, ModelPricing>> {
    // Return cached pricing if available
    if (this.modelPricingCache) {
      return this.modelPricingCache;
    }

    // If already fetching, wait for that promise
    if (this.modelPricingPromise) {
      return this.modelPricingPromise;
    }

    // Fetch and cache
    this.modelPricingPromise = this.fetchModelPricing();
    try {
      this.modelPricingCache = await this.modelPricingPromise;
      return this.modelPricingCache;
    } finally {
      this.modelPricingPromise = null;
    }
  }

  /** Fetch model pricing from the live catalog, preserving flat billing. */
  private async fetchModelPricing(): Promise<Map<string, ModelPricing>> {
    const models = await this.listModels();
    const pricing = new Map<string, ModelPricing>();

    for (const model of models) {
      // A model the catalog marks unavailable must not win routing — every
      // smart call to it would fail with a non-transient error.
      if (model.available === false) continue;
      // Guard against malformed catalog rows: NaN survives `?? 0` and would
      // silently poison route scoring and cost/savings metadata downstream.
      const inputPrice = Number.isFinite(model.inputPrice) ? model.inputPrice : 0;
      const outputPrice = Number.isFinite(model.outputPrice) ? model.outputPrice : 0;
      if (model.billingMode === "flat" && Number.isFinite(model.flatPrice) && model.flatPrice! > 0) {
        pricing.set(model.id, { inputPrice, outputPrice, flatPrice: model.flatPrice });
      } else {
        const platformFeePercent = platformFeePercentOf(model);
        pricing.set(model.id, {
          inputPrice,
          outputPrice,
          ...(platformFeePercent > 0 ? { platformFeePercent } : {}),
        });
      }
    }

    registerSearchModels(pricing, models);
    return pricing;
  }

  /**
   * Full chat completion interface (OpenAI-compatible).
   *
   * When `fallbackModels` is set, transient failures (timeouts, network
   * errors, 429, 5xx) on the primary model trigger a retry against the next
   * model in the list before raising, but only while no payment has been
   * sent for it (the error's {@link RetryDisposition} is `"unpaid"`). Once a
   * payment was sent, any failure propagates: the next model would be a
   * second charge. 4xx errors and PaymentError also propagate immediately —
   * those aren't "swap upstream and retry" situations. Each fallback hop
   * logs one stderr line.
   *
   * @param model - Primary model ID
   * @param messages - Array of messages with role and content
   * @param options - Optional completion parameters
   * @returns ChatResponse object with choices and usage
   */
  async chatCompletion(
    model: string,
    messages: ChatMessage[],
    options?: ChatCompletionOptions
  ): Promise<ChatResponse> {
    const routingProfile = routingProfileForModel(model);
    if (routingProfile) {
      return (
        await this.smartChatCompletion(messages, {
          ...options,
          routingProfile,
        })
      ).response;
    }
    validateMaxTokens(options?.maxTokens);

    const buildBody = (m: string): Record<string, unknown> => {
      const body: Record<string, unknown> = {
        model: m,
        messages,
        max_tokens: options?.maxTokens || DEFAULT_MAX_TOKENS,
      };
      if (options?.temperature !== undefined) body.temperature = options.temperature;
      if (options?.topP !== undefined) body.top_p = options.topP;
      if (options?.frequencyPenalty !== undefined) body.frequency_penalty = options.frequencyPenalty;
      if (options?.presencePenalty !== undefined) body.presence_penalty = options.presencePenalty;
      // Gateway wire format is snake_case; the camelCase object was stripped (see search-wire.ts).
      if (options?.searchParameters !== undefined) {
        body.search_parameters = toWireSearchParameters(options.searchParameters);
      } else if (options?.search === true) {
        body.search_parameters = { mode: "on" };
      }
      if (options?.tools !== undefined) body.tools = toWireTools(options.tools);
      if (options?.toolChoice !== undefined) body.tool_choice = options.toolChoice;
      if (options?.responseFormat !== undefined) body.response_format = options.responseFormat;
      if (options?.stop !== undefined) body.stop = options.stop;
      if (options?.reasoningEffort !== undefined) body.reasoning_effort = options.reasoningEffort;
      return body;
    };

    const chain = [model, ...(options?.fallbackModels ?? [])];
    let lastErr: unknown;
    for (let i = 0; i < chain.length; i++) {
      const candidate = chain[i];
      try {
        return await this.requestWithPayment("/v1/chat/completions", buildBody(candidate), options?.timeout);
      } catch (err) {
        lastErr = err;
        const next = chain[i + 1];
        if (!next || !isTransientError(err)) throw err;
        console.error(
          `[@blockrun/llm] ${candidate} -> ${next} (${errSummary(err)})`,
        );
      }
    }
    throw lastErr;
  }

  /**
   * Write a canonical cost_log entry after a settled x402 payment.
   * Best-effort: failures here must never break a successful API call.
   * Mirrors what Franklin's AgentClient writes via src/agent/llm.ts so
   * cost_log.jsonl is a single source of truth regardless of caller.
   */
  private recordCost(
    url: string,
    costUsd: number,
    opts?: { body?: Record<string, unknown>; network?: string },
  ): void {
    try {
      let endpoint = "";
      try { endpoint = new URL(url).pathname; } catch { endpoint = ""; }
      const model = opts?.body && typeof opts.body.model === "string" ? opts.body.model : undefined;
      logCost({
        ts: Date.now() / 1000,
        endpoint,
        cost_usd: costUsd,
        model,
        wallet: this.account.address,
        network: opts?.network,
        client_kind: "LLMClient",
      });
    } catch { /* never propagate */ }
  }

  /**
   * Parse the chat response JSON and attach `fallback` metadata when the
   * gateway signalled a transparent free-fallback substitution. The
   * gateway sets X-Fallback-Used / X-Fallback-Model / X-Settlement-Skipped
   * on the response when it served a paid request from a free model
   * (route.ts createPaymentResponseHeader path). Without surfacing these
   * to the caller, the user gets a different model than requested with
   * no visibility — silent quality drop and no clue why the on-chain
   * balance didn't change.
   */
  private async parseChatResponse(response: Response): Promise<ChatResponse> {
    const body = (await response.json()) as ChatResponse;
    const used = response.headers.get("X-Fallback-Used") === "true";
    if (used) {
      body.fallback = {
        used: true,
        model: response.headers.get("X-Fallback-Model") || undefined,
        settlementSkipped: response.headers.get("X-Settlement-Skipped") === "free-fallback",
      };
    }
    return body;
  }

  /**
   * Make a request with automatic x402 payment handling.
   *
   * Every error it throws carries a {@link RetryDisposition}, which is what
   * {@link LLMClient.chatCompletion}'s fallback walk honours: errors of the
   * unpaid first request (and its one 502/503 retry), of the 402 challenge
   * and of signing are `"unpaid"`; anything after the signed payment was sent
   * is `"paid-or-in-doubt"`. With an API key the request itself is billed, so
   * only the account API's explicit 4xx refusal is `"unpaid"`.
   */
  private async requestWithPayment(
    endpoint: string,
    body: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<ChatResponse> {
    const url = `${this.apiUrl}${endpoint}`;
    const unpaid: RequestInit = {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify(body),
    };

    // First attempt (will likely return 402)
    const response = await this.sendUnpaid(url, unpaid, timeoutMs);

    // Auto-retry on transient server errors (502/503). Nothing is paid yet.
    if (response.status === 502 || response.status === 503) {
      await new Promise(r => setTimeout(r, 1000));
      const retryResp = await this.sendUnpaid(url, unpaid, timeoutMs);
      if (retryResp.status !== 502 && retryResp.status !== 503) {
        if (retryResp.status === 402) return this.handlePaymentAndRetry(url, body, retryResp, timeoutMs);
        if (!retryResp.ok) {
          let errorBody: unknown;
          try { errorBody = await retryResp.json(); } catch { errorBody = { error: "Request failed" }; }
          throw withDisposition(
            new APIError(`API error: ${retryResp.status}`, retryResp.status, sanitizeErrorResponse(errorBody)),
            "unpaid"
          );
        }
        return this.parseUnpaidChatResponse(retryResp);
      }
    }

    // Handle 402 Payment Required
    if (response.status === 402) {
      return this.handlePaymentAndRetry(url, body, response, timeoutMs);
    }

    // Handle other errors
    if (!response.ok) {
      let errorBody: unknown;
      try {
        errorBody = await response.json();
      } catch {
        errorBody = { error: "Request failed" };
      }
      throw withDisposition(
        new APIError(
          `API error: ${response.status}`,
          response.status,
          sanitizeErrorResponse(errorBody)
        ),
        "unpaid"
      );
    }

    return this.parseUnpaidChatResponse(response);
  }

  /**
   * Send a request that carries no payment, marking what it throws with its
   * {@link RetryDisposition}: `"unpaid"` with a wallet; with an API key, see
   * {@link accountErrorDisposition} (the request itself is billed).
   */
  private async sendUnpaid(url: string, init: RequestInit, timeoutMs?: number): Promise<Response> {
    try {
      return await this.fetchWithTimeout(url, init, timeoutMs);
    } catch (err) {
      throw withDisposition(err, this.apiAuth ? accountErrorDisposition(err) : "unpaid");
    }
  }

  /**
   * Parse a response to a request that carried no payment: the free tier,
   * or, with an API key, the billed request itself.
   *
   * With a wallet nothing was paid, so `costUsd` is 0 (a free model). With an
   * API key the call is billed to the account and `costUsd` stays undefined.
   */
  private async parseUnpaidChatResponse(response: Response): Promise<ChatResponse> {
    let served: ChatResponse;
    try {
      served = await this.parseChatResponse(response);
    } catch (err) {
      throw withDisposition(err, this.apiAuth ? "paid-or-in-doubt" : "unpaid");
    }
    if (!this.apiAuth) {
      served.costUsd = 0;
      served.settlement = { scheme: "free", quotedUsd: 0 };
    }
    return served;
  }

  /**
   * Handle 402 response: parse requirements, sign payment, retry.
   *
   * Anything thrown before the signed payment is sent is `"unpaid"`; anything
   * after it, `"paid-or-in-doubt"` (see {@link RetryDisposition}).
   */
  private async handlePaymentAndRetry(
    url: string,
    body: Record<string, unknown>,
    response: Response,
    timeoutMs?: number
  ): Promise<ChatResponse> {
    let signed: { paymentPayload: string; details: ReturnType<typeof extractPaymentDetails> };
    try {
      signed = await this.signFrom402(url, response);
    } catch (err) {
      throw withDisposition(err, "unpaid");
    }
    try {
      return await this.sendPaid(url, body, signed.paymentPayload, signed.details, timeoutMs);
    } catch (err) {
      throw withDisposition(err, "paid-or-in-doubt");
    }
  }

  /** Read a 402's requirements and sign the exact payment for them. Sends nothing. */
  private async signFrom402(
    url: string,
    response: Response
  ): Promise<{ paymentPayload: string; details: ReturnType<typeof extractPaymentDetails> }> {
    // Get payment required header (x402 library uses lowercase)
    let paymentHeader = response.headers.get("payment-required");

    if (!paymentHeader) {
      // Try to get from response body
      try {
        const respBody = await response.json() as Record<string, unknown>;
        if (respBody.x402 || respBody.accepts) {
          paymentHeader = btoa(JSON.stringify(respBody));
        }
      } catch (parseError) {
        // Log for debugging but don't expose to user
        console.debug("Failed to parse payment header from response body", parseError);
      }
    }

    if (!paymentHeader) {
      throw new PaymentError("402 response but no payment requirements found");
    }

    // Parse payment requirements
    const paymentRequired = parsePaymentRequired(paymentHeader);

    // Extract payment details
    const details = extractPaymentDetails(paymentRequired);

    // Create signed payment payload (v2 format)
    // Pass through extensions from server (for Bazaar discovery)
    const extensions = ((paymentRequired as unknown) as Record<string, unknown>).extensions as Record<string, unknown> | undefined;
    const paymentPayload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: validateResourceUrl(
          details.resource?.url || `${this.apiUrl}/v1/chat/completions`,
          this.apiUrl
        ),
        resourceDescription: details.resource?.description || "BlockRun AI API call",
        maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
        maxAmount: this.maxAmount,
        extra: details.extra,
        asset: details.asset,
        extensions,
      }
    );
    return { paymentPayload, details };
  }

  /** Send the signed payment and read the answer. The payment may settle from here on. */
  private async sendPaid(
    url: string,
    body: Record<string, unknown>,
    paymentPayload: string,
    details: ReturnType<typeof extractPaymentDetails>,
    timeoutMs?: number
  ): Promise<ChatResponse> {
    // Retry with payment (x402 library expects PAYMENT-SIGNATURE header)
    const retryResponse = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "PAYMENT-SIGNATURE": paymentPayload,
      },
      body: JSON.stringify(body),
    }, timeoutMs);

    // Auto-retry on transient server errors (502/503) after payment. This
    // re-sends the SAME signed authorization (one EIP-3009 nonce), which can
    // settle at most once: it is not a second payment.
    if (retryResponse.status === 502 || retryResponse.status === 503) {
      await new Promise(r => setTimeout(r, 1000));
      const retryResp2 = await this.fetchWithTimeout(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": USER_AGENT,
          "PAYMENT-SIGNATURE": paymentPayload,
        },
        body: JSON.stringify(body),
      }, timeoutMs);
      if (retryResp2.status !== 502 && retryResp2.status !== 503) {
        if (retryResp2.status === 402) throw await buildPaymentRejectedError(retryResp2, { replay: namesEarlierResult });
        if (!retryResp2.ok) {
          let errorBody: unknown;
          try { errorBody = await retryResp2.json(); } catch { errorBody = { error: "Request failed" }; }
          throw new APIError(`API error after payment: ${retryResp2.status}`, retryResp2.status, sanitizeErrorResponse(errorBody));
        }
        return this.bookPaid(url, body, details, retryResp2);
      }
    }

    // Check for errors
    if (retryResponse.status === 402) {
      throw await buildPaymentRejectedError(retryResponse, { replay: namesEarlierResult });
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

    return this.bookPaid(url, body, details, retryResponse);
  }

  /**
   * Book a served, paid chat call and attach its cost. A response whose
   * settlement the gateway skipped ({@link settlementSkipped}: e.g.
   * `X-Settlement-Skipped: free-fallback`) moved nothing on chain, so it is
   * not added to `getSpending()` or the cost log, and reports `costUsd: 0`.
   */
  private async bookPaid(
    url: string,
    body: Record<string, unknown>,
    details: ReturnType<typeof extractPaymentDetails>,
    response: Response
  ): Promise<ChatResponse> {
    const costUsd = parseFloat(details.amount) / 1e6; // Convert from micro USDC
    if (!settlementSkipped(response)) {
      this.sessionCalls += 1;
      this.sessionTotalUsd += costUsd;
      this.recordCost(url, costUsd, { body, network: details.network });
    }
    return withCost(await this.parseChatResponse(response), response, costUsd, "exact");
  }

  /**
   * Book a served, paid raw (non-chat) call: the signed amount goes to
   * `getSpending()` and the cost log, unless the gateway skipped settlement
   * ({@link settlementSkipped}: e.g. `X-Settlement-Skipped: empty-result` on an
   * empty prediction-market search, `unexecuted` on a JSON-RPC call that never
   * ran, or `X-Payment-Waived`), in which case nothing moved and nothing is
   * booked. `X-Payment-Settled: false` alone is still booked: it is owed.
   */
  private bookPaidRaw(
    url: string,
    details: ReturnType<typeof extractPaymentDetails>,
    response: Response,
    body?: Record<string, unknown>
  ): void {
    if (settlementSkipped(response)) return;
    const costUsd = parseFloat(details.amount) / 1e6;
    this.sessionCalls += 1;
    this.sessionTotalUsd += costUsd;
    this.recordCost(url, costUsd, body ? { body, network: details.network } : { network: details.network });
  }

  /**
   * Sign a payment header and return the PAYMENT-SIGNATURE value.
   * Extracted to share logic between streaming and non-streaming flows.
   */
  private async signPayment(paymentHeader: string): Promise<{ paymentPayload: string; costUsd: number }> {
    const paymentRequired = parsePaymentRequired(paymentHeader);
    const details = extractPaymentDetails(paymentRequired);
    const extensions = ((paymentRequired as unknown) as Record<string, unknown>).extensions as Record<string, unknown> | undefined;
    const paymentPayload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: validateResourceUrl(
          details.resource?.url || `${this.apiUrl}/v1/chat/completions`,
          this.apiUrl
        ),
        resourceDescription: details.resource?.description || "BlockRun AI API call",
        maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
        maxAmount: this.maxAmount,
        extra: details.extra,
        asset: details.asset,
        extensions,
      }
    );
    const costUsd = parseFloat(details.amount) / 1e6;
    return { paymentPayload, costUsd };
  }

  /**
   * Streaming chat completion with automatic x402 payment.
   *
   * Uses a pre-auth cache so repeat calls to the same model skip the 402
   * round-trip (~200ms savings). Falls back to the normal 402 flow on cache
   * miss or if the pre-signed payment is rejected.
   *
   * @returns Raw fetch Response with a streaming SSE body.
   */
  async chatCompletionStream(
    model: string,
    messages: ChatMessage[],
    options?: ChatCompletionOptions
  ): Promise<Response> {
    validateMaxTokens(options?.maxTokens);

    let requestModel = model;
    const routingProfile = routingProfileForModel(model);
    if (routingProfile) {
      const { prompt, systemPrompt, conversationChars, hasVision } = routingText(messages);
      const decision = await this.makeRoutingDecision(
        prompt,
        systemPrompt,
        options?.maxTokens ?? DEFAULT_MAX_TOKENS,
        {
          routingProfile,
          requiresStructuredOutput: options?.responseFormat !== undefined,
          tools: options?.tools,
          toolChoice: options?.toolChoice,
          search: options?.search,
          searchParameters: options?.searchParameters,
          conversationChars,
          hasVision,
        },
      );
      requestModel = decision.model;
    }

    const url = `${this.apiUrl}/v1/chat/completions`;
    const body: Record<string, unknown> = {
      model: requestModel,
      messages,
      max_tokens: options?.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream: true,
    };
    if (options?.temperature !== undefined) body.temperature = options.temperature;
    if (options?.topP !== undefined) body.top_p = options.topP;
    if (options?.frequencyPenalty !== undefined) body.frequency_penalty = options.frequencyPenalty;
    if (options?.presencePenalty !== undefined) body.presence_penalty = options.presencePenalty;
    // Gateway wire format is snake_case; the camelCase object was stripped (see search-wire.ts).
    if (options?.searchParameters !== undefined) {
      body.search_parameters = toWireSearchParameters(options.searchParameters);
    } else if (options?.search === true) {
      body.search_parameters = { mode: "on" };
    }
    if (options?.tools !== undefined) body.tools = toWireTools(options.tools);
    if (options?.toolChoice !== undefined) body.tool_choice = options.toolChoice;
    if (options?.responseFormat !== undefined) body.response_format = options.responseFormat;
    if (options?.stop !== undefined) body.stop = options.stop;
    if (options?.reasoningEffort !== undefined) body.reasoning_effort = options.reasoningEffort;

    const cacheKey = `/v1/chat/completions:${requestModel}`;
    const requestBody = JSON.stringify(body);
    const cached = this.preAuthCache.get(cacheKey);
    const now = Date.now();

    // --- Try pre-auth (skip 402 round-trip) ---
    // Once the signed payment is SENT, only a 402 (the payment was refused at
    // verification, e.g. the price changed) may fall through to the normal flow,
    // which signs and sends a second payment. Any other answer, or no answer
    // (timeout, network error), cannot be told apart from a call that settled:
    // the gateway verified the payment and may have served and settled it (a
    // proxy's 502/504 or our own timeout says nothing about the handler behind
    // it). Paying again there could charge the call twice.
    if (cached && now - cached.cachedAt < LLMClient.PRE_AUTH_TTL_MS && cached.bodyLength === requestBody.length) {
      let signed: { paymentPayload: string; costUsd: number } | undefined;
      try {
        signed = await this.signPayment(cached.paymentHeader);
      } catch {
        this.preAuthCache.delete(cacheKey); // nothing was sent: the normal flow pays once
      }
      if (signed) {
        let preAuthResp: Response;
        try {
          preAuthResp = await this.fetchWithTimeout(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": USER_AGENT,
              "PAYMENT-SIGNATURE": signed.paymentPayload,
            },
            body: JSON.stringify(body),
          }, options?.timeout);
        } catch (err) {
          this.preAuthCache.delete(cacheKey);
          throw withDisposition(err, "paid-or-in-doubt");
        }
        if (preAuthResp.ok) {
          // A skipped settlement (the gateway names why) moved nothing: book nothing.
          if (!settlementSkipped(preAuthResp)) {
            this.sessionCalls += 1;
            this.sessionTotalUsd += signed.costUsd;
          }
          return preAuthResp; // Pre-auth hit — no 402 round-trip
        }
        this.preAuthCache.delete(cacheKey);
        if (preAuthResp.status !== 402) {
          let errorBody: unknown;
          try { errorBody = await preAuthResp.json(); } catch { errorBody = { error: "Request failed" }; }
          throw withDisposition(
            new APIError(`API error after payment: ${preAuthResp.status}`, preAuthResp.status, sanitizeErrorResponse(errorBody)),
            "paid-or-in-doubt",
          );
        }
        // 402: the cached terms were refused (price changed?) — fall through and pay once.
      }
    }

    // --- Normal flow: send request, handle 402, retry as stream ---
    const firstResp = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify(body),
    }, options?.timeout);

    if (firstResp.status !== 402) {
      if (!firstResp.ok) {
        let errorBody: unknown;
        try { errorBody = await firstResp.json(); } catch { errorBody = { error: "Request failed" }; }
        throw new APIError(`API error: ${firstResp.status}`, firstResp.status, sanitizeErrorResponse(errorBody));
      }
      return firstResp;
    }

    // Parse 402, cache for next time, sign, and retry with stream
    let paymentHeader = firstResp.headers.get("payment-required");
    if (!paymentHeader) {
      try {
        const rb = await firstResp.json() as Record<string, unknown>;
        if (rb.x402 || rb.accepts) paymentHeader = btoa(JSON.stringify(rb));
      } catch { /* ignore */ }
    }
    if (!paymentHeader) throw new PaymentError("402 response but no payment requirements found");

    // Cache for pre-auth on future requests
    this.preAuthCache.set(cacheKey, { paymentHeader, cachedAt: now, bodyLength: requestBody.length });

    const { paymentPayload, costUsd } = await this.signPayment(paymentHeader);

    const streamResp = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "PAYMENT-SIGNATURE": paymentPayload,
      },
      body: JSON.stringify(body),
    }, options?.timeout);

    if (streamResp.status === 402) throw await buildPaymentRejectedError(streamResp, { replay: namesEarlierResult });
    if (!streamResp.ok) {
      let errorBody: unknown;
      try { errorBody = await streamResp.json(); } catch { errorBody = { error: "Request failed" }; }
      throw new APIError(`API error after payment: ${streamResp.status}`, streamResp.status, sanitizeErrorResponse(errorBody));
    }

    // A skipped settlement (the gateway names why) moved nothing: book nothing.
    if (!settlementSkipped(streamResp)) {
      this.sessionCalls += 1;
      this.sessionTotalUsd += costUsd;
    }
    return streamResp;
  }

  /**
   * Make a request with automatic x402 payment handling, returning raw JSON.
   * Used for non-ChatResponse endpoints (search, image edit, etc.).
   */
  private async requestWithPaymentRaw(
    endpoint: string,
    body: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const url = `${this.apiUrl}${endpoint}`;

    const response = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify(body),
    });

    // Auto-retry on transient server errors (502/503)
    if (response.status === 502 || response.status === 503) {
      await new Promise(r => setTimeout(r, 1000));
      const retryResp = await this.fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
        body: JSON.stringify(body),
      });
      if (retryResp.status !== 502 && retryResp.status !== 503) {
        if (retryResp.status === 402) return this.handlePaymentAndRetryRaw(url, body, retryResp);
        if (!retryResp.ok) {
          let errorBody: unknown;
          try { errorBody = await retryResp.json(); } catch { errorBody = { error: "Request failed" }; }
          throw new APIError(`API error: ${retryResp.status}`, retryResp.status, sanitizeErrorResponse(errorBody));
        }
        return retryResp.json() as Promise<Record<string, unknown>>;
      }
    }

    if (response.status === 402) {
      return this.handlePaymentAndRetryRaw(url, body, response);
    }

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

    if (this.apiAuth && endpoint.startsWith("/v1/images/")) return this.apiAuth.poll<Record<string, unknown>>(response, this.timeout, 2_000);
    return response.json() as Promise<Record<string, unknown>>;
  }

  /**
   * Handle 402 response for raw endpoints: parse requirements, sign payment, retry.
   */
  private async handlePaymentAndRetryRaw(
    url: string,
    body: Record<string, unknown>,
    response: Response
  ): Promise<Record<string, unknown>> {
    let paymentHeader = response.headers.get("payment-required");

    if (!paymentHeader) {
      try {
        const respBody = await response.json() as Record<string, unknown>;
        if (respBody.x402 || respBody.accepts) {
          paymentHeader = btoa(JSON.stringify(respBody));
        }
      } catch {
        console.debug("Failed to parse payment header from response body");
      }
    }

    if (!paymentHeader) {
      throw new PaymentError("402 response but no payment requirements found");
    }

    const paymentRequired = parsePaymentRequired(paymentHeader);
    const details = extractPaymentDetails(paymentRequired);

    const extensions = ((paymentRequired as unknown) as Record<string, unknown>).extensions as Record<string, unknown> | undefined;
    const paymentPayload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: validateResourceUrl(
          details.resource?.url || url,
          this.apiUrl
        ),
        resourceDescription: details.resource?.description || "BlockRun AI API call",
        maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
        maxAmount: this.maxAmount,
        extra: details.extra,
        asset: details.asset,
        extensions,
      }
    );

    const retryResponse = await this.fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "PAYMENT-SIGNATURE": paymentPayload,
      },
      body: JSON.stringify(body),
    });

    // Auto-retry on transient server errors (502/503) after payment
    if (retryResponse.status === 502 || retryResponse.status === 503) {
      await new Promise(r => setTimeout(r, 1000));
      const retryResp2 = await this.fetchWithTimeout(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": USER_AGENT,
          "PAYMENT-SIGNATURE": paymentPayload,
        },
        body: JSON.stringify(body),
      });
      if (retryResp2.status !== 502 && retryResp2.status !== 503) {
        if (retryResp2.status === 402) throw await buildPaymentRejectedError(retryResp2, { replay: namesEarlierResult });
        if (!retryResp2.ok) {
          let errorBody: unknown;
          try { errorBody = await retryResp2.json(); } catch { errorBody = { error: "Request failed" }; }
          throw new APIError(`API error after payment: ${retryResp2.status}`, retryResp2.status, sanitizeErrorResponse(errorBody));
        }
        this.bookPaidRaw(url, details, retryResp2, body);
        return retryResp2.json() as Promise<Record<string, unknown>>;
      }
    }

    if (retryResponse.status === 402) {
      throw await buildPaymentRejectedError(retryResponse, { replay: namesEarlierResult });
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

    this.bookPaidRaw(url, details, retryResponse, body);

    return retryResponse.json() as Promise<Record<string, unknown>>;
  }

  /**
   * GET with automatic x402 payment handling, returning raw JSON.
   * Used for Predexon prediction market endpoints that use GET + query params.
   */
  private async getWithPaymentRaw(
    endpoint: string,
    params?: Record<string, string>
  ): Promise<Record<string, unknown>> {
    const query = params ? "?" + new URLSearchParams(params).toString() : "";
    const url = `${this.apiUrl}${endpoint}${query}`;

    const response = await this.fetchWithTimeout(url, {
      method: "GET",
      headers: { "User-Agent": USER_AGENT },
    });

    // Auto-retry on transient server errors (502/503)
    if (response.status === 502 || response.status === 503) {
      await new Promise(r => setTimeout(r, 1000));
      const retryResp = await this.fetchWithTimeout(url, {
        method: "GET",
        headers: { "User-Agent": USER_AGENT },
      });
      if (retryResp.status !== 502 && retryResp.status !== 503) {
        if (retryResp.status === 402) return this.handleGetPaymentAndRetryRaw(url, endpoint, params, retryResp);
        if (!retryResp.ok) {
          let errorBody: unknown;
          try { errorBody = await retryResp.json(); } catch { errorBody = { error: "Request failed" }; }
          throw new APIError(`API error: ${retryResp.status}`, retryResp.status, sanitizeErrorResponse(errorBody));
        }
        return retryResp.json() as Promise<Record<string, unknown>>;
      }
    }

    if (response.status === 402) {
      return this.handleGetPaymentAndRetryRaw(url, endpoint, params, response);
    }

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

    return response.json() as Promise<Record<string, unknown>>;
  }

  /**
   * Handle 402 response for GET endpoints: parse requirements, sign payment, retry with GET.
   */
  private async handleGetPaymentAndRetryRaw(
    url: string,
    endpoint: string,
    params: Record<string, string> | undefined,
    response: Response
  ): Promise<Record<string, unknown>> {
    let paymentHeader = response.headers.get("payment-required");

    if (!paymentHeader) {
      try {
        const respBody = await response.json() as Record<string, unknown>;
        if (respBody.x402 || respBody.accepts) {
          paymentHeader = btoa(JSON.stringify(respBody));
        }
      } catch {
        console.debug("Failed to parse payment header from response body");
      }
    }

    if (!paymentHeader) {
      throw new PaymentError("402 response but no payment requirements found");
    }

    const paymentRequired = parsePaymentRequired(paymentHeader);
    const details = extractPaymentDetails(paymentRequired);

    const extensions = ((paymentRequired as unknown) as Record<string, unknown>).extensions as Record<string, unknown> | undefined;
    const paymentPayload = await createPaymentPayload(
      this.privateKey,
      this.account.address,
      details.recipient,
      details.amount,
      details.network || "eip155:8453",
      {
        resourceUrl: validateResourceUrl(
          details.resource?.url || url,
          this.apiUrl
        ),
        resourceDescription: details.resource?.description || "BlockRun AI API call",
        maxTimeoutSeconds: details.maxTimeoutSeconds || 300,
        maxAmount: this.maxAmount,
        extra: details.extra,
        asset: details.asset,
        extensions,
      }
    );

    const query = params ? "?" + new URLSearchParams(params).toString() : "";
    const retryUrl = `${this.apiUrl}${endpoint}${query}`;
    const retryResponse = await this.fetchWithTimeout(retryUrl, {
      method: "GET",
      headers: {
        "User-Agent": USER_AGENT,
        "PAYMENT-SIGNATURE": paymentPayload,
      },
    });

    // Auto-retry on transient server errors (502/503) after payment
    if (retryResponse.status === 502 || retryResponse.status === 503) {
      await new Promise(r => setTimeout(r, 1000));
      const retryResp2 = await this.fetchWithTimeout(retryUrl, {
        method: "GET",
        headers: {
          "User-Agent": USER_AGENT,
          "PAYMENT-SIGNATURE": paymentPayload,
        },
      });
      if (retryResp2.status !== 502 && retryResp2.status !== 503) {
        if (retryResp2.status === 402) throw await buildPaymentRejectedError(retryResp2, { replay: namesEarlierResult });
        if (!retryResp2.ok) {
          let errorBody: unknown;
          try { errorBody = await retryResp2.json(); } catch { errorBody = { error: "Request failed" }; }
          throw new APIError(`API error after payment: ${retryResp2.status}`, retryResp2.status, sanitizeErrorResponse(errorBody));
        }
        this.bookPaidRaw(url, details, retryResp2);
        return retryResp2.json() as Promise<Record<string, unknown>>;
      }
    }

    if (retryResponse.status === 402) {
      throw await buildPaymentRejectedError(retryResponse, { replay: namesEarlierResult });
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

    this.bookPaidRaw(url, details, retryResponse);

    return retryResponse.json() as Promise<Record<string, unknown>>;
  }

  /**
   * Fetch with timeout: `timeoutMs` (a per-call override), else the client's `timeout`.
   */
  private async fetchWithTimeout(
    url: string,
    options: RequestInit,
    timeoutMs: number = this.timeout
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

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
   * List available models with pricing.
   *
   * Returns the full `/v1/models` unified catalog (chat + image + music).
   * The shape preserves backwards compatibility — image/music rows have
   * `inputPrice = outputPrice = 0` since those fields don't apply, and
   * their per-call price surfaces via `flatPrice`.
   */
  async listModels(): Promise<Model[]> {
    const raw = await this.fetchRawModels();
    return raw.map((m) => mapRawToModel(m));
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
    const raw = await this.fetchRawModels();
    return raw
      .filter((m) => Array.isArray(m.categories) && m.categories.includes("image"))
      .map((m) => mapRawToImageModel(m));
  }

  /**
   * List all available models (chat, image, music, etc.) with pricing.
   *
   * @returns Array of all models with `type` field set from category
   * (`llm` for chat, `image` / `music` for media). Backwards-compat:
   * chat models always report `type: "llm"`.
   */
  async listAllModels(): Promise<(Model | ImageModel)[]> {
    const raw = await this.fetchRawModels();
    const out: (Model | ImageModel)[] = [];
    for (const m of raw) {
      const cats: string[] = Array.isArray(m.categories) ? m.categories : [];
      if (cats.includes("image")) {
        const model = mapRawToImageModel(m);
        model.type = "image";
        out.push(model);
      } else {
        const model = mapRawToModel(m);
        model.type = "llm";
        out.push(model);
      }
    }
    return out;
  }

  /**
   * Internal: fetch the raw `/v1/models` catalog without normalising shape.
   * Used by listImageModels / listAllModels so each can pick category-
   * specific fields.
   */
  private async fetchRawModels(): Promise<Array<Record<string, unknown> & { categories?: string[] }>> {
    const response = await this.fetchWithTimeout(`${this.apiUrl}/v1/models`, {
      method: "GET",
    });
    if (!response.ok) {
      let errorBody: unknown;
      try { errorBody = await response.json(); } catch { errorBody = { error: "Request failed" }; }
      throw new APIError(
        `Failed to list models: ${response.status}`,
        response.status,
        sanitizeErrorResponse(errorBody)
      );
    }
    const data = (await response.json()) as { data?: Array<Record<string, unknown>> };
    return (data.data || []) as Array<Record<string, unknown> & { categories?: string[] }>;
  }

  /**
   * Edit an image using img2img, optionally fusing multiple source images.
   *
   * @param prompt - Text description of the desired edit
   * @param image - A base64 `data:image/...` URI, or an array of 2–4 such URIs
   *   to fuse (image fusion). Caps: `openai/*` up to 4, `google/*` up to 3.
   *   A `mask` cannot be combined with multiple source images.
   * @param options - Optional edit parameters
   * @returns ImageResponse with edited image URLs
   */
  async imageEdit(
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
    const data = await this.requestWithPaymentRaw("/v1/images/image2image", body);
    return data as unknown as ImageResponse;
  }

  /**
   * Standalone search over web and news. For X/Twitter, use chat on an
   * `xai/*` model with an `x_search` tool.
   *
   * @param query - Search query
   * @param options - Optional search parameters
   * @returns SearchResult with summary and citations
   */
  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const body: Record<string, unknown> = {
      query,
      max_results: options?.maxResults || 10,
    };
    if (options?.sources !== undefined) body.sources = options.sources;
    if (options?.fromDate !== undefined) body.from_date = options.fromDate;
    if (options?.toDate !== undefined) body.to_date = options.toDate;

    const data = await this.requestWithPaymentRaw("/v1/search", body);
    return data as unknown as SearchResult;
  }

  /**
   * Typed judgments (OpenAI Decisions-compatible, `gpt-6-luna`): send
   * evidence and questions with a fixed answer space, get one typed answer
   * per question instead of text.
   *
   * Priced on input tokens only. With a wallet the 402 quotes an upper-bound
   * estimate of them plus the $0.001 transaction fee, and that quote settles;
   * with an API key the account is billed on the tokens the provider reports.
   * A request over the gateway's limits is refused with a 400 before payment.
   *
   * A `choice` always picks one of your values, so give it a `none` value for
   * inputs that fit nothing.
   *
   * @example
   * const { answers } = await client.decisions({
   *   input: 'My card was charged twice for one order.',
   *   questions: [
   *     { type: 'predicate', name: 'urgent', instructions: 'Does this need a reply today?' },
   *     { type: 'choice', name: 'team', instructions: 'Which team owns this?',
   *       choices: [{ value: 'billing', description: 'payments and refunds' },
   *                 { value: 'shipping', description: 'delivery' },
   *                 { value: 'none', description: 'fits no team' }] },
   *   ],
   * });
   */
  async decisions(request: DecisionsRequest): Promise<DecisionsResponse> {
    const body = buildDecisionsBody(request);
    const response = await this.requestWithPayment("/v1/decisions", body);
    return response as unknown as DecisionsResponse;
  }

  /**
   * Generic Exa endpoint proxy (POST). Useful when you need an Exa API
   * surface that the typed wrappers below don't expose.
   *
   * @param path - Exa endpoint segment: "search" | "find-similar" | "contents" | "answer"
   * @param body - Request body (see Exa API docs)
   *
   * @example
   * const results = await client.exa("search", { query: "latest AI research", numResults: 5 });
   */
  async exa(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.requestWithPaymentRaw(`/v1/exa/${path}`, body);
  }

  /**
   * Neural web search via Exa. Returns semantically relevant URLs and metadata.
   * Understands meaning, not just keywords.
   *
   * @param query - Natural language search query
   * @param options - Optional filters (numResults, category, date range, domains)
   */
  async exaSearch(query: string, options?: ExaSearchOptions): Promise<ExaSearchResponse> {
    const body: Record<string, unknown> = { query };
    if (options?.numResults !== undefined) body.numResults = options.numResults;
    if (options?.category !== undefined) body.category = options.category;
    if (options?.startPublishedDate !== undefined) body.startPublishedDate = options.startPublishedDate;
    if (options?.endPublishedDate !== undefined) body.endPublishedDate = options.endPublishedDate;
    if (options?.includeDomains !== undefined) body.includeDomains = options.includeDomains;
    if (options?.excludeDomains !== undefined) body.excludeDomains = options.excludeDomains;
    const data = await this.requestWithPaymentRaw("/v1/exa/search", body);
    return (data as { data: ExaSearchResponse }).data;
  }

  /**
   * Ask a question and get a cited, synthesized answer grounded in real web sources.
   * No hallucinations — every claim is backed by a citation.
   *
   * @param query - The question to answer
   */
  async exaAnswer(query: string): Promise<ExaAnswerResponse> {
    const data = await this.requestWithPaymentRaw("/v1/exa/answer", { query });
    return (data as { data: ExaAnswerResponse }).data;
  }

  /**
   * Fetch full Markdown text content from a list of URLs. Billed per URL.
   * Returns clean text ready to feed into an LLM context window.
   *
   * @param urls - Array of URLs to fetch (up to 100)
   */
  async exaContents(urls: string[]): Promise<ExaContentsResponse> {
    const data = await this.requestWithPaymentRaw("/v1/exa/contents", { urls });
    return (data as { data: ExaContentsResponse }).data;
  }

  /**
   * Find pages semantically similar to a given URL.
   * Useful for discovering competitors, alternatives, and related resources.
   *
   * @param url - Reference URL
   * @param options - Optional filters (numResults, excludeSourceDomain)
   */
  async exaFindSimilar(url: string, options?: ExaFindSimilarOptions): Promise<ExaSearchResponse> {
    const body: Record<string, unknown> = { url };
    if (options?.numResults !== undefined) body.numResults = options.numResults;
    if (options?.excludeSourceDomain !== undefined) body.excludeSourceDomain = options.excludeSourceDomain;
    const data = await this.requestWithPaymentRaw("/v1/exa/find-similar", body);
    return (data as { data: ExaSearchResponse }).data;
  }

  /**
   * Mint a one-time Coinbase Onramp link to fund this wallet with USDC on Base.
   *
   * FREE — the x402 signature only authenticates the wallet (no payment is
   * charged). Because the funding address must equal the signing wallet, this
   * mints a `pay.coinbase.com` link prefilled for `address` so a card/bank can
   * top it up (60+ fiat currencies → Base USDC). Base / USDC only.
   *
   * The returned URL is single-use and expires in ~5 minutes — mint it at click
   * time and never cache it. The funding `address` must match the signing wallet.
   *
   * @param address - Destination Base wallet address (0x + 40 hex chars). Must
   *                  equal the signing wallet that funds it.
   * @returns `{ url }` — a one-time https://pay.coinbase.com/... link.
   *
   * @example
   * const { url } = await client.onramp(client.getWalletAddress());
   * console.log(`Fund your wallet: ${url}`);
   */
  async onramp(address: string): Promise<OnrampResult> {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      throw new Error("address must be a 0x-prefixed 40-hex-character Base address");
    }
    const data = await this.requestWithPaymentRaw("/v1/onramp/token", {
      address,
      network: "base",
      asset: "USDC",
    });
    const url = typeof data.url === "string" ? data.url : "";
    if (!url.startsWith("https://pay.coinbase.com/")) {
      throw new APIError("gateway returned no onramp url", 502, { message: "gateway returned no onramp url" });
    }
    return { url };
  }

  /**
   * Get USDC balance on Base mainnet.
   *
   * @returns USDC balance as a float (6 decimal places normalized)
   *
   * @example
   * const balance = await client.getBalance();
   * console.log(`Balance: $${balance.toFixed(2)} USDC`);
   */
  async getBalance(): Promise<number> {
    const usdcContract = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const configuredRpc =
      typeof process !== "undefined" && process.env ? process.env.BASE_RPC_URL : undefined;
    const rpcs = [
      configuredRpc,
      "https://base-rpc.publicnode.com",
      "https://mainnet.base.org",
      "https://base.llamarpc.com",
    ].filter((rpc): rpc is string => Boolean(rpc));

    const selector = "0x70a08231";
    const paddedAddress = this.account.address.slice(2).toLowerCase().padStart(64, "0");
    const data = selector + paddedAddress;

    const payload = {
      jsonrpc: "2.0",
      method: "eth_call",
      params: [{ to: usdcContract, data }, "latest"],
      id: 1,
    };

    let lastError: unknown;
    for (const rpc of rpcs) {
      try {
        const response = await fetch(rpc, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok) throw new Error(`Base RPC returned ${response.status}`);
        const result = (await response.json()) as { result?: string; error?: unknown };
        if (!result.result || result.error) throw new Error("Base RPC returned no balance result");
        const balanceRaw = parseInt(result.result || "0x0", 16);
        return balanceRaw / 1_000_000;
      } catch (e) {
        lastError = e;
      }
    }
    throw lastError || new Error("All RPCs failed");
  }

  /**
   * Query Predexon prediction market data (GET endpoints).
   *
   * Access real-time data from Polymarket, Kalshi, Limitless, Opinion, Predict.Fun, Binance Futures, UMA and sports markets.
   * Powered by Predexon. Billed per request.
   *
   * @param path - Endpoint path, e.g. "polymarket/events", "kalshi/markets/12345"
   * @param params - Query parameters passed to the endpoint
   *
   * @example
   * const events = await client.pm("polymarket/events");
   * const market = await client.pm("kalshi/markets/KXBTC-25MAR14");
   * const results = await client.pm("polymarket/search", { q: "bitcoin" });
   */
  async pm(path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.getWithPaymentRaw(`/v1/pm/${path}`, params);
  }

  /**
   * Structured query for Predexon prediction market data (POST endpoints).
   *
   * For endpoints that require a JSON body, e.g. bulk wallet identity lookup.
   * Tier 1 =, Tier 2 =
   *
   * @param path - Endpoint path, e.g. "polymarket/wallet/identities"
   * @param query - JSON body for the structured query
   *
   * @example
   * const batch = await client.pmQuery("polymarket/wallet/identities", {
   *   addresses: ["0xabc...", "0xdef..."],
   * });
   */
  async pmQuery(path: string, query: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.requestWithPaymentRaw(`/v1/pm/${path}`, query);
  }

  // ── PM convenience helpers (Predexon v2) ─────────────────────────────────
  // Thin wrappers over pm() / pmQuery() for the most common v2 endpoints.

  /** RETIRED — `/v1/pm/markets` no longer exists.
   *
   * Predexon sunset market matching on 2026-07-20 and the whole canonical layer
   * went with it, so this path returns 410 upstream. Use
   * `pm("markets/search", { q })` for cross-venue lookups.
   *
   * Kept as a throwing stub rather than deleted so upgrading does not break
   * property access; it throws before any network I/O.
   *
   * @throws {RetiredEndpointError} always. */
  async pmMarkets(_params?: Record<string, string>): Promise<Record<string, unknown>> {
    throw new RetiredEndpointError(
      "/v1/pm/markets was sunset by Predexon on 2026-07-20 (upstream 410). " +
        'Use pm("markets/search", { q }) for cross-venue lookups.',
    );
  }

  /** RETIRED — `/v1/pm/markets/listings` no longer exists (410, sunset
   * 2026-07-20 with market matching). Use `pm("markets/search", { q })`.
   *
   * @throws {RetiredEndpointError} always. */
  async pmListings(_params?: Record<string, string>): Promise<Record<string, unknown>> {
    throw new RetiredEndpointError(
      "/v1/pm/markets/listings was sunset by Predexon on 2026-07-20 (upstream 410). " +
        'Use pm("markets/search", { q }) for cross-venue lookups.',
    );
  }

  /** RETIRED — `/v1/pm/outcomes/{predexonId}` no longer exists (410, sunset
   * 2026-07-20 with market matching). Use `pm("markets/search", { q })`.
   *
   * @throws {RetiredEndpointError} always. */
  async pmOutcome(_predexonId: string): Promise<Record<string, unknown>> {
    throw new RetiredEndpointError(
      "/v1/pm/outcomes/{predexon_id} was sunset by Predexon on 2026-07-20 (upstream 410). " +
        'Use pm("markets/search", { q }) for cross-venue lookups.',
    );
  }

  /** Polymarket markets with cursor-based keyset pagination (use pagination_key).
   * Tier 1. */
  async pmPolymarketMarketsKeyset(params?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.pm("polymarket/markets/keyset", params);
  }

  /** Polymarket events with cursor-based keyset pagination (use pagination_key).
   * Tier 1. */
  async pmPolymarketEventsKeyset(params?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.pm("polymarket/events/keyset", params);
  }

  /** List available sports categories. Tier 1.
   *
   * NOTE: upstream returns 500 for every `sports/*` path as of 2026-08-04.
   * The route still resolves, so this works again the moment Predexon restores
   * it, but do not build on it yet. */
  async pmSportsCategories(): Promise<Record<string, unknown>> {
    return this.pm("sports/categories");
  }

  /** List sports markets grouped by game. Filter with league, sport_type,
   * status, venue. Tier 1.
   *
   * NOTE: upstream returns 500 for every `sports/*` path as of 2026-08-04. */
  async pmSportsMarkets(params?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.pm("sports/markets", params);
  }

  /** Fetch identity + profile metadata for one wallet (ENS, Twitter, portfolio,
   * etc.). Tier 2. */
  async pmWalletIdentity(wallet: string): Promise<Record<string, unknown>> {
    return this.pm(`polymarket/wallet/identity/${wallet}`);
  }

  /** Bulk identity lookup for up to 200 wallet addresses (POST). Tier 2. */
  async pmWalletIdentities(addresses: string[]): Promise<Record<string, unknown>> {
    return this.pmQuery("polymarket/wallet/identities", { addresses });
  }

  /** Discover wallets connected to a seed address via on-chain transfers and
   * identity proofs. Tier 2. */
  async pmWalletCluster(address: string): Promise<Record<string, unknown>> {
    return this.pm(`polymarket/wallet/${address}/cluster`);
  }

  // ============================================================
  // DefiLlama (DeFi protocols / TVL / yields / prices)
  // ============================================================

  /**
   * Query DefiLlama DeFi data (GET passthrough). Powered by DefiLlama.
   * for protocols / protocol/{slug} / chains / yields;
   * for prices/{coins}.
   *
   * @param path - e.g. "protocols", "protocol/aave", "chains", "yields",
   *               "prices/coingecko:bitcoin,base:0x..."
   * @param params - Query parameters passed through to DefiLlama
   */
  async defi(path: string, params?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.getWithPaymentRaw(`/v1/defillama/${path}`, params);
  }

  /**
   * On-chain US stock price from tokenized-stock DEX pools, paid per call.
   * This client's chain decides the market: Base (blockrun.ai, Coinbase
   * Tokenized Stocks) or Solana (sol.blockrun.ai, xStocks). Returns the full
   * response: price, every pool, the dividend multiplier, the US session and
   * SEC company facts. A ticker with no market on this chain throws a 404
   * APIError before anything is signed.
   */
  async stockPrice(symbol: string): Promise<OnchainStockQuote> {
    if (!symbol) throw new Error("symbol is required");
    return (await this.getWithPaymentRaw(`/v1/stocks/us/price/${encodeURIComponent(symbol)}`)) as unknown as OnchainStockQuote;
  }

  /** All DeFi protocols with TVL. */
  async defiProtocols(): Promise<Record<string, unknown>> {
    return this.defi("protocols");
  }

  /** Single protocol details + historical TVL. */
  async defiProtocol(slug: string): Promise<Record<string, unknown>> {
    return this.defi(`protocol/${slug}`);
  }

  /** Current TVL of every chain. */
  async defiChains(): Promise<Record<string, unknown>> {
    return this.defi("chains");
  }

  /** Yield pools with APY/TVL. */
  async defiYields(params?: Record<string, string>): Promise<Record<string, unknown>> {
    return this.defi("yields", params);
  }

  /** Token price lookup. Coins like "coingecko:bitcoin" or "{chain}:{address}". */
  async defiPrices(coins: string | string[]): Promise<Record<string, unknown>> {
    const joined = Array.isArray(coins) ? coins.join(",") : coins;
    return this.defi(`prices/${joined}`);
  }

  // ============================================================
  // 0x DEX (swap quotes + gasless) — free passthrough
  // ============================================================

  /**
   * Query the 0x Swap / Gasless APIs (free — no x402 payment; BlockRun
   * takes an on-chain affiliate fee on executed swaps instead).
   *
   * @param path - "price", "quote", "gasless/price", "gasless/quote",
   *               "gasless/submit" (POST), "gasless/status/{hash}",
   *               "gasless/approval-tokens", "gasless/chains", "swap/chains"
   * @param params - Query params (chainId, sellToken, buyToken, sellAmount, taker, ...)
   * @param body - JSON body — pass to switch to POST (gasless/submit only)
   */
  async dex(
    path: string,
    params?: Record<string, string>,
    body?: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    if (body) return this.requestWithPaymentRaw(`/v1/zerox/${path}`, body);
    return this.getWithPaymentRaw(`/v1/zerox/${path}`, params);
  }

  /** Indicative Permit2 swap price — no commitment (free). */
  async dexPrice(params: Record<string, string>): Promise<Record<string, unknown>> {
    return this.dex("price", params);
  }

  /** Firm Permit2 swap quote with permit2.eip712 + tx data (free). */
  async dexQuote(params: Record<string, string>): Promise<Record<string, unknown>> {
    return this.dex("quote", params);
  }

  /** Gasless indicative price quote (free). */
  async dexGaslessPrice(params: Record<string, string>): Promise<Record<string, unknown>> {
    return this.dex("gasless/price", params);
  }

  /** Gasless firm quote — returns trade.eip712 to sign (free). */
  async dexGaslessQuote(params: Record<string, string>): Promise<Record<string, unknown>> {
    return this.dex("gasless/quote", params);
  }

  /** Submit a signed gasless trade; the 0x relayer pays gas (free). */
  async dexGaslessSubmit(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.dex("gasless/submit", undefined, body);
  }

  /** Poll a gasless trade's status by tradeHash (free). */
  async dexGaslessStatus(tradeHash: string): Promise<Record<string, unknown>> {
    return this.dex(`gasless/status/${tradeHash}`);
  }

  /** Chains where the Swap API is supported (free). */
  async dexChains(): Promise<Record<string, unknown>> {
    return this.dex("swap/chains");
  }

  /** Chains where the Gasless API is supported (free). */
  async dexGaslessChains(): Promise<Record<string, unknown>> {
    return this.dex("gasless/chains");
  }

  // ============================================================
  // Modal Sandbox (pay-per-call cloud compute)
  // ============================================================

  /**
   * Call the Modal sandbox compute API (POST passthrough).
   *
   * @param path - "sandbox/create" (CPU / GPU tiers), "sandbox/exec",
   *               "sandbox/status", "sandbox/terminate"
   * @param body - JSON body for the endpoint
   */
  async modal(path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.requestWithPaymentRaw(`/v1/modal/${path}`, body ?? {});
  }

  /** Create a sandboxed compute environment (CPU / GPU tiers). */
  async modalSandboxCreate(body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.modal("sandbox/create", body);
  }

  /** Execute a command in a sandbox; returns stdout/stderr. */
  async modalSandboxExec(
    sandboxId: string,
    command: string[],
    extra?: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    return this.modal("sandbox/exec", { sandbox_id: sandboxId, command, ...extra });
  }

  /** Check a sandbox's status. */
  async modalSandboxStatus(sandboxId: string): Promise<Record<string, unknown>> {
    return this.modal("sandbox/status", { sandbox_id: sandboxId });
  }

  /** Terminate a sandbox. */
  async modalSandboxTerminate(sandboxId: string): Promise<Record<string, unknown>> {
    return this.modal("sandbox/terminate", { sandbox_id: sandboxId });
  }

  /**
   * Get current session spending.
   *
   * @returns Object with totalUsd and calls count
   *
   * @example
   * const spending = client.getSpending();
   * console.log(`Spent $${spending.totalUsd.toFixed(4)} across ${spending.calls} calls`);
   */
  getSpending(): Spending {
    if (this.apiAuth) throw new Error("Account usage is available at https://user.blockrun.ai/dashboard; getSpending() tracks x402 settlements only.");
    return {
      totalUsd: this.sessionTotalUsd,
      calls: this.sessionCalls,
    };
  }

  /**
   * Get the wallet address being used for payments.
   */
  getWalletAddress(): string {
    return this.account.address;
  }

}

export default LLMClient;
