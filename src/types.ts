import type { ApiKeyOptions } from "./api-key.js";
/**
 * Type definitions for BlockRun LLM SDK
 */

import type {
  RoutingConfig as CoreRoutingConfig,
  RoutingDecision as CoreRoutingDecision,
  TaskType as CoreTaskType,
  Tier as CoreTier,
} from "@blockrun/router-core";

// Tool calling types (OpenAI compatible)
export interface FunctionDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  strict?: boolean;
}

export interface Tool {
  type: "function";
  function: FunctionDefinition;
}

/**
 * xAI's server-side X search, for xai/* models. The gateway runs it on xAI's
 * Responses API; billed per X post fetched. https://docs.x.ai/developers/tools/x-search
 */
export interface XSearchTool {
  type: "x_search";
  /** Only these handles (≤20, without "@"). Not together with excludedXHandles. */
  allowedXHandles?: string[];
  /** Never these handles (≤20). Not together with allowedXHandles. */
  excludedXHandles?: string[];
  /** YYYY-MM-DD, inclusive. */
  fromDate?: string;
  /** YYYY-MM-DD, inclusive. */
  toDate?: string;
  enableImageUnderstanding?: boolean;
  enableVideoUnderstanding?: boolean;
}

/** xAI's server-side web search, for xai/* models. */
export interface WebSearchTool {
  type: "web_search";
  /** ≤5 domains. */
  allowedDomains?: string[];
  excludedDomains?: string[];
  enableImageUnderstanding?: boolean;
}

/** Anything `tools` accepts: function tools, plus xAI's search tools on xai/* models. */
export type AnyTool = Tool | XSearchTool | WebSearchTool;

/** A URL citation with its position in the answer text (xAI search). */
export interface UrlCitation {
  type: "url_citation";
  url: string;
  title?: string;
  start_index?: number;
  end_index?: number;
}

/** How a paid call settled — see `ChatResponse.settlement`. */
export interface Settlement {
  /** `exact`: one transfer at the quote. `batch`: metered from a payment channel. */
  scheme: "exact" | "batch" | "free" | "api-key";
  /** What was signed or authorised for this call, in USD. */
  quotedUsd: number;
  /** On-chain transaction (signature / hash), when the gateway reported one. */
  transaction?: string;
  network?: string;
  /** Present and false only when the gateway reported a failed settlement. */
  success?: false;
  /**
   * Why the gateway served this paid request without settling it, from
   * `X-Settlement-Skipped` (else `X-Payment-Waived`): `"free-fallback"` when a
   * free fallback model answered, or another reason the gateway names. Nothing
   * moved on chain, so `costUsd` is 0 and nothing was added to `getSpending()`.
   * `quotedUsd` still states what was signed.
   */
  skipped?: "free-fallback" | (string & {});
}

export interface FunctionCall {
  name: string;
  arguments: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: FunctionCall;
}

export type ToolChoice =
  | "none"
  | "auto"
  | "required"
  | { type: "function"; function: { name: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  name?: string; // For tool messages
  tool_call_id?: string; // For tool result messages
  tool_calls?: ToolCall[]; // For assistant messages with tool calls
  // Extended fields returned by reasoning-capable upstream providers
  // (DeepSeek Reasoner, Grok 4 / 4.20 reasoning, xAI multi-agent).
  // Backend strips these from inbound requests but may forward them on the
  // response side, so they are accepted as optional here.
  reasoning_content?: string;
  thinking?: string;
  /** URL citations with positions (xAI search answers). */
  annotations?: UrlCitation[];
}

export interface ChatChoice {
  index: number;
  message: ChatMessage;
  finish_reason?: "stop" | "length" | "content_filter" | "tool_calls";
}

export interface ChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  num_sources_used?: number; // Live Search sources used
  // Anthropic prompt caching — populated on anthropic/* models when cache
  // headers are sent. Reads are cheaper; writes incur a one-time surcharge.
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  /**
   * xAI search usage counts: x_search_calls, x_posts_fetched, x_users_fetched,
   * web_search_calls … (what xAI bills the search by).
   */
  server_side_tool_usage?: Record<string, number | undefined>;
}

export interface ChatResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: ChatChoice[];
  usage?: ChatUsage;
  citations?: string[]; // Live Search citation URLs
  /** xAI search: the searches the model ran (`{type, query, status}`). */
  search_calls?: Array<{ type: string; query?: string; status?: string }>;
  /**
   * What this call cost you, in USD: the metered charge under batch
   * settlement, the signed price under exact, 0 for a free call. Undefined in
   * API-key mode (billed to the account, see the dashboard).
   */
  costUsd?: number;
  /** How the call was paid, with the on-chain transaction when reported. */
  settlement?: Settlement;

  /**
   * Populated when the gateway transparently substituted a different
   * model for the one the caller asked for — typically because the
   * requested model errored and the gateway routed to a free fallback
   * to fulfil the request. When `used` is true:
   *   - `model` is the model that actually answered (vs `ChatResponse.model`
   *     which historically reflected the requested model id).
   *   - `settlementSkipped` is `true` when the gateway also skipped the
   *     on-chain settle — i.e. the user was not charged for this call
   *     because a free fallback served it.
   * Surfaced from the gateway's `X-Fallback-Used / X-Fallback-Model /
   * X-Settlement-Skipped` response headers. Absent when the headers
   * aren't present (most calls).
   */
  fallback?: {
    used: true;
    model?: string;
    settlementSkipped?: boolean;
  };
  /** Present when a `blockrun/auto|eco|premium` alias selected the model locally. */
  routing?: RoutingDecision;
}

export interface Model {
  id: string;
  name: string;
  provider: string;
  description: string;
  /** Per 1M tokens. 0 when billingMode !== "paid". */
  inputPrice: number;
  /** Per 1M tokens. 0 when billingMode !== "paid". */
  outputPrice: number;
  contextWindow: number;
  maxOutput: number;
  categories: string[];
  available: boolean;
  type?: "llm" | "image"; // For listAllModels()
  /** One of "paid" (per-token), "flat" (flatPrice per request) or "free". */
  billingMode?: "paid" | "flat" | "free";
  /** Flat per-request price when billingMode === "flat". */
  flatPrice?: number;
  /**
   * Platform fee (percent) an x402 call pays on top of the per-token
   * `inputPrice` / `outputPrice`: cost = token cost x (1 + this / 100).
   * 0 for free, flat and media rows, and when the gateway does not publish it.
   */
  platformFeePercent?: number;
  /** True for deprecated/superseded models that remain routable. */
  hidden?: boolean;
}

// Image generation types
export interface ImageData {
  url: string;
  /** Original upstream URL (e.g. imgen.x.ai). Omitted for data URIs. */
  source_url?: string;
  /** True when the gateway mirrored the image to its GCS bucket. Omitted for data URIs. */
  backed_up?: boolean;
  revised_prompt?: string;
  b64_json?: string;
}

export interface ImageResponse {
  created: number;
  data: ImageData[];
}

export interface ImageModel {
  id: string;
  name: string;
  provider: string;
  description: string;
  pricePerImage: number;
  supportedSizes?: string[];
  maxPromptLength?: number;
  available: boolean;
  type?: "llm" | "image"; // For listAllModels()
}

export interface ImageClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 120000 for images) */
  timeout?: number;
}

export interface ImageGenerateOptions {
  /** Model ID (default: "google/nano-banana") */
  model?: string;
  /** Image size (default: "1024x1024") */
  size?: string;
  /** Number of images to generate (default: 1) */
  n?: number;
  /** Image quality (for supported models) */
  quality?: "standard" | "hd";
}

