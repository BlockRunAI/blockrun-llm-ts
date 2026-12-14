import { resolveApiKeyAuth, type ApiKeyOptions } from "./api-key.js";
/**
 * OpenAI-compatible API wrapper for BlockRun LLM SDK.
 *
 * Drop-in replacement for OpenAI SDK - just change the import and use walletKey instead of apiKey.
 *
 * @example
 * // Before (OpenAI)
 * import OpenAI from 'openai';
 * const client = new OpenAI({ apiKey: 'sk-...' });
 *
 * // After (BlockRun)
 * import { OpenAI } from '@blockrun/llm';
 * const client = new OpenAI({ walletKey: '0x...' });
 *
 * // Rest of your code stays exactly the same!
 * const response = await client.chat.completions.create({
 *   model: 'gpt-5.2',
 *   messages: [{ role: 'user', content: 'Hello!' }]
 * });
 */

import { LLMClient, DEFAULT_TIMEOUT } from "./client";
import { streamFailure } from "./types";
import type {
  ChatMessage,
  ChatResponse,
  DecisionsRequest,
  DecisionsResponse,
  ResponseFormat,
  RoutingDecision,
  Tool,
  ToolCall,
  ToolChoice,
  UrlCitation,
  ReasoningEffort,
  SpendLimitOptions,
} from "./types";

// OpenAI-compatible types
export interface OpenAIClientOptions extends ApiKeyOptions, SpendLimitOptions {
  /** EVM wallet private key for explicit wallet mode. */
  walletKey?: `0x${string}` | string;
  /** Alternative: use privateKey like LLMClient */
  privateKey?: `0x${string}` | string;
  /** API endpoint URL (default: https://blockrun.ai/api) */
  baseURL?: string;
  /** Request timeout in milliseconds */
  timeout?: number;
}

export interface OpenAIChatCompletionParams {
  model: string;
  messages: Array<{
    role: "system" | "user" | "assistant" | "tool";
    content?: string | null;
    name?: string;
    tool_call_id?: string;
    tool_calls?: ToolCall[];
  }>;
  max_tokens?: number;
  temperature?: number;
  response_format?: ResponseFormat;
  top_p?: number;
  stream?: boolean;
  n?: number;
  stop?: string | string[];
  presence_penalty?: number;
  frequency_penalty?: number;
  user?: string;
  tools?: Tool[];
  tool_choice?: ToolChoice;
  reasoning_effort?: ReasoningEffort;
}

export interface OpenAIChatCompletionChoice {
  index: number;
  message: {
    role: "assistant";
    content?: string | null;
    tool_calls?: ToolCall[];
    /** Reasoning text returned by reasoning-capable models (DeepSeek, Grok). */
    reasoning_content?: string;
    thinking?: string;
    /** URL citations with positions (xAI search answers). */
    annotations?: UrlCitation[];
  };
  finish_reason: "stop" | "length" | "content_filter" | "tool_calls" | null;
}

export interface OpenAIChatCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: OpenAIChatCompletionChoice[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  /** BlockRun extension present when a `blockrun/*` Auto alias was used. */
  routing?: RoutingDecision;
}

// Streaming types
/** Incremental tool call as emitted by OpenAI's streaming chat completions. */
export interface OpenAIChatCompletionChunkToolCall {
  index: number;
  id?: string;
  type?: "function";
  function?: { name?: string; arguments?: string };
}

export interface OpenAIChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: "assistant";
      content?: string;
      /** Reasoning text streamed by reasoning-capable models (DeepSeek, Grok). */
      reasoning_content?: string;
      tool_calls?: OpenAIChatCompletionChunkToolCall[];
    };
    finish_reason: string | null;
  }>;
  /** Token usage reported by the provider on this frame, when present. */
  usage?: OpenAIChatCompletionResponse["usage"] | null;
}

/**
 * Async iterator for streaming responses
 */
class StreamingResponse implements AsyncIterable<OpenAIChatCompletionChunk> {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder: InstanceType<typeof TextDecoder>;
  private buffer: string = "";
  private model: string;
  private id: string;

