export { API_KEY_URL, PORTAL_URL, type ApiKeyOptions } from "./api-key.js";
/**
 * BlockRun LLM SDK - Pay-per-request AI via x402 on Base
 *
 * Two ways to use:
 *
 * @example Simple API (BlockRun native)
 * import { LLMClient } from '@blockrun/llm';
 *
 * const client = new LLMClient({ privateKey: '0x...' });
 * const response = await client.chat('gpt-5.2', 'Hello!');
 * console.log(response);
 *
 * @example OpenAI-compatible API (drop-in replacement)
 * import { OpenAI } from '@blockrun/llm';
 *
 * const client = new OpenAI({ walletKey: '0x...' });
 * const response = await client.chat.completions.create({
 *   model: 'gpt-5.2',
 *   messages: [{ role: 'user', content: 'Hello!' }]
 * });
 * console.log(response.choices[0].message.content);
 *
 * @example Image generation
 * import { ImageClient } from '@blockrun/llm';
 *
 * const client = new ImageClient({ privateKey: '0x...' });
 * const result = await client.generate('A cute cat in space');
 * console.log(result.data[0].url);
 */

// Native BlockRun API
export { LLMClient, default } from "./client";
export { ImageClient } from "./image";
export { MusicClient } from "./music";
export { SpeechClient } from "./speech";
export { VideoClient } from "./video";
export { VoiceClient } from "./voice";
export { PhoneClient, PHONE_PRICES } from "./phone";
export { PortraitClient, PORTRAIT_ENROLLMENT_PRICE_USD } from "./portrait";
export { SearchClient } from "./search";
export { PriceClient } from "./price";
export { SurfClient } from "./surf";
export {
  RpcClient,
  SUPPORTED_NETWORKS,
  NETWORK_ALIASES,
  RPC_PRICE_USD,
  type RpcNetwork,
} from "./rpc";
export { BlockrunClient } from "./blockrun";
export { platformFeePercentOf, estimateChatCostUsd, type PlatformFeeRow } from "./router-adapter";
export {
  type ChatMessage,
  type ChatChoice,
  type ChatUsage,
  type ChatResponse,
  type Model,
  type LLMClientOptions,
  type ChatOptions,
  type ChatCompletionOptions,
  type ResponseFormat,
  type ReasoningEffort,
  // Tool calling types
  type FunctionDefinition,
  type Tool,
  type FunctionCall,
  type ToolCall,
  type ToolChoice,
  // Image types
  type ImageData,
  type ImageResponse,
  type ImageModel,
  type ImageClientOptions,
  type ImageGenerateOptions,
  type ImageEditOptions,
  // Music / Audio types
  type AudioTrack,
  type MusicResponse,
  type AudioModel,
  type MusicClientOptions,
  type MusicGenerateOptions,
  type MusicModelId,
  // Speech (TTS / sound effects) types
  type SpeechAudio,
  type SpeechResponse,
  type SpeechClientOptions,
  type SpeechModel,
  type SpeechVoice,
  type SpeechGenerateOptions,
  type SoundEffectOptions,
  type VoiceInfo,
  // Video types
  type VideoClip,
  type VideoResponse,
  type VideoModel,
  type VideoClientOptions,
  type VideoGenerateOptions,
  // Voice call types
  type VoicePreset,
  type CallModel,
  type VoiceClientOptions,
  type CallOptions,
  type CallInitiatedResponse,
  type CallStatusResponse,
  // Phone (lookup + provisioning) types
  type PhoneClientOptions,
  type PhoneLookupResponse,
  type PhoneBuyOptions,
  type PhoneBuyResponse,
  type PhoneRenewResponse,
  type PhoneNumberRecord,
  type PhoneListResponse,
  type PhoneReleaseResponse,
  // Virtual Portrait enrollment types
  type PortraitClientOptions,
  type PortraitEnrollOptions,
  type PortraitEnrollResponse,
  // Live Search types
  type WebSearchSource,
  type XSearchSource,
  type XSearchTool,
  type WebSearchTool,
  type AnyTool,
  type UrlCitation,
  type Settlement,
  type NewsSearchSource,
  type RssSearchSource,
  type SearchSource,
  type SearchParameters,
  // Search result
  type SearchResult,
  type SearchOptions,
  type DecisionsRequest,
  type DecisionsResponse,
  type DecisionQuestion,
  type DecisionAnswer,
  type DecisionChoice,
  type DecisionLevel,
  type DecisionInputMessage,
  // Spending tracking
  type Spending,
  type SearchUsage,
  type CostEstimate,
  type SpendingReport,
  type ChatResponseWithCost,
  // Smart routing types
  type RoutingProfile,
  type RoutingTier,
  type RoutingTierConfig,
  type RoutingTaskType,
  type RoutingDecision,
  type SmartChatOptions,
  type SmartChatResponse,
  type SmartChatCompletionOptions,
  type SmartChatCompletionResponse,
  // Market-data types
  type PriceCategory,
  type StockMarket,
  type BarResolution,
  type MarketSession,
  type PricePoint,
  type OnchainStockQuote,
  type PricePointWithExtras,
  type PriceBar,
  type PriceHistoryResponse,
  type SymbolListResponse,
  type PriceOptions,
  type HistoryOptions,
  type ListOptions,
  // Multi-chain RPC types
  type RpcClientOptions,
  type RpcResponse,
  type RpcError,
  type RpcBatchRequest,
  // New client option bags
  type SearchClientOptions,
  type PriceClientOptions,
  type SurfClientOptions,
  type BlockrunClientOptions,
  type PollOptions,
  // Opt-in per-call spend ceiling shared by every paying client
  type SpendLimitOptions,
  // Error classes
  BlockrunError,
  PaymentError,
  PaymentReplayError,
  SpendLimitError,
  RedirectRefusedError,
  type RedirectRefusal,
  PAYMENT_REPLAY,
  type WalletAuthChallenge,
  RetiredEndpointError,
  APIError,
  StreamError,
  streamFailure,
  // Whether a failed request may be retried without paying twice
  retryDisposition,
  type RetryDisposition,
} from "./types";
export {
  BASE_CHAIN_ID,
  USDC_BASE,
  ARC_CHAIN_ID,
  USDC_ARC,
  EVM_NETWORKS,
  evmNetwork,
  type EvmNetwork,
  createPaymentPayload,
  parsePaymentRequired,
  extractPaymentDetails,
  type CreatePaymentOptions,
  MAX_AUTHORIZATION_SECONDS,
  paymentAmountUnits,
} from "./x402";
export { MAX_REDIRECT_HOPS } from "./gateway-fetch";