// Live Search types
export interface WebSearchSource {
  type: "web";
  country?: string;
  excludedWebsites?: string[];
  allowedWebsites?: string[];
  safeSearch?: boolean;
  enableImageUnderstanding?: boolean;
}

export interface XSearchSource {
  type: "x";
  /** ≤20 handles. Not together with excludedXHandles. */
  includedXHandles?: string[];
  excludedXHandles?: string[];
  /** Accepted for compatibility; xAI's x_search has no such filter. */
  postFavoriteCount?: number;
  /** Accepted for compatibility; xAI's x_search has no such filter. */
  postViewCount?: number;
  enableImageUnderstanding?: boolean;
  enableVideoUnderstanding?: boolean;
}

export interface NewsSearchSource {
  type: "news";
  country?: string;
  excludedWebsites?: string[];
  allowedWebsites?: string[];
  safeSearch?: boolean;
}

export interface RssSearchSource {
  type: "rss";
  links: string[];
}

export type SearchSource =
  | WebSearchSource
  | XSearchSource
  | NewsSearchSource
  | RssSearchSource;

export interface SearchParameters {
  mode?: "off" | "auto" | "on";
  sources?: SearchSource[];
  returnCitations?: boolean;
  fromDate?: string; // YYYY-MM-DD format
  toDate?: string; // YYYY-MM-DD format
  maxSearchResults?: number;
  /** Agentic search rounds xAI may run (1–10; gateway default 4). Bounds the per-post bill. */
  maxTurns?: number;
}

/** Usage info for Live Search sources */
export interface SearchUsage {
  /** Number of search sources used in the response */
  numSourcesUsed?: number;
}

// Spending tracking
export interface Spending {
  totalUsd: number;
  calls: number;
}

/** Pre-request cost estimate for a chat call */
export interface CostEstimate {
  /** Model ID used for the estimate */
  model: string;
  /** Estimated input token count */
  estimatedInputTokens: number;
  /** Estimated output token count */
  estimatedOutputTokens: number;
  /** Estimated cost in USD */
  estimatedCostUsd: number;
}

/** Per-call spending report with running session totals */
export interface SpendingReport {
  /** Model ID used */
  model: string;
  /** Input tokens consumed */
  inputTokens: number;
  /** Output tokens consumed */
  outputTokens: number;
  /** Cost of this call in USD */
  costUsd: number;
  /** Cumulative session spend in USD */
  sessionTotalUsd: number;
  /** Total number of calls in this session */
  sessionCalls: number;
}

/** Chat response bundled with its spending report */
export interface ChatResponseWithCost {
  /** The chat completion response */
  response: ChatResponse;
  /** Spending report for this call */
  spendingReport: SpendingReport;
}

export interface ResourceInfo {
  url: string;
  description?: string;
  mimeType?: string;
}

export interface PaymentRequirement {
  scheme: string;
  network: string;
  asset: string;
  amount?: string;
  maxAmountRequired?: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: {
    name?: string;
    version?: string;
  };
}

export interface PaymentRequired {
  x402Version: number;
  accepts: PaymentRequirement[];
  resource?: ResourceInfo;
  /** x402 v2 extensions the gateway declares, keyed by extension name. */
  extensions?: Record<string, unknown>;
}

/**
 * Opt-in spend ceiling, shared by every client that signs x402 payments.
 *
 * Ignored in API-key mode, where nothing is signed: account spend is governed
 * by the account's own limits at https://user.blockrun.ai.
 */
export interface SpendLimitOptions {
  /**
   * The most one payment may cost, in USD. A 402 that asks for more is refused
   * with {@link SpendLimitError} before anything is signed or sent, so nothing
   * settles. Unset (the default) signs whatever the gateway quotes.
   *
   * Checked against the amount actually signed, on every exact payment this
   * client signs: the first payment of a call and any re-sign it makes. Must be
   * a positive, finite number.
   *
   * Solana batch settlement (`SolanaLLMClient`'s `batch` option): a call is
   * charged what it cost, at most the ceiling its 402 quotes, and that ceiling
   * is checked against this limit before the payer signs or opens anything.
   * The channel deposit is a different thing: refundable escrow that can be
   * several calls' worth, bounded by `batch.maxDeposit`, not by this limit.
   */
  maxCostPerCall?: number;
}

export interface LLMClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x). Optional if BASE_CHAIN_WALLET_KEY (or BLOCKRUN_WALLET_KEY) is set. */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 600000 / 600s; override via BLOCKRUN_CHAT_TIMEOUT env, in seconds) */
  timeout?: number;
}

/**
 * OpenAI-compatible response format. `{ type: "json_object" }` enables JSON
 * mode — honored across all providers by the gateway (native for OpenAI/Azure,
 * emulated via a raw-JSON system instruction for Anthropic/Bedrock).
 */
export type ResponseFormat =
  | { type: "text" }
  | { type: "json_object" }
  | { type: "json_schema"; json_schema: Record<string, unknown> };

/**
 * `reasoning_effort` values. The gateway passes the value through, and each
 * model accepts its own subset; xhigh/max exist on a few (e.g. Reflection
 * Beam, Z.ai GLM), none/minimal only on models that can stop reasoning.
 */
export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ChatOptions {
  /** System prompt */
  system?: string;
  /** Max tokens to generate */
  maxTokens?: number;
  /** Sampling temperature */
  temperature?: number;
  /** Nucleus sampling parameter */
  topP?: number;
  /** Frequency penalty (-2 to 2), sent as `frequency_penalty`; omitted when unset */
  frequencyPenalty?: number;
  /** Presence penalty (-2 to 2), sent as `presence_penalty`; omitted when unset */
  presencePenalty?: number;
  /** Enable Live Search (shortcut for searchParameters.mode = "on") */
  search?: boolean;
  /** Full Live Search configuration (for search-enabled models) */
  searchParameters?: SearchParameters;
  /** Response format, e.g. { type: "json_object" } for JSON mode */
  responseFormat?: ResponseFormat;
  /** Up to 4 stop sequences (forwarded natively / mapped to stop_sequences) */
  stop?: string | string[];
  /**
   * Reasoning effort for reasoning models, sent as `reasoning_effort`. Omitted
   * when unset, so the model's own default applies (some default to their
   * HIGHEST effort, e.g. Reflection Beam defaults to "max"). Accepted values
   * are per model; the gateway maps "none"/"minimal" to the lowest effort a
   * model accepts when it cannot turn reasoning off. Reasoning tokens bill as
   * output tokens.
   */
  reasoningEffort?: ReasoningEffort;
  /**
   * Models to try in order if the primary returns a transient error
   * (timeout, network, 5xx). 4xx and PaymentError still propagate
   * immediately. `smartChat` populates this from the routing tier's
   * fallback chain automatically.
   */
  fallbackModels?: string[];
}