  constructor(response: Response, model: string) {
    if (!response.body) {
      throw new Error("Response body is null");
    }
    this.reader = response.body.getReader();
    this.decoder = new TextDecoder();
    this.model = model;
    this.id = `chatcmpl-${Date.now()}`;
  }

  async *[Symbol.asyncIterator](): AsyncIterator<OpenAIChatCompletionChunk> {
    try {
      while (true) {
        const { done, value } = await this.reader.read();
        if (done) break;

        this.buffer += this.decoder.decode(value, { stream: true });
        const lines = this.buffer.split("\n");
        this.buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith("data: ")) continue;

          const data = trimmed.slice(6);
          if (data === "[DONE]") return;

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(data);
          } catch {
            continue; // Skip malformed JSON
          }
          // A non-object frame (`null`, a number) was skipped before, when
          // transformChunk's TypeError was swallowed inside the try.
          if (!parsed || typeof parsed !== "object") continue;
          // The gateway's mid-stream failure frame: throw, never yield it as
          // a chunk (see StreamError). Outside the try so it is not swallowed.
          const failure = streamFailure(parsed);
          if (failure) throw failure;
          yield this.transformChunk(parsed);
        }
      }
    } finally {
      this.reader.releaseLock();
    }
  }

  private transformChunk(data: Record<string, unknown>): OpenAIChatCompletionChunk {
    // Handle both OpenAI format and custom formats
    const choices = (data.choices as Array<Record<string, unknown>>) || [];
    const usage = data.usage as OpenAIChatCompletionChunk["usage"];

    return {
      id: (data.id as string) || this.id,
      object: "chat.completion.chunk",
      created: (data.created as number) || Math.floor(Date.now() / 1000),
      model: (data.model as string) || this.model,
      choices: choices.map((choice, index) => {
        const delta = (choice.delta as Record<string, unknown>) ?? {};
        const toolCalls = Array.isArray(delta.tool_calls)
          ? (delta.tool_calls as OpenAIChatCompletionChunkToolCall[])
          : undefined;
        return {
          index: (choice.index as number) ?? index,
          delta: {
            role: delta.role as "assistant" | undefined,
            content: delta.content as string | undefined,
            ...(typeof delta.reasoning_content === "string"
              ? { reasoning_content: delta.reasoning_content }
              : {}),
            ...(toolCalls ? { tool_calls: toolCalls } : {}),
          },
          finish_reason: (choice.finish_reason as string) || null,
        };
      }),
      ...(usage !== undefined ? { usage } : {}),
    };
  }
}

/**
 * Chat completions API (OpenAI-compatible)
 */
class ChatCompletions {
  constructor(private client: LLMClient, private apiUrl: string, private timeout: number) {}

  /**
   * Create a chat completion (OpenAI-compatible).
   */
  // The stream overload must come first: TypeScript picks the first match,
  // and `{ stream: true }` also satisfies the plain params type.
  async create(params: OpenAIChatCompletionParams & { stream: true }): Promise<AsyncIterable<OpenAIChatCompletionChunk>>;
  async create(params: OpenAIChatCompletionParams): Promise<OpenAIChatCompletionResponse>;
  async create(params: OpenAIChatCompletionParams): Promise<OpenAIChatCompletionResponse | AsyncIterable<OpenAIChatCompletionChunk>> {
    if (params.stream) {
      return this.createStream(params);
    }

    const response = await this.client.chatCompletion(
      params.model,
      params.messages as ChatMessage[],
      {
        maxTokens: params.max_tokens,
        temperature: params.temperature,
        topP: params.top_p,
        frequencyPenalty: params.frequency_penalty,
        presencePenalty: params.presence_penalty,
        tools: params.tools,
        toolChoice: params.tool_choice,
        responseFormat: params.response_format,
        stop: params.stop,
        reasoningEffort: params.reasoning_effort,
      }
    );

    return this.transformResponse(response);
  }