// Wallet management utilities
export {
  createWallet,
  saveWallet,
  loadWallet,
  scanWallets,
  listDiscoveredWallets,
  importWallet,
  getOrCreateWallet,
  getWalletAddress,
  getEip681Uri,
  getPaymentLinks,
  formatWalletCreatedMessage,
  formatWalletMigrationNotice,
  formatNeedsFundingMessage,
  formatFundingMessageCompact,
  USDC_BASE_CONTRACT,
  WALLET_FILE_PATH,
  WALLET_DIR_PATH,
  type WalletInfo,
  type PaymentLinks,
} from "./wallet";

// Solana client
export { SolanaLLMClient, solanaClient, type SolanaLLMClientOptions } from "./solana-client";
export {
  SolanaBatchPayer,
  BLOCKRUN_SOL_OPERATOR,
  DEFAULT_BATCH_RATE_LIMIT,
  DEFAULT_BATCH_IN_DOUBT,
  DEFAULT_BATCH_LOCK_WAIT_MS,
  BatchPaymentUnresolvedError,
  BatchCloseDeferredError,
  BatchChannelLockedError,
  BatchChannelBusyError,
  DEFAULT_BATCH_BUSY_WAIT_MS,
  type BatchUnresolvedReason,
  type BatchPayloadKind,
  type SolanaBatchOptions,
  type SolanaBatchEvent,
  type SolanaBatchStats,
  type SolanaBatchPayerInit,
  type BatchAttempt,
  type Rechallenge,
  type X402ClientLike,
  type X402HookContext,
} from "./solana-batch";

// Solana wallet utilities
export {
  createSolanaWallet,
  saveSolanaWallet,
  loadSolanaWallet,
  scanSolanaWallets,
  listDiscoveredSolanaWallets,
  importSolanaWallet,
  formatSolanaWalletMigrationNotice,
  getOrCreateSolanaWallet,
  solanaKeyToBytes,
  solanaPublicKey,
  SOLANA_WALLET_FILE_PATH,
  type SolanaWalletInfo,
} from "./solana-wallet";

// Solana x402 constants
export { SOLANA_NETWORK, USDC_SOLANA, createSolanaPaymentPayload } from "./x402";

// Cache utilities
export { getCached, setCache, clearCache, saveToCache, getCachedByRequest, getCostLogSummary } from "./cache";

// Agent wallet setup
export { setupAgentClient, setupAgentWallet, setupAgentSolanaWallet, status } from "./setup";

// Cost logging
export { logCost, getCostSummary, type CostEntry } from "./cost-log";

// OpenAI-compatible API
export { OpenAI } from "./openai-compat";
export type {
  OpenAIClientOptions,
  OpenAIChatCompletionParams,
  OpenAIChatCompletionResponse,
  OpenAIChatCompletionChoice,
  OpenAIChatCompletionChunk,
  OpenAIChatCompletionChunkToolCall,
} from "./openai-compat";

// Anthropic-compatible API
export { AnthropicClient } from "./anthropic-compat";
export type { BlockRunAnthropicOptions } from "./anthropic-compat";

// Validation utilities
export {
  KNOWN_PROVIDERS,
  validateModel,
  validateMaxTokens,
  validateTemperature,
  validateTopP,
  // Refused payments: PAYMENT_REPLAY and the gateway's reason
  isPaymentReplay,
  paymentRejectedErrorFromBody,
  buildPaymentRejectedError,
} from "./validation";

// xAI search wire format (snake_case for the gateway) — exported for raw callers.
export { toWireSearchParameters, toWireTools } from "./search-wire";
export { readSettlement } from "./receipt";
export { DECISIONS_DEFAULT_MODEL } from "./decisions";