export interface ChatCompletionOptions {
  /** Max tokens to generate */
  maxTokens?: number;
  /** Sampling temperature */
  temperature?: number;
  /** Nucleus sampling parameter */
  topP?: number;
  /** Frequency penalty (-2 to 2), sent as `frequency_penalty`; omitted when unset */
  frequencyPenalty?: number;
  /** Presence penalty (-2 to 2), sent as `presence_penalty`; omitted when unset */
  presencePenalty?: number;
  /** Enable Live Search (shortcut for searchParameters.mode = "on") */
  search?: boolean;
  /** Full Live Search configuration (for search-enabled models) */
  searchParameters?: SearchParameters;
  /** Tool definitions: function tools, plus x_search / web_search on xai/* models */
  tools?: AnyTool[];
  /** Tool selection strategy */
  toolChoice?: ToolChoice;
  /** Response format, e.g. { type: "json_object" } for JSON mode */
  responseFormat?: ResponseFormat;
  /** Up to 4 stop sequences (forwarded natively / mapped to stop_sequences) */
  stop?: string | string[];
  /**
   * Reasoning effort for reasoning models, sent as `reasoning_effort`. Omitted
   * when unset, so the model's own default applies (some default to their
   * HIGHEST effort, e.g. Reflection Beam defaults to "max"). Accepted values
   * are per model; the gateway maps "none"/"minimal" to the lowest effort a
   * model accepts when it cannot turn reasoning off. Reasoning tokens bill as
   * output tokens.
   */
  reasoningEffort?: ReasoningEffort;
  /**
   * Models to try in order if the primary returns a transient error
   * (timeout, network, 5xx). 4xx and PaymentError still propagate
   * immediately.
   */
  fallbackModels?: string[];
  /**
   * Per-call timeout in ms, overriding the client's `timeout` for every request
   * of this call (both `LLMClient` and `SolanaLLMClient`). Search and long
   * reasoning calls can need more than the 60 s default.
   */
  timeout?: number;
}

// Smart routing types (shared product-neutral Router Core integration).
//
// Derived from '@blockrun/router-core', pinned here to an immutable commit so
// the SDK's runtime and public declarations cannot drift.
// tsup's DTS bundling inlines the derived declarations into this package's
// shipped .d.ts, so npm consumers install no separate routing package to
// typecheck against this SDK. (`TierConfig` is not exported by router-core,
// hence the indexed access.)
export type RoutingProfile = "eco" | "auto" | "premium";

export type RoutingTier = CoreTier;

/**
 * Request classification produced by the bundled Router Core V3 portfolio
 * router. Present on decisions with `method: "portfolio"`.
 */
export type RoutingTaskType = CoreTaskType;

/** Primary model + ordered fallbacks for one routing tier. */
export type RoutingTierConfig = CoreRoutingConfig["tiers"][CoreTier];

export interface RoutingDecision extends CoreRoutingDecision {
  /**
   * Remaining gateway-callable models, in the router's ranked order.
   * `chat()` walks this list when the primary model hits a transient error
   * (timeout, network, 429, 5xx). Excludes the primary itself. The router's
   * proxy-namespace `free/*` ids appear here as their `nvidia/*` gateway
   * ids (or are dropped when the mapping is proxy-only).
   */
  fallbacks?: string[];
}

export interface SmartChatOptions extends ChatOptions {
  /** Routing profile: eco (budget), auto (balanced), premium (best quality) */
  routingProfile?: RoutingProfile;
  /** Maximum output tokens (used for cost estimation) */
  maxOutputTokens?: number;
}

export interface SmartChatCompletionOptions extends ChatCompletionOptions {
  /** Routing profile: eco (budget), auto (balanced), premium (best quality) */
  routingProfile?: RoutingProfile;
  /** Maximum output tokens used for route cost/capacity estimation. */
  maxOutputTokens?: number;
}

export interface SmartChatResponse {
  /** The AI response text */
  response: string;
  /** Which model was selected by smart routing */
  model: string;
  /** Routing decision metadata */
  routing: RoutingDecision;
}

export interface SmartChatCompletionResponse {
  /** Full OpenAI-compatible response, including tool calls. */
  response: ChatResponse;
  /** Model selected before any transient runtime fallback. */
  model: string;
  /** Local routing decision and ordered fallback candidates. */
  routing: RoutingDecision;
}

// Standalone search result
export interface SearchResult {
  query: string;
  summary: string;
  citations?: Array<Record<string, string>>;
  sources_used?: number;
  model?: string;
}

// ── Decisions (typed judgments, OpenAI Decisions-compatible) ──────────────

/** One value a `choice` question may answer with. */
export interface DecisionChoice {
  value: string;
  description?: string;
}

/** One rung of a `score` rubric. Levels are listed lowest first. */
export interface DecisionLevel {
  label: string;
  description?: string;
}

/**
 * A question with a fixed answer space. `name` keys the answer; `instructions`
 * is what the model judges. Extra fields are forwarded as given.
 */
export type DecisionQuestion =
  | { type: "predicate"; name: string; instructions: string; [k: string]: unknown }
  | { type: "choice"; name: string; instructions: string; choices: DecisionChoice[]; [k: string]: unknown }
  | { type: "score"; name: string; instructions: string; levels: DecisionLevel[]; [k: string]: unknown };

/** A message of {@link DecisionsRequest.input}: text parts and inline `data:image/*` images. */
export interface DecisionInputMessage {
  role: string;
  content: unknown;
}

export interface DecisionsRequest {
  /** `"gpt-6-luna"` (the default), `"openai/gpt-6-luna"` or `"openai/gpt-6-luna-decisions"`. */
  model?: string;
  /** The evidence: a string, or messages whose content holds text and inline base64 images (no hosted URLs). */
  input: string | DecisionInputMessage[];
  /** Up to 64 questions, one typed answer each. */
  questions: DecisionQuestion[];
  /** Forwarded to the provider and billed as input. */
  metadata?: Record<string, string>;
}

/** The answer to one question, keyed by the question's `name`. */
export type DecisionAnswer =
  | { type: "predicate"; name: string; probability: number; [k: string]: unknown }
  | {
      type: "choice";
      name: string;
      /** One of the question's `choices[].value`, always: give the question a `none` value for inputs that fit nothing. */
      choice: string;
      /** One entry per choice, in the order given. */
      probabilities: Array<{ value: string; probability: number }>;
      confidence: number;
      [k: string]: unknown;
    }
  | {
      type: "score";
      name: string;
      /** Probability-weighted position on the rubric (0 = the first level). */
      score: number;
      /** One entry per level, lowest first; `value` is the level's index. */
      probabilities: Array<{ value: number; label: string; probability: number }>;
      confidence: number;
      [k: string]: unknown;
    };

export interface DecisionsResponse {
  /** BlockRun's id for the call (`decision_<hex>`), when the gateway returns one. */
  id?: string;
  model: string;
  [k: string]: unknown;
  /** One answer per question, in the order asked. */
  answers: DecisionAnswer[];
  /** Only input tokens are billed; `output_tokens` is 0. */
  usage?: { input_tokens: number; output_tokens: number; total_tokens: number; [k: string]: unknown };
  /**
   * What this call added to `getSpending()`: the signed quote under `exact`,
   * the metered charge under Solana batch settlement. Undefined with an API key.
   */
  costUsd?: number;
  /** Settlement details, when a wallet payment was made. */
  settlement?: Settlement;
}

// Image editing options
export interface ImageEditOptions {
  /** Model ID (default: "openai/gpt-image-2") */
  model?: string;
  /** Optional base64-encoded mask image */
  mask?: string;
  /** Image size (default: "1024x1024") */
  size?: string;
  /** Number of images to generate (default: 1) */
  n?: number;
}

// Music / Audio types

export interface AudioTrack {
  url: string;
  duration_seconds?: number;
  lyrics?: string;
}

export interface MusicResponse {
  created: number;
  model: string;
  data: AudioTrack[];
  txHash?: string;
}

export interface AudioModel {
  id: string;
  name: string;
  provider: string;
  description: string;
  pricePerTrack: number;
  maxDurationSeconds: number;
  supportsLyrics: boolean;
  supportsInstrumental: boolean;
  available: boolean;
  type: "audio";
}

export interface MusicClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 210000 — music gen takes 1-3 min) */
  timeout?: number;
}