  private async createStream(params: OpenAIChatCompletionParams): Promise<AsyncIterable<OpenAIChatCompletionChunk>> {
    const response = await this.client.chatCompletionStream(
      params.model,
      params.messages as ChatMessage[],
      {
        maxTokens: params.max_tokens,
        temperature: params.temperature,
        topP: params.top_p,
        frequencyPenalty: params.frequency_penalty,
        presencePenalty: params.presence_penalty,
        tools: params.tools,
        toolChoice: params.tool_choice,
        responseFormat: params.response_format,
        stop: params.stop,
        reasoningEffort: params.reasoning_effort,
      }
    );
    return new StreamingResponse(response, params.model);
  }

  private transformResponse(response: ChatResponse): OpenAIChatCompletionResponse {
    return {
      id: response.id || `chatcmpl-${Date.now()}`,
      object: "chat.completion",
      created: response.created || Math.floor(Date.now() / 1000),
      model: response.model,
      choices: response.choices.map((choice, index) => {
        const { content, tool_calls, reasoning_content, thinking, annotations } = choice.message;
        return {
          index: choice.index ?? index,
          message: {
            role: "assistant" as const,
            content,
            tool_calls,
            ...(reasoning_content !== undefined ? { reasoning_content } : {}),
            ...(thinking !== undefined ? { thinking } : {}),
            ...(annotations !== undefined ? { annotations } : {}),
          },
          finish_reason: choice.finish_reason || "stop",
        };
      }),
      usage: response.usage,
      routing: response.routing,
    };
  }
}

/**
 * Chat API namespace
 */
class Chat {
  public completions: ChatCompletions;

  constructor(client: LLMClient, apiUrl: string, timeout: number) {
    this.completions = new ChatCompletions(client, apiUrl, timeout);
  }
}

/**
 * Decisions API namespace (OpenAI Decisions-compatible): typed judgments.
 */
class Decisions {
  constructor(private client: LLMClient) {}

  /** Same as {@link LLMClient.decisions}. */
  async create(params: DecisionsRequest): Promise<DecisionsResponse> {
    return this.client.decisions(params);
  }
}

/**
 * OpenAI-compatible client for BlockRun.
 *
 * Drop-in replacement for the OpenAI SDK.
 *
 * @example
 * import { OpenAI } from '@blockrun/llm';
 *
 * const client = new OpenAI({ walletKey: '0x...' });
 *
 * const response = await client.chat.completions.create({
 *   model: 'gpt-5.2',
 *   messages: [{ role: 'user', content: 'Hello!' }]
 * });
 *
 * console.log(response.choices[0].message.content);
 */
export class OpenAI {
  public chat: Chat;
  public decisions: Decisions;
  get authMode(): "api-key" | "wallet" { return this.client.authMode; }
  private client: LLMClient;

  constructor(options: OpenAIClientOptions = {}) {
    // Preserve an explicit wallet selection, including the legacy empty-key
    // convention that loads the wallet from the environment. `??` alone is not
    // enough: a blank walletKey is not nullish, so it would shadow a real key
    // passed under the privateKey alias. Take the first REAL key from either
    // alias, and fall back to a blank one only when that is all the caller gave.
    const aliases = [options.walletKey, options.privateKey].filter(k => k !== undefined);
    const privateKey = aliases.find(k => k !== "") ?? aliases[0];
    const apiUrl = resolveApiKeyAuth({ apiKey: options.apiKey, privateKey, apiUrl: options.baseURL })?.apiUrl
      ?? options.baseURL ?? "https://blockrun.ai/api";
    const timeout = options.timeout ?? DEFAULT_TIMEOUT;

    this.client = new LLMClient({
      privateKey: privateKey as `0x${string}`,
      apiKey: options.apiKey,
      apiUrl,
      timeout,
      maxCostPerCall: options.maxCostPerCall,
    });

    this.chat = new Chat(this.client, apiUrl, timeout);
    this.decisions = new Decisions(this.client);
  }

  /**
   * Get the wallet address being used for payments.
   */
  getWalletAddress(): string {
    return this.client.getWalletAddress();
  }
}

export default OpenAI;