/** Music models served on `POST /v1/audio/generations`. */
export type MusicModelId =
  /** Default. Full-length ~3 min song; takes 1-3 min; ignores `durationSeconds`. */
  | "minimax/music-2.5+"
  /** Legacy id: the gateway remaps it to `minimax/music-2.5+`. */
  | "minimax/music-2.5"
  /** Google Lyria 3.5. Songs up to a few minutes; length follows `durationSeconds` approximately; ~15-60s; returns lyrics with timestamps. */
  | "google/lyria-3.5"
  /** Google Lyria 3 Clip. Always a 30-second clip (`durationSeconds` is ignored); ~15s. */
  | "google/lyria-3-clip"
  /**
   * ElevenLabs Music v2.5. Returns exactly `durationSeconds` (5-240, default
   * 30) and is priced PER SECOND of it; typically 3-7s. Takes no `lyrics` (the
   * gateway refuses them with a 400 before any payment): describe the song in
   * the prompt. Base, Solana and the account rail; not on Arc.
   */
  | "elevenlabs/music-v2.5";

export interface MusicGenerateOptions {
  /**
   * Model ID (default: "minimax/music-2.5+"). Each is priced flat per track,
   * whatever its length, except `elevenlabs/music-v2.5`, which is priced per
   * second of `durationSeconds`: see `GET /v1/audio/models` for the live price.
   */
  model?: MusicModelId;
  /** Generate without vocals (default: true) */
  instrumental?: boolean;
  /** Custom lyrics — cannot be used with instrumental: true, nor with `elevenlabs/music-v2.5` */
  lyrics?: string;
  /**
   * Target length in seconds (5-240), sent as `duration_seconds`.
   * `elevenlabs/music-v2.5` returns exactly this length and is billed on it
   * (default 30 when omitted); `google/lyria-3.5` follows it approximately;
   * the clip is always 30s and MiniMax always ~3 min. Only ElevenLabs' price
   * depends on it.
   */
  durationSeconds?: number;
}

// Speech (TTS / sound effects) types — BlockRun Voice (ElevenLabs)

/** A single synthesized audio clip. */
export interface SpeechAudio {
  url: string;
  format?: string;
  characters?: number;
  credits?: number;
}

/** Response from speech synthesis or sound-effect generation. */
export interface SpeechResponse {
  created: number;
  model: string;
  data: SpeechAudio[];
  txHash?: string;
}

export interface SpeechClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 120000 — synthesis is synchronous) */
  timeout?: number;
}

/** TTS model IDs. Billed per 1k characters; rates at https://blockrun.ai/models. */
export type SpeechModel =
  | "elevenlabs/flash-v2.5"
  | "elevenlabs/turbo-v2.5"
  | "elevenlabs/multilingual-v2"
  | "elevenlabs/v3";

/** Friendly voice aliases (raw ElevenLabs voice_ids also accepted). */
export type SpeechVoice =
  | "sarah"
  | "george"
  | "laura"
  | "charlie"
  | "river"
  | "roger"
  | "callum"
  | "harry"
  | (string & {});

export interface SpeechGenerateOptions {
  /** Speech model ID (default: "elevenlabs/flash-v2.5") */
  model?: SpeechModel | (string & {});
  /** Voice alias or raw ElevenLabs voice_id (default: "sarah") */
  voice?: SpeechVoice;
  /** Audio format (default: "mp3") */
  responseFormat?: "mp3" | "opus" | "pcm" | "wav";
  /** Playback speed 0.7-1.2 */
  speed?: number;
}

export interface SoundEffectOptions {
  /** Model ID (default: "elevenlabs/sound-effects") */
  model?: string;
  /** Target duration 0.5-22s (auto if unset) */
  durationSeconds?: number;
  /** 0-1, higher follows the prompt more literally */
  promptInfluence?: number;
  /** Audio format (default: "mp3") */
  responseFormat?: "mp3" | "opus" | "pcm" | "wav";
}

/** A voice entry returned by GET /v1/audio/voices. */
export interface VoiceInfo {
  voice_id: string;
  name?: string;
  alias?: string;
  category?: string;
  labels?: Record<string, string>;
  preview_url?: string;
  [key: string]: unknown;
}

// Multi-chain RPC types (/v1/rpc/{network})

export interface RpcClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 60000 — upstream gateway timeout is 20s) */
  timeout?: number;
}

/** A JSON-RPC 2.0 error object. */
export interface RpcError {
  code?: number;
  message?: string;
  data?: unknown;
}

/**
 * Response from a multi-chain JSON-RPC call.
 *
 * Standard JSON-RPC 2.0 envelope plus BlockRun gateway metadata pulled
 * from response headers (X-Network / X-Cache / X-Payment-Receipt).
 */
export interface RpcResponse<T = unknown> {
  jsonrpc?: string;
  id?: string | number | null;
  result?: T;
  error?: RpcError;
  /** Canonical network key, e.g. "ethereum" (from X-Network) */
  network?: string;
  /** Served from the gateway's method-aware cache (from X-Cache) */
  cacheHit?: boolean;
  /** x402 settlement tx hash (single calls) */
  txHash?: string;
}

/** A single request in a JSON-RPC batch (jsonrpc/id auto-filled if omitted). */
export interface RpcBatchRequest {
  method: string;
  params?: unknown[];
  id?: string | number;
  jsonrpc?: string;
}

// Voice Call types

/** Built-in Bland.ai voice presets. Any string is accepted (custom voice IDs work too). */
export type VoicePreset =
  | "nat"
  | "josh"
  | "maya"
  | "june"
  | "paige"
  | "derek"
  | "florian";

/** Bland.ai conversation model tier. */
export type CallModel = "base" | "enhanced" | "turbo";

export interface VoiceClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 60000 — initiation only) */
  timeout?: number;
}

export interface CallOptions {
  /** Destination phone number in E.164 format (e.g. "+14155552671"). US + Canada. */
  to: string;
  /** What the AI agent should do on the call. 10–4000 chars. */
  task: string;
  /** Your provisioned BlockRun caller-ID number (E.164). Must be wallet-owned. */
  from?: string;
  /** Voice preset or any Bland.ai voice ID. */
  voice?: VoicePreset | string;
  /** Maximum call length in minutes (1–30, default 5). */
  max_duration?: number;
  /** BCP-47 language code for STT/TTS (default "en-US"). */
  language?: string;
  /** Optional opening line spoken by the agent. */
  first_sentence?: string;
  /** If true, wait for the recipient to speak first. */
  wait_for_greeting?: boolean;
  /** Sensitivity for detecting recipient interruption (50–500 ms). */
  interruption_threshold?: number;
  /** Conversation model. */
  model?: CallModel;
}

export interface CallInitiatedResponse {
  call_id: string;
  status: string;
  poll_url: string;
  message?: string;
  /** On-chain payment receipt (Base tx hash). */
  txHash?: string;
}

/**
 * Bland.ai call status payload. Returned from getStatus.
 * Most fields are populated only after the call ends.
 */
export interface CallStatusResponse {
  call_id?: string;
  status?: string;
  to?: string;
  from?: string;
  /** ISO timestamp call started, or null while queued. */
  started_at?: string | null;
  /** ISO timestamp call ended, or null while in progress. */
  ended_at?: string | null;
  /** Total call length in seconds, once completed. */
  call_length?: number;
  /** URL to the call recording (mp3/wav). */
  recording_url?: string | null;
  /** Full text transcript of the call. */
  concatenated_transcript?: string | null;
  /** Per-turn transcript array. Shape comes from Bland.ai. */
  transcripts?: Array<Record<string, unknown>>;
  /** Why the call ended ("user_hangup", "agent_hangup", "timeout", …). */
  ended_reason?: string | null;
  /** Pass-through for anything Bland.ai adds. */
  [key: string]: unknown;
}

// Video types

export interface VideoClip {
  /** Permanent blockrun-hosted URL (falls back to upstream if backup fails) */
  url: string;
  /** Original upstream URL (e.g. vidgen.x.ai) */
  source_url?: string;
  /** Duration of the generated video */
  duration_seconds?: number;
  /** Upstream provider's request id (xAI) */
  request_id?: string;
  /** True when the gateway mirrored the video to its GCS bucket */
  backed_up?: boolean;
  /** Final frame image when returnLastFrame is requested and the provider returns it. */
  last_frame_url?: string;
  /** Whether the final frame was mirrored to BlockRun storage. */
  last_frame_backed_up?: boolean;
}

export interface VideoResponse {
  created: number;
  model: string;
  data: VideoClip[];
  txHash?: string;
}

export interface VideoModel {
  id: string;
  name: string;
  provider: string;
  description: string;
  pricePerSecond: number;
  defaultDurationSeconds: number;
  maxDurationSeconds: number;
  supportsImageInput: boolean;
  available: boolean;
  type: "video";
}

export interface VideoClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 300000 — video gen + polling up to 3 min) */
  timeout?: number;
}

export interface VideoGenerateOptions {
  /** Model ID (default: "xai/grok-imagine-video") */
  model?: "xai/grok-imagine-video" | string;
  /** Optional seed image URL for image-to-video */
  imageUrl?: string;
  /**
   * Virtual Portrait asset ID (`ta_xxxxxx`) — keeps the same AI character
   * across multiple Seedance videos. Enroll via `POST /v1/portrait/enroll`
   * (promotional rate, no KYC). **Seedance 2.0 fast/pro only.** Mutually exclusive
   * with `imageUrl`. Real-person likeness is not supported on BlockRun.
   */
  realFaceAssetId?: string;
  /**
   * First-and-last-frame interpolation: a second image that seeds the FINAL
   * frame so the model tweens from `imageUrl` → `lastFrameUrl`. Requires
   * `imageUrl` (the first frame) and a Seedance model
   * (1.5-pro, 2.0 / Fast / Mini, or 2.5).
   * Priced identically to image-to-video. Mutually exclusive with
   * `realFaceAssetId`.
   */
  lastFrameUrl?: string;
  /**
   * Omni / multi-reference: up to 9 (Seedance 2.0 / Fast / Mini) or 30
   * (Seedance 2.5) reference image URLs for character/style consistency. Cite
   * them as "image 1", "image 2" in the prompt. Mutually exclusive with
   * `imageUrl` / `lastFrameUrl` / `realFaceAssetId`.
   *
   * **Account API key only.** Reference media is served by `api.blockrun.ai`;
   * the wallet gateways (blockrun.ai, sol.blockrun.ai) refuse it with a 400
   * before any payment.
   */
  referenceImageUrls?: string[];
  /**
   * Reference-to-video: 1–3 http(s) motion/style video clips (Seedance 2.0 /
   * Fast / Mini). May be combined with `referenceImageUrls`; mutually exclusive
   * with frame seeds. `role` is optional and, when set, must be `"reference"`.
   * Adds a per-clip surcharge. **Account API key only** (see `referenceImageUrls`).
   */
  referenceVideos?: Array<{ url: string; role?: "reference" }>;
  /**
   * Reference audio: 1–3 http(s) clips, each ≤15.2s (Seedance 2.0 / Fast /
   * Mini). Requires `referenceImageUrls` or `referenceVideos` alongside it.
   * Adds a per-clip surcharge. **Account API key only** (see `referenceImageUrls`).
   */
  referenceAudios?: Array<{ url: string; role?: "reference" }>;
  /** Output bitrate mode. Seedance 2.0 / Fast / Mini / 2.5 only — other models get a 400. */
  bitrateMode?: "standard" | "high";
  /** Output container. Seedance 2.5 only — other models get a 400. */
  outputFormat?: "mp4" | "mov";
  /** Lock the camera. Seedance 1.5-pro only — other models get a 400. */
  cameraFixed?: boolean;
  /** End-user identifier forwarded for upstream abuse monitoring. Seedance only. */
  safetyIdentifier?: string;
  /**
   * Declare the intended mode. The gateway infers it from the media fields
   * anyway; when this is set and disagrees, it answers 400 (with the inferred
   * mode) before payment instead of rendering the wrong thing.
   */
  inputType?: "text" | "image" | "first_last_frame" | "reference";
  /** Duration to bill for (defaults to model's default duration) */
  durationSeconds?: number;
  /** Output aspect ratio. Token360 / Seedance only — silently ignored by xAI Grok. */
  aspectRatio?: "adaptive" | "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "9:21";
  /** Output resolution. Token360 / Seedance only. */
  resolution?: "360p" | "480p" | "540p" | "720p" | "1080p" | "1K" | "2K" | "4K";
  /**
   * Whether the model should produce a synced audio track. Token360 / Seedance
   * only — silently ignored by xAI Grok. When omitted, the gateway defaults to
   * `true` for every input: text, image-to-video, first/last frame, reference
   * images/video/audio and RealFace. Pass `false` for a silent clip. The price
   * is the same either way.
   */
  generateAudio?: boolean;
  /** Reproducibility seed when supported by the model. */
  seed?: number;
  /** Embed the upstream watermark on the output. Defaults to false at the gateway. */
  watermark?: boolean;
  /**
   * Return the last frame as an image alongside the clip — useful for chaining.
   * Read it from `data[0].last_frame_url` (absent if the upstream omits it).
   */
  returnLastFrame?: boolean;
}

// Search options for standalone search endpoint
export interface SearchOptions {
  /**
   * Source types to search: `"web"` and/or `"news"` (default `["web"]`). `"x"` is
   * rejected by the gateway; X search runs in chat on `xai/*` models (`x_search`).
   */
  sources?: string[];
  /** Maximum number of results (default: 10) */
  maxResults?: number;
  /** Start date filter (YYYY-MM-DD) */
  fromDate?: string;
  /** End date filter (YYYY-MM-DD) */
  toDate?: string;
}

// =============================================================================
// Exa Web Search Types
// =============================================================================

export interface ExaSearchOptions {
  /** Number of results to return (default: 10, max: 100) */
  numResults?: number;
  /** Restrict to a content category */
  category?: "github" | "news" | "research paper" | "linkedin profile" | "personal site" | "tweet" | "financial report" | "pdf" | "company";
  /** Only include pages published after this date (ISO 8601) */
  startPublishedDate?: string;
  /** Only include pages published before this date (ISO 8601) */
  endPublishedDate?: string;
  /** Only search within these domains */
  includeDomains?: string[];
  /** Exclude these domains from results */
  excludeDomains?: string[];
}

export interface ExaSearchItem {
  id: string;
  url: string;
  title: string;
  publishedDate?: string;
  author?: string;
  score?: number;
}

export interface ExaSearchResponse {
  requestId: string;
  resolvedSearchType: string;
  results: ExaSearchItem[];
  searchTime: number;
  costDollars: { total: number };
}

export interface ExaAnswerCitation {
  id: string;
  title: string;
  url: string;
  publishedDate?: string;
  favicon?: string;
}

export interface ExaAnswerResponse {
  requestId: string;
  answer: string;
  citations: ExaAnswerCitation[];
}

export interface ExaContentItem {
  id: string;
  url: string;
  title: string;
  text: string;
  author?: string | null;
}

export interface ExaContentsResponse {
  results: ExaContentItem[];
  costDollars: { total: number };
}

export interface ExaFindSimilarOptions {
  /** Number of results to return (default: 10, max: 100) */
  numResults?: number;
  /** Exclude pages from the same domain as the reference URL */
  excludeSourceDomain?: boolean;
}

// Coinbase Onramp Types
// =============================================================================

export interface OnrampResult {
  /** One-time https://pay.coinbase.com/... URL prefilled for this wallet. */
  url: string;
}

// Pyth-backed market-data types (crypto/fx/commodity/usstock/stocks).

export type PriceCategory = "crypto" | "fx" | "commodity" | "usstock" | "stocks";
export type StockMarket =
  | "us" | "hk" | "jp" | "kr" | "gb" | "de"
  | "fr" | "nl" | "ie" | "lu" | "cn" | "ca";
export type BarResolution = "1" | "5" | "15" | "60" | "240" | "D" | "W" | "M";
export type MarketSession = "pre" | "post" | "on";

export interface PricePoint {
  symbol: string;
  price: number;
  publishTime?: number; // unix seconds
  confidence?: number;
  feedId?: string;
  timestamp?: string;
  assetType?: string;
  category?: string;
  source?: string;
  free?: boolean;
  /** `false` for the daily-close feeds served today. */
  realtime?: boolean;
  /** The gateway's note on the data, e.g. "Daily close, not realtime. ..." */
  note?: string;
}

/**
 * What PriceClient.price returns: the typed fields plus every other field the
 * gateway sent, kept as-is (the on-chain US stock price carries chain, pools,
 * multiplier, usMarket, asset this way). The index signature lives here, not on
 * PricePoint, so PricePoint itself stays strict for everyone else.
 */
export type PricePointWithExtras = PricePoint & Record<string, unknown>;

/**
 * On-chain US stock price: GET /v1/stocks/us/price/{symbol}. blockrun.ai prices
 * Coinbase Tokenized Stocks on Base, sol.blockrun.ai prices xStocks on Solana;
 * each answers only for its own chain, and a ticker with no on-chain market
 * there is a 404 before any payment.
 */
export interface OnchainStockQuote {
  symbol: string;
  market: "us";
  chain: "base" | "solana";
  /** USD per share: liquidity-weighted mid of the on-chain pools, multiplier applied. */
  price: number;
  kind: "onchain_dex_mid";
  note: string;
  token: { symbol: string; issuer: string; address: string; standard: string; decimals: number };
  multiplier: { value: number; next: { value: number; effectiveAt: string } | null };
  paused: boolean | null;
  pools: Array<{
    address: string;
    dex: string;
    quote: "USDC" | "SOL";
    price: number | null;
    quoteSideUsd: number;
    tvlUsd: number;
    weight: number;
    included: boolean;
    excludedReason: string | null;
    lastTxAt: string | null;
    ageSeconds: number | null;
  }>;
  quoteSideUsd: number;
  tvlUsd: number;
  poolSpreadBps: number;
  staleWarning?: string[];
  staleWarningText?: string;
  chainTime: string;
  readAt: string;
  usMarket: { session: "pre" | "regular" | "post" | "closed" | "unknown"; nextOpen: string | null };
  asset: Record<string, unknown>;
  otherChains: Array<{ chain: "base" | "solana"; covered: boolean; endpoint: string }>;
  [key: string]: unknown;
}

export interface PriceBar {
  t?: number; // bar open (unix seconds)
  o?: number;
  h?: number;
  l?: number;
  c?: number;
  v?: number;
}

export interface PriceHistoryResponse {
  symbol: string;
  resolution?: string;
  from?: number;
  to?: number;
  bars: PriceBar[];
  source?: string;
  category?: string;
}

export interface SymbolListResponse {
  symbols: Array<Record<string, unknown>>;
  count?: number;
}

export interface PriceOptions {
  /** Required when category === "stocks". */
  market?: StockMarket;
  /** Optional US-equity session hint; ignored for non-equity. */
  session?: MarketSession;
}

export interface HistoryOptions extends PriceOptions {
  /** TradingView-style bar resolution. Defaults to "D". */
  resolution?: BarResolution;
  /** Window start, unix seconds (required). */
  from: number;
  /** Window end, unix seconds. Defaults to now on the backend. */
  to?: number;
}

export interface ListOptions extends PriceOptions {
  /** Free-text filter (maps to ?q=). */
  query?: string;
  /** Page size, capped at 2000. Defaults to 100. */
  limit?: number;
}

// Client option bags for the new standalone clients.

export interface SearchClientOptions extends ApiKeyOptions, SpendLimitOptions {
  privateKey?: `0x${string}` | string;
  apiUrl?: string;
  timeout?: number;
}

export interface PriceClientOptions extends ApiKeyOptions, SpendLimitOptions {
  privateKey?: `0x${string}` | string;
  apiUrl?: string;
  timeout?: number;
  /** If false, construction succeeds without a wallet (free endpoints only). */
  requireWallet?: boolean;
}

/** @deprecated Surf is retired; see {@link SurfClient}. */
export interface SurfClientOptions extends ApiKeyOptions, SpendLimitOptions {
  privateKey?: `0x${string}` | string;
  apiUrl?: string;
  timeout?: number;
}

// ─── Phone (Twilio-backed lookup + number provisioning via x402) ───────

export interface PhoneClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 600000 / 600s; override via BLOCKRUN_CHAT_TIMEOUT env, in seconds) */
  timeout?: number;
}

/**
 * Twilio Lookup passthrough — shape comes from upstream and varies by feature
 * (basic vs `line_type_intelligence`, `sim_swap`, `call_forwarding`).
 * Typed as a permissive record so future Twilio fields don't require an SDK release.
 */
export interface PhoneLookupResponse {
  phone_number?: string;
  country_code?: string;
  national_format?: string;
  caller_name?: Record<string, unknown> | null;
  carrier?: Record<string, unknown> | null;
  line_type_intelligence?: Record<string, unknown> | null;
  sim_swap?: Record<string, unknown> | null;
  call_forwarding?: Record<string, unknown> | null;
  /** Pass-through for anything Twilio adds. */
  [key: string]: unknown;
}

export interface PhoneBuyOptions {
  /** ISO country code, "US" or "CA" (default "US"). */
  country?: "US" | "CA";
  /**
   * Optional 3-digit area-code hint. Availability is not guaranteed — the
   * backend falls back to any number in the country if the area code
   * can't be matched.
   */
  areaCode?: string;
}

export interface PhoneBuyResponse {
  /** The E.164 number now bound to your wallet. */
  phone_number: string;
  /** ISO-8601 expiry (30 days out from purchase). */
  expires_at: string;
  /** "base" | "solana" — settlement chain. */
  chain: string;
  /** Human-readable note. */
  message?: string;
  /** On-chain payment receipt (tx hash). */
  txHash?: string;
}

export interface PhoneRenewResponse {
  phone_number: string;
  /** Extended expiry (30 days from previous expiry). */
  expires_at: string;
  txHash?: string;
}

export interface PhoneNumberRecord {
  phone_number: string;
  chain: string;
  expires_at: string;
  active: boolean;
}

export interface PhoneListResponse {
  numbers: PhoneNumberRecord[];
  count: number;
  txHash?: string;
}

export interface PhoneReleaseResponse {
  released: true;
  phone_number: string;
  txHash?: string;
}

// ─── Virtual Portrait enrollment (Token360-backed, via x402) ───────────

export interface PortraitClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key (hex string starting with 0x) */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  apiUrl?: string;
  /** Request timeout in milliseconds (default: 600000 / 600s; override via BLOCKRUN_CHAT_TIMEOUT env, in seconds) */
  timeout?: number;
}

export interface PortraitEnrollOptions {
  /** Display name for the portrait (1–64 chars). */
  name: string;
  /**
   * Public HTTPS URL to a JPG/PNG/WEBP face image (≤10 MB). The gateway fetches
   * it server-side and forwards it to Token360 as multipart — only the URL is sent.
   */
  imageUrl: string;
}

/**
 * Response from `POST /v1/portrait/enroll`. The `asset_id` (`ta_xxxxxx`) is what
 * you pass as `realFaceAssetId` on a Seedance 2.0 video generation to keep the
 * same AI character across clips.
 */
export interface PortraitEnrollResponse {
  object: "virtual_portrait";
  /** Token360 asset id (`ta_xxxxxx`) — pass as `realFaceAssetId` in VideoGenerateOptions. */
  asset_id: string;
  /** Token360 asset-group id (internal/debugging). */
  group_id: string;
  name: string;
  /**
   * Persisted thumbnail URL. The gateway mirrors your source image to its own
   * storage when possible (so the listing thumbnail survives a dead source
   * host); falls back to the original URL if mirroring fails. See `mirrored`.
   */
  image_url: string;
  /** The original URL you supplied (before any mirroring). */
  source_image_url?: string;
  /** Whether `image_url` is the gateway-mirrored copy (true) or your original (false). */
  mirrored?: boolean;
  /** ISO-8601 creation timestamp. */
  created_at: string;
  usage: {
    compatible_models: string[];
    how_to_use: string;
  };
  price: {
    amount: string;
    currency: string;
  };
  settlement: {
    success: boolean;
    tx_hash: string | null;
    network: string;
  };
  /** On-chain payment receipt (tx hash), surfaced from the response header. */
  txHash?: string;
}

export interface BlockrunClientOptions extends ApiKeyOptions, SpendLimitOptions {
  privateKey?: `0x${string}` | string;
  apiUrl?: string;
  /** Per-HTTP-call timeout in ms (default 60000). For long-running poll() jobs,
   *  set budgetMs in PollOptions instead — this only bounds individual fetches. */
  timeout?: number;
}

export interface PollOptions {
  /** Total wall-clock budget for the entire submit + poll loop (default 300000 = 5 min). */
  budgetMs?: number;
  /** Sleep between poll attempts (default 5000 = 5 s). */
  intervalMs?: number;
}

/**
 * Whether a failed request may be retried, or sent to another model, without
 * risking a second charge. The request layer that knows whether a payment was
 * sent attaches it to the error it throws; read it with
 * {@link retryDisposition}.
 *
 * - `"unpaid"`: nothing that could be charged was sent for this request: the
 *   unpaid first request of an x402 exchange (and its 402 challenge), the
 *   signing step, or, with an API key, the account API's explicit 4xx
 *   refusal. A retry or a fallback model pays at most once.
 * - `"paid-or-in-doubt"`: a payment was sent (with an API key, the billed
 *   request itself) and may have been charged: a timeout, an abort or a
 *   network error after it was sent, any non-2xx answer to it, or a 2xx whose
 *   body could not be read. A retry or a fallback model could pay twice, so
 *   the SDK does neither.
 *
 * An error that carries no disposition is treated as `"paid-or-in-doubt"`.
 */
export type RetryDisposition = "unpaid" | "paid-or-in-doubt";

/**
 * Where an error's {@link RetryDisposition} is kept: a non-enumerable
 * property under a `Symbol.for` key, so it survives being thrown through
 * another copy of the SDK and works on errors this SDK did not create (a
 * `fetch` `TypeError`, an `AbortError`).
 */
const RETRY_DISPOSITION = Symbol.for("@blockrun/llm/retry-disposition/v1");

/**
 * The {@link RetryDisposition} the SDK attached to an error, or undefined
 * when it attached none (then treat the error as `"paid-or-in-doubt"`).
 *
 * @example
 * if (retryDisposition(err) === "unpaid") await retryLater();
 */
export function retryDisposition(err: unknown): RetryDisposition | undefined {
  if (!err || (typeof err !== "object" && typeof err !== "function")) return undefined;
  const value = (err as { [RETRY_DISPOSITION]?: unknown })[RETRY_DISPOSITION];
  return value === "unpaid" || value === "paid-or-in-doubt" ? value : undefined;
}

/**
 * Attach a {@link RetryDisposition} to an error, at the request layer that
 * knows it. A `"paid-or-in-doubt"` error is never downgraded to `"unpaid"`.
 * A primitive thrown value cannot carry one, and stays without.
 *
 * @internal
 * @returns the same error, for `throw withDisposition(err, ...)`.
 */
export function withDisposition<T>(err: T, disposition: RetryDisposition): T {
  if (!err || typeof err !== "object") return err;
  if (retryDisposition(err) === "paid-or-in-doubt") return err;
  try {
    Object.defineProperty(err, RETRY_DISPOSITION, { value: disposition, configurable: true, writable: true, enumerable: false });
  } catch {
    // A frozen error keeps no disposition, which reads as paid-or-in-doubt.
  }
  return err;
}

export class BlockrunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockrunError";
  }
}

/**
 * Thrown by a helper whose upstream endpoint no longer exists.
 *
 * Kept as a throwing method rather than deleted so upgrading does not break
 * imports or property access — the failure is explicit and immediate instead of
 * a round trip that returns 410/404.
 */
export class RetiredEndpointError extends BlockrunError {
  constructor(message: string) {
    super(message);
    this.name = "RetiredEndpointError";
  }
}

export class PaymentError extends BlockrunError {
  /** HTTP status of the refusal, when it came from the gateway. */
  statusCode?: number;
  /** The gateway's refusal body, sanitized; recovery fields kept verbatim. */
  response?: Record<string, unknown>;

  constructor(message: string, options?: { statusCode?: number; response?: Record<string, unknown> }) {
    super(message);
    this.name = "PaymentError";
    if (options?.statusCode !== undefined) this.statusCode = options.statusCode;
    if (options?.response !== undefined) this.response = options.response;
  }
}

/**
 * The gateway asked for more than the client's `maxCostPerCall`, so the SDK
 * refused to sign. Raised before anything is signed or sent: no authorization
 * exists, nothing can settle, and no money moved.
 *
 * Extends {@link PaymentError}, so existing `instanceof PaymentError` checks
 * keep catching it. It is never a transient error, so smart routing does not
 * fall back to another model on it: trying a different model after declining
 * on cost would defeat the limit. Mirrors the Python SDK's `SpendLimitError`.
 */
export class SpendLimitError extends PaymentError {
  /** What the gateway asked for, in USD. */
  readonly quotedUsd: number;
  /** The per-call limit that refused it, in USD. */
  readonly limitUsd: number;
  /** Which limit refused it. Only the per-call limit exists in this SDK. */
  readonly scope = "call" as const;

  constructor(message: string, options: { quotedUsd: number; limitUsd: number }) {
    super(message);
    this.name = "SpendLimitError";
    this.quotedUsd = options.quotedUsd;
    this.limitUsd = options.limitUsd;
  }
}

/** Why the SDK refused to follow a redirect. See {@link RedirectRefusedError}. */
export type RedirectRefusal =
  /** The `Location` names another origin (scheme, host or port). */
  | "cross_origin"
  /** A 301/302/303 on a request with a body: following would turn it into a bodiless GET. */
  | "method_change"
  /** More than `MAX_REDIRECT_HOPS` redirects for one request. */
  | "too_many_redirects"
  /** The `Location` header could not be parsed as a URL. */
  | "invalid_location"
  /** A 307/308 asked to re-send a streamed body, which cannot be read twice. */
  | "unreplayable_body";

/**
 * The SDK refused to follow a gateway redirect.
 *
 * Every wallet-rail gateway request (any of them may carry a signed payment,
 * in a header or in its body) follows redirects only on the origin it was
 * sent to. `fetch` would forward `PAYMENT-SIGNATURE` / `X-PAYMENT` to any host
 * a `Location` names (it strips only `Authorization` across origins), and a
 * 307/308 would re-send the body too. So a redirect off the origin is refused
 * before anything is sent to the other host: the payment was not sent there.
 *
 * A 301/302/303 on a request with a body is refused as well (following it
 * would change the method to GET and drop the body), and so is a chain longer
 * than `MAX_REDIRECT_HOPS`.
 *
 * `paid` is true when the refused request carried a payment header. That
 * payment reached the request's own origin, which answered with the redirect,
 * so the error is tagged `"paid-or-in-doubt"` (see `retryDisposition`) and
 * smart routing does not fall back and sign a second payment. `statusCode` is
 * the redirect's status. Extends {@link PaymentError}.
 */
export class RedirectRefusedError extends PaymentError {
  /** Why the redirect was refused. */
  readonly reason: RedirectRefusal;
  /** The URL that answered with the redirect. */
  readonly from: string;
  /** Where the redirect pointed (resolved against `from`), when it parsed. */
  readonly location?: string;
  /** Whether the refused request carried a payment header. */
  readonly paid: boolean;

  constructor(
    message: string,
    options: { reason: RedirectRefusal; statusCode: number; from: string; location?: string; paid: boolean }
  ) {
    super(message, { statusCode: options.statusCode });
    this.name = "RedirectRefusedError";
    this.reason = options.reason;
    this.from = options.from;
    if (options.location !== undefined) this.location = options.location;
    this.paid = options.paid;
  }
}

/** The gateway's `code` for a payment authorization it has already seen. */
export const PAYMENT_REPLAY = "PAYMENT_REPLAY" as const;

/**
 * The EIP-191 challenge the gateway issues for a settled authorization:
 * sign `message` with the paying wallet and resend the same request with the
 * headers named in `headers` (`X-Wallet-Address`, `X-Wallet-Timestamp`,
 * `X-Wallet-Signature`) to get the earlier request's `poll_url`.
 */
export interface WalletAuthChallenge {
  timestamp: string;
  message: string;
  headers: string[];
  expires_in: number;
  [key: string]: unknown;
}

/**
 * The gateway refused the payment as already used (`code: "PAYMENT_REPLAY"`).
 *
 * Not a balance problem. The same signed authorization was already submitted
 * once (usually a retry or a proxy re-sent it), and that earlier request may
 * already have been served and charged. The SDK throws this without signing
 * anything new: a fresh authorization for the same request can be a second
 * charge.
 *
 * Every field the gateway sent is kept verbatim: `serverMessage` / `details`
 * (its `message` and `details`), `pollUrl` / `jobId` (where the earlier
 * result can be collected), `walletAuth` (the EIP-191 challenge for a settled
 * authorization; the SDK does not answer it for you yet) and `payer`.
 * `response` carries the same fields under the gateway's own key names.
 * Extends {@link PaymentError}, so existing `instanceof PaymentError` checks
 * keep working.
 */
export class PaymentReplayError extends PaymentError {
  readonly code = PAYMENT_REPLAY;
  serverMessage?: string;
  details?: string;
  pollUrl?: string;
  jobId?: string;
  recoverable?: boolean;
  walletAuth?: WalletAuthChallenge;
  payer?: string;

  constructor(message: string, options?: { statusCode?: number; response?: Record<string, unknown> }) {
    super(message, options);
    this.name = "PaymentReplayError";
    const body = options?.response ?? {};
    const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
    this.serverMessage = str(body.message);
    this.details = str(body.details);
    this.pollUrl = str(body.poll_url);
    this.jobId = str(body.job_id) ?? str(body.id);
    if (typeof body.recoverable === "boolean") this.recoverable = body.recoverable;
    const walletAuth = body.wallet_auth;
    if (walletAuth && typeof walletAuth === "object" && !Array.isArray(walletAuth)) {
      this.walletAuth = walletAuth as WalletAuthChallenge;
    }
    this.payer = str(body.payer);
  }
}

export class APIError extends BlockrunError {
  statusCode: number;
  /** Retry-After header returned by the account API. */
  retryAfter?: string;
  response?: unknown;

  constructor(message: string, statusCode: number, response?: unknown) {
    super(message);
    this.name = "APIError";
    this.statusCode = statusCode;
    this.response = response;
  }
}

/**
 * A stream that failed AFTER the 200 went out.
 *
 * Once the gateway has sent `200 text/event-stream` it cannot change the
 * status, so a failure mid-answer arrives as one last SSE frame and then
 * `[DONE]`. That frame used to be handed to the caller as an ordinary chunk,
 * so the answer ended in `"\n\n[Error: The upstream provider failed ...]"` as
 * if the model had written it.
 *
 * The frame is recognised by either marker (see {@link streamFailure}):
 * - `error`: the OpenAI error object (`message`, `type`, `code`). Sol sends it
 *   since 2026-11-22; the OpenAI SDKs throw on it too.
 * - `model === "error"`: every gateway's failure frame has carried it from the
 *   start, including those that send no `error` object yet.
 *
 * `statusCode` is the HTTP status the stream really had (200). `code` is the
 * gateway's classification (`deadline`, `stall`, `rate_limited`,
 * `upstream_error`, `upstream_rejected`, `settlement_failed`). Chunks that
 * arrived before the failure were already yielded. A failed paid stream may
 * still have been charged.
 */
export class StreamError extends APIError {
  /** The gateway's failure code, when the frame carried one. */
  readonly code?: string;
  /** The OpenAI error `type` (`server_error`, `rate_limit_error`, ...), when present. */
  readonly errorType?: string;
  /** The failure frame as received. */
  readonly frame: unknown;

  constructor(message: string, options: { code?: string; errorType?: string; frame?: unknown } = {}) {
    super(message, 200, options.frame);
    this.name = "StreamError";
    this.code = options.code;
    this.errorType = options.errorType;
    this.frame = options.frame;
  }
}

const ERROR_FRAME_PREFIX = "[Error:";

/** The `[Error: ...]` text a legacy failure frame carries in its content. */
function frameText(frame: Record<string, unknown>): string | undefined {
  const choices = frame.choices;
  if (!Array.isArray(choices) || choices.length === 0) return undefined;
  const first = choices[0] as Record<string, unknown> | null;
  const delta = first && typeof first === "object" ? (first.delta as Record<string, unknown> | undefined) : undefined;
  const content = delta && typeof delta === "object" ? delta.content : undefined;
  if (typeof content !== "string") return undefined;
  let text = content.trim();
  if (text.startsWith(ERROR_FRAME_PREFIX) && text.endsWith("]")) {
    text = text.slice(ERROR_FRAME_PREFIX.length, -1).trim();
  }
  return text || undefined;
}

/**
 * The {@link StreamError} a decoded SSE frame stands for, or `null`.
 *
 * A real model is never called `"error"`, so `model === "error"` alone is
 * enough to know the frame is the gateway's. The `[Error:` text on its own is
 * NOT a marker: a model may write it.
 */
export function streamFailure(frame: unknown): StreamError | null {
  if (!frame || typeof frame !== "object" || Array.isArray(frame)) return null;
  const f = frame as Record<string, unknown>;
  const err = f.error;
  if (err && typeof err === "object" && !Array.isArray(err)) {
    const e = err as Record<string, unknown>;
    const message =
      typeof e.message === "string" && e.message.trim() ? e.message.trim() : frameText(f) ?? "The stream failed";
    return new StreamError(message, {
      code: typeof e.code === "string" ? e.code : undefined,
      errorType: typeof e.type === "string" ? e.type : undefined,
      frame,
    });
  }
  if (typeof err === "string" && err.trim()) return new StreamError(err.trim(), { frame });
  if (f.model === "error") return new StreamError(frameText(f) ?? "The stream failed", { frame });
  return null;
}
