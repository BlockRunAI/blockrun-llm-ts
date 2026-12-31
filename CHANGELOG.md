# Changelog

## [Unreleased]

## [4.10.2] - 2026-12-30

### Fixed

- `chatCompletionStream` now honours the per-call `timeout` option on all of its
  requests. It used the client-wide timeout before. (#160)
- A stream that ends without a trailing newline no longer loses its last frame,
  an error frame or the payment receipt event. (#162)
- The OpenAI-compatible client now preserves `message.refusal` on non-streaming
  `chat.completions.create` responses and `delta.refusal` on streaming chunks
  instead of dropping them. The exported `OpenAIChatCompletionChoice`,
  `OpenAIChatCompletionChunk` and `ChatMessage` types declare `refusal` as an
  optional field.
- `AnthropicClient`: `stream.abort()` and a per-request `signal` now cancel the
  underlying request after the response headers have arrived, so an aborted
  stream no longer stays open.
- With an account API key, a job reported as failed or cancelled on the last
  poll now raises that failure (502) instead of a polling timeout (504). (#165)
- `VoiceClient` adds the amount actually signed for a call to its session
  spending, not a fixed $0.54. (#166)

## [4.10.1] - 2026-12-13

### Fixed

- The OpenAI-compatible client's non-streaming `chat.completions.create` now
  keeps `message.reasoning_content`, `message.thinking` and
  `message.annotations` instead of dropping them from the response. The
  exported `OpenAIChatCompletionChoice` message type declares all three as
  optional fields.

## [4.10.0] - 2026-12-12

### Added

- `ChatOptions` and `ChatCompletionOptions` take `frequencyPenalty` and
  `presencePenalty` (see Fixed below for the OpenAI-compatible client).

### Docs

- README model list: added GPT-6.3 Astra (`openai/gpt-6.3-astra`), OpenAI's
  new flagship, live on Base, Solana, Arc and api.blockrun.ai at 6.2 Astra's
  $8/$40 with a 1.05M context. `chat()` reaches it by id like any catalog
  model; smart routing is unchanged.

### Fixed

- `chatCompletionStream` forwards Live Search. `searchParameters` go out as
  snake_case `search_parameters`, and `search: true` as `{ mode: "on" }`, the
  same way `chatCompletion` already does. A `blockrun/*` alias that asks for
  search is routed onto `xai/*`; `searchParameters` with `mode: "off"` is still
  sent and does not change the route.
- The OpenAI-compatible client forwards `frequency_penalty` and `presence_penalty`
  (declared on its params type but dropped by `create()`); `ChatOptions` and
  `ChatCompletionOptions` gain `frequencyPenalty` / `presencePenalty`, sent on the
  gateway body only when set.
- Response cache key no longer ignores nested request fields: `cacheKey`
  serialized the body with a top-level key allow-list, which dropped every
  nested value, so requests such as `{ query: { q: 'a' } }` and
  `{ query: { q: 'b' } }` shared one cache entry. Keys are now built from a
  recursively key-sorted serialization.
- OpenAI-compatible streams keep `usage`. A chunk that carries token usage
  (the final frame with `stream_options.include_usage`) passes it through
  instead of dropping it.
- OpenAI-compatible streams keep `delta.reasoning_content`, the reasoning text
  DeepSeek and Grok stream before the answer.
- `AnthropicClient.messages` is the Anthropic SDK's own messages resource. It
  was a Proxy that wrapped every property in an async function, so
  `messages.stream()` resolved to a Promise without `.on()` /
  `.finalMessage()`, and `messages.batches` was a function instead of the
  batches resource. The SDK still never retries (a retry would sign a second
  payment).

## [4.9.0] - 2026-12-04

### Added — ElevenLabs Music v2.5

- `MusicModelId` (and so `MusicGenerateOptions.model`) accepts
  `elevenlabs/music-v2.5`. It returns exactly `durationSeconds` (5-240,
  default 30) and is priced per second of it ($0.0025/s; Base adds its $0.001
  fee). It takes no `lyrics`: the gateway refuses them with a 400 before any
  payment. Served on Base, Solana and the account rail, not on Arc.

## [4.8.0] - 2026-12-04

### Fixed — a stream that fails mid-answer throws `StreamError`

After the 200 goes out, the gateway reports a failure as one last SSE frame
(`model: "error"`, and on Solana an OpenAI `error` object) followed by
`[DONE]`. `chat.completions.create({ stream: true })`, `BlockrunClient.stream`
and `SolanaLLMClient.stream` yielded that frame as an ordinary chunk, so the
answer ended in `"\n\n[Error: The upstream provider failed ...]"` as if the
model had written it. Chunks before the failure are still yielded; then
`StreamError` (an `APIError`, `statusCode` 200) is thrown with the gateway's
`code` (`deadline`, `stall`, `rate_limited`, `upstream_error`,
`upstream_rejected`, `settlement_failed`) and `errorType`. `streamFailure(frame)`
is exported for callers that read `LLMClient.chatCompletionStream`'s raw
`Response` themselves; that method still returns the response unread.

## [4.7.0] - 2026-12-03

### Added — Google Lyria music models

- `MusicGenerateOptions.model` accepts `google/lyria-3.5` and
  `google/lyria-3-clip` next to `minimax/music-2.5+` (still the default) and
  the legacy `minimax/music-2.5`. The union is exported as `MusicModelId`.
- New `MusicGenerateOptions.durationSeconds`, sent as `duration_seconds`.
  Lyria 3.5 follows it approximately; the clip is always 30s and MiniMax
  always ~3 min. `SolanaLLMClient.music()` takes the same `durationSeconds`
  and maps it to `duration_seconds`; a camelCase key used to go through
  verbatim, and the gateway drops keys it does not know.

## [4.6.4] - 2026-12-02

### Fixed — OpenAI-compatible streams keep tool-call deltas

`StreamingResponse` copied only `role` and `content` from each chunk's
`delta`, so `chat.completions.create({ stream: true, tools })` dropped every
`delta.tool_calls` fragment: a streaming agent never saw a tool call that the
non-streaming path returned. Tool-call deltas now pass through unchanged
(new exported type `OpenAIChatCompletionChunkToolCall`); text-only streams keep
the same shape. Thanks to @Tyagiquamar (#135).

## [4.6.3] - 2026-12-02

### Fixed — batch-settlement ceilings get the same strict amount check

- 4.6.2 made the exact signers refuse a 402 amount that is not a plain
  decimal string, but the Solana batch-settlement path only looked at the
  accept's ceiling when `maxCostPerCall` was set. With no limit (the default),
  a trusted batch accept whose `amount` was `["5000000"]` or `"0x4c4b40"` went
  to the batch scheme, which converts it itself with core's spend controls
  off. `SolanaBatchPayer` now refuses such a ceiling before anything is built,
  read or signed, for `SolanaLLMClient` and direct payer users alike; the
  client checks the format whether or not a limit is set.
- The refusal message no longer throws a `TypeError` for a bigint amount
  (`JSON.stringify` cannot serialise one), so callers get the `PaymentError`.

## [4.6.2] - 2026-12-02

### Fixed — the signers refuse an amount that is not a plain decimal string

- `createPaymentPayload` and `createSolanaPaymentPayload` converted the 402's
  `amount` with `BigInt()`, which reads far more than the x402 wire format: an
  array `["5000000"]`, `"0x4c4b40"`, `" 5000000 "` and `true` all became
  numbers. A caller whose own price check could not read such an amount (and
  so skipped it) still had it signed: @blockrun/mcp's speech tool signed $5.00
  against a $0.0545 estimate and a $0.10 budget this way. Both signers now
  accept only a string of digits and refuse anything else before anything is
  loaded, built or signed, whether or not `maxAmount` is set. The parser is
  exported as `paymentAmountUnits` for callers that check the amount first.

## [4.6.1] - 2026-12-02

### Fixed — paid requests follow redirects only on their own origin (reported in an outside threat model)

- Wallet-rail requests used `fetch`'s default redirect mode. Node's fetch
  forwards custom headers across origins (only `Authorization` is stripped),
  so a 30x from the gateway path carried the signed `PAYMENT-SIGNATURE` /
  `X-PAYMENT` (a live EIP-3009 authorization or Solana transaction) to
  whatever host the `Location` named, and a 307/308 re-sent the body with it.
  Every wallet-rail gateway request now goes through one helper
  (`src/gateway-fetch.ts`) that follows redirects by hand and only on the
  request's own origin: a redirect to another scheme, host or port is refused
  before anything is sent there; a 307/308 is followed with its method,
  headers and body (the gateway answers a trailing slash with a same-origin
  308); a 301/302/303 on a POST is refused, since following it would re-send
  the call as a bodiless GET; at most `MAX_REDIRECT_HOPS` (5) hops; the
  caller's signal and timeout ride every hop. A refusal throws the new
  `RedirectRefusedError` (a `PaymentError`, with `reason`, `from`,
  `location`, `paid`), tagged `"paid-or-in-doubt"` when the request carried a
  payment, so smart routing does not fall back and sign again.
- Covers `LLMClient` (chat, streams, raw calls), `SolanaLLMClient` (exact and
  batch sends, polls, the batch receipt lookup, the batch refund probe and the
  refund voucher `@x402/svm` sends), `AnthropicClient`'s x402 fetch,
  `BlockrunClient` (including the unpaid first POST, whose body can carry a
  Polymarket deposit authorization), `ImageClient` (including job polls),
  `VideoClient`, `MusicClient`, `SpeechClient`, `VoiceClient`, `PhoneClient`,
  `PortraitClient`, `SearchClient`, `PriceClient`, `RpcClient` and
  `SurfClient`. A guard test fails if any `fetch` in `src/` bypasses the
  helper outside a short list of payment-free calls (RPC reads, and the
  account rail, which already refuses redirects).

## [4.6.0] - 2026-12-02

### Added

- `maxCostPerCall` (USD) on every client that signs payments (`LLMClient`,
  `SolanaLLMClient`, `OpenAI`, `AnthropicClient`, `BlockrunClient` and the
  media and service clients). A 402 that asks for more throws the new
  `SpendLimitError` (a `PaymentError`, with `quotedUsd`, `limitUsd`, `scope`)
  before anything is signed or sent. It is checked on the signed amount in both
  exact signers, so it covers every payment and re-sign a call makes. Under
  Solana batch settlement it is checked against the call's quoted ceiling
  before the payer signs or opens anything; the channel deposit is refundable
  escrow and stays bounded by `batch.maxDeposit`. Opt-in; unset keeps today's
  behavior. `createPaymentPayload` / `createSolanaPaymentPayload` take the same
  limit as `maxAmount` (USDC micro-units).

### Fixed — payment terms and poll bounds (reported in an outside threat model)

- Both exact signers refuse an authorization lifetime outside (0, 3600]
  seconds (`MAX_AUTHORIZATION_SECONDS`) instead of signing whatever
  `maxTimeoutSeconds` the 402 (plus a client's 600s floor) asked for. A
  numeric-string value is read as its number: it used to concatenate onto the
  timestamp. BlockRun's gateways ask for 300s, 600s on media.
- `VideoClient` and `BlockrunClient` follow a 202's `poll_url` only on the API
  origin. An off-origin URL used to receive the call's PAYMENT-SIGNATURE (and,
  on video, could ask for re-signs).
- `VideoClient` re-signs mid-poll only for the submit's amount, payee and
  network, and only once the previous authorization's `validBefore` has passed:
  on the gateway's `PAYMENT_WINDOW_TOO_SHORT` (its 120s verify floor, which
  answers a ~10 minute render about 480s after signing) or within 180s of
  expiry, it waits for `validBefore` and then signs. Any other 402 while the
  authorization is live is raised as the refusal it is.
- Solana media polls (`followSolanaJob`): `Retry-After` never waits less than
  the poll interval (`Retry-After: 0` spun the loop, signing every turn in
  the x-payment fallback); each poll payment must match the submit's amount and
  payee; one job signs at most 8 poll payments, spread at least
  `budget / 8` apart with the free ownership proof retried between them (a
  proof answered again ends the paid polling); proofs are dated on the
  gateway's clock from its `Date` header, so a skewed local clock no longer
  forces the fallback; a paid 503/504 spends a refusal only for a finished
  video's payment (where it may already have settled), not for a fallback poll
  the signature cap already bounds. Errors carry the raw poll URL, the job id
  and the exact `x-poll-*` proof to resume by hand. Matches the Go SDK.

### Docs

- BlockRun's testnet (`testnet.blockrun.ai`, Base Sepolia) was retired on
  2026-10-02. The README no longer lists Base Sepolia as a supported chain or
  the testnet models; it points at the free models for development without
  spending USDC. Base Sepolia stays in `EVM_NETWORKS`, so the signer can still
  pay a 402 from any other server that names it. Comments and a test comment
  updated to match. No API change, so no release.

## [4.5.1] - 2026-11-27

### Changed — router-core 92f77ec: five more models can serve tool calls

- Bump @blockrun/router-core from 53fe783 to 92f77ec, a funded re-probe of
  the models that had no tool-call evidence. No routing decision moves and
  there are no SDK API changes.
- Mistral Large 4, Qwen 3.8 Max, Qwen 3.8 Flash, Hunyuan 4 Preview and the
  newly listed GPT-6.1 Terra returned a well-formed tool call, so the
  built-in capability snapshot now marks them tool-capable. None of them is in
  a routing chain or the verified tool fallbacks; they serve a tool-calling
  request only when you name them or a host's evidence pool reaches them.
- Laguna S 2.1 answered 500 after payment on both probe runs, so it stays out
  of tool-required routes. Plain chat to it is unchanged.
- The built-in snapshot now covers 93 text models (2026-11-28 catalog).

### Docs

- README model list matches the 2026-11-28 catalog: adds GPT-6.1 Terra, marks
  Laguna S 2.1 as not for tool calls (plain chat works), and adds the models
  listed only in the Solana catalog (Meta Muse Wonder 1.0 and Muse Spark 1.3,
  Reflection Beam 1.0).
- README routing table regenerated from the pinned router-core 53fe783
  `DEFAULT_ROUTING_CONFIG`. Four cells were wrong: auto SIMPLE is
  `gemini-3.5-flash-lite`, auto MEDIUM and premium SIMPLE are
  `gemini-3.6-flash`, and premium COMPLEX is `claude-opus-5.5`.
- README, `docs/solana-batch.md` and TSDoc examples use current models:
  Claude Sonnet 5.5, Grok 4.7 and GPT-6.2 Sol in place of Sonnet 4.6, Grok 4.5
  and GPT-5.4, and Gemini 3.5 Flash-Lite in place of the retiring Gemini 2.5
  Flash. The Arc example uses GPT-6.1 Sol, because Arc does not serve GPT-6.2
  Sol. The `smartChat()` and `route()` example outputs are taken from real runs.
- README model list: added GPT-6.2 Astra, GPT-6.2 Sol, Gemini 4 Neon and
  Gemini 4 Hydrogen. Dropped o1, o3-mini, o4-mini and Gemini 3.5 Flash, which
  the gateway already redirects, with a note naming each successor. Marked
  o3, GPT-5 Mini, Gemini 2.5 Pro and Gemini 2.5 Flash with their retirement
  dates and successors.

## [4.5.0] - 2026-11-27

### Changed — router-core 53fe783: newer models in the routing chains

- Bump @blockrun/router-core from 273c2af to 53fe783. Smart routing
  (`smartChat()`, `smartChatCompletion()`, `blockrun/auto` · `eco` ·
  `premium`) now picks from the current model generation. No SDK API changes.
- Newer models replace older ones in the chains, at the same or a lower
  price: Claude Opus 5.5 (in place of Opus 4.8 and 4.7), Claude Sonnet 5.5
  (Sonnet 4.6), Grok 4.7 (Grok 4.5), GPT-6.2 Sol (GPT-5.5 and GPT-5.4) and
  GPT-6 Luna (GPT-5.4 Nano).
- The premium profile's COMPLEX tier is now led by Claude Opus 5.5 instead
  of Claude Fable 5.
- Models that are retiring or already redirected by the gateway leave the
  chains, each replaced by its successor:
  - Gemini 2.5 Flash → Gemini 3.5 Flash-Lite (now the auto SIMPLE primary),
    Gemini 2.5 Pro → Gemini 3.8 Flash.
  - Gemini 3.5 Flash → Gemini 3.6 Flash (now the auto MEDIUM and premium
    SIMPLE primary).
  - o3 and o4-mini → GPT-5.4 Mini; GPT-5 Mini → GPT-5.6 Luna (now the
    agentic MEDIUM primary). GPT-5 Nano was never in a chain and stays out.
- The Kimi slot now routes to Kimi K3.1 Pro (the gateway no longer lists
  Kimi K3).
- New tool-verified fallbacks for tool-calling requests: Gemini 4 Carbon,
  Argon, Hydrogen and Neon, GPT-6.2 Astra and Sol, and GPT-5.6 Luna Pro.
- A model you name explicitly in `chat()` is unaffected; this only changes
  which model smart routing picks.

## [4.4.0] - 2026-11-24

### Added — on-chain US stock prices

- `LLMClient.stockPrice(symbol)` and `SolanaLLMClient.stockPrice(symbol)`:
  `GET /v1/stocks/us/price/{symbol}`, $0.005, paid on the client's own chain.
  blockrun.ai prices Coinbase Tokenized Stocks on Base; sol.blockrun.ai prices
  xStocks on Solana. Returns the whole response (`OnchainStockQuote`): price,
  every pool, the dividend multiplier, the US session, SEC company facts and
  `otherChains`. A ticker with no on-chain market on that chain throws a 404
  `APIError` before anything is signed.
- `PriceClient.price` now keeps every field the gateway returns (typed fields
  win), returned as `PricePointWithExtras`; `PricePoint` itself is unchanged.
- Spec: BlockRunAI/blockrun `specs/2026-11-23-onchain-stock-prices.md`.

### Fixed — route cost estimates include the gateway's platform fee

- `costEstimate` on a routing decision now multiplies a paid chat model's
  per-token list cost by `1 + platform_fee_percent / 100`, read from each
  `/v1/models` row (`pricing.platform_fee_percent`, else the row's top-level
  field; 0 when absent, as on older gateways and enterprise). Spec:
  BlockRunAI/blockrun `specs/2026-11-16-chat-platform-fee.md` PF-8.
- It used router-core's fixed internal margin instead, which also applied to
  flat rows. Flat rows are now their flat price, free rows stay $0, and media
  rows are untouched.
- New: `Model.platformFeePercent`, and the exported helpers
  `platformFeePercentOf()` and `estimateChatCostUsd()`.

## [4.3.1] - 2026-11-18

### Fixed — `decisions()` on `gemini-decision-1` needs a description on every choice and level

- Gemini Decision 1 refuses a choice or score level without a `description`
  string (empty is fine): the gateway answered 400 before payment, so nothing
  was charged, but the call failed. `buildDecisionsBody` now throws an
  `"unpaid"` error before sending, naming the item. `gpt-6-luna` is unchanged.
- The README and JSDoc examples give every choice and level a description, so
  they work on both models.
- Docs: a `score` answer can be fractional. It is the probability-weighted
  position on the rubric (the type already said so); Gemini Decision 1 spreads
  probability across levels (1.43 on the README example) where luna answered 1.

## [4.3.0] - 2026-11-16

### Added — `batch.onBusy`: wait for the wallet instead of paying exact (#98)

- A wallet pays one batch call at a time. A concurrent call used to pay
  `exact` (1.5-2.5x the metered price) as `channel_busy`, with no way to
  wait. `batch.onBusy: "wait"` waits up to `batch.busyWaitMs` (default 60000)
  for the in-flight call, then pays with batch from a fresh challenge;
  `"throw"` raises `BatchChannelBusyError` at once. Both raise before anything
  is signed (`"unpaid"`). The default stays `"exact"`.
- A pool of channels per wallet is not possible: sol.blockrun.ai admits one
  live channel per payer (PayAI's request). Documented in
  `docs/solana-batch.md` → One call at a time.

### Added — `decisions()`: typed judgments

- `LLMClient.decisions()`, `SolanaLLMClient.decisions()` and
  `OpenAI.decisions.create()` call `POST /v1/decisions` (OpenAI
  Decisions-compatible, `gpt-6-luna`): questions with a fixed answer space
  (`predicate`, `choice`, `score`) get one typed answer each instead of text.
  Works with an API key and with a wallet on Base, Arc and Solana. Only input
  tokens are billed; under Solana batch settlement the call pays the input
  tokens the provider reports, with no per-call fee (live: $0.000017 for a
  162-token question vs $0.001027 under `exact`).
- A malformed request (no questions, a duplicate name, a choice without
  choices, ...) throws an `"unpaid"` error before anything is sent.
- New types: `DecisionsRequest`, `DecisionsResponse`, `DecisionQuestion`,
  `DecisionAnswer`, `DecisionChoice`, `DecisionLevel`, `DecisionInputMessage`;
  `DECISIONS_DEFAULT_MODEL`.

### Fixed — market data

- `PriceClient.price()` keeps the gateway's `realtime` flag and `note` (it
  dropped them), so a caller can see the data is a daily close.
- README and TSDoc: market data is crypto / FX / commodity daily closes from
  Chainlink and Backpack, free, not Pyth and not realtime. Equity `price()` and
  `history()` answer 501 today (`APIError`); stock symbol lists still work.

### Docs

- README: per-call `costUsd` and timeout rules moved from Solana Support to
  How Payment Works, since they apply to `LLMClient` too.

## [4.2.1] - 2026-11-15

### Docs

- README: batch settlement states the single-flight limit (one batch call per
  wallet at a time; a concurrent call pays `exact` as `channel_busy`, #98).
- README: model tables re-synced with the live catalog (Fable 5.2, Gemini 4
  Carbon, Kimi K3.1 Pro, DeepSeek V4.1 Flash, free MiniMax M3.1 Flash added;
  retired Sora 2 and GPT-4.1 nano removed), premium SIMPLE tier corrected to
  `gemini-3.5-flash`, free-tier counts made consistent.

## [4.2.0] - 2026-11-14

### Added — `stream()` pays with batch settlement

- With the `batch` option, `SolanaLLMClient.stream()` now pays a stream with
  batch settlement when the gateway offers it, instead of always paying
  `exact` at the full `max_tokens` ceiling. It sends
  `X-BlockRun-Stream-Receipt: 1`; sol.blockrun.ai (live since 2026-11-14)
  answers with the receipt as a final SSE event, which the SDK reads, removes
  from the stream your loop sees, and reconciles the channel with. A stream
  without the event (cut, failed upstream) is looked up at
  `POST /v1/batch/receipt`.
- Before this, a streamed call paid `exact`; a hand-rolled batch stream got no
  receipt at all and the payer booked it as $0, resyncing the channel from
  chain on the next call.

## [4.1.0] - 2026-11-12

### Changed — Seedance synced audio defaults on for every input

- `generateAudio` docs: the gateway now turns synced audio on by default for
  every Seedance input (text, image, first/last frame, reference image, video
  or audio, RealFace), not only text-to-video. Pass `generateAudio: false` to
  turn it off. The price does not depend on it.

### Fixed

- **`PAYMENT_REPLAY` is its own error, not "check your wallet balance".** When
  the gateway refuses a payment as already used (`code: "PAYMENT_REPLAY"`),
  every paid call (chat, search, image, music, video, speech, voice, phone,
  price, RPC, portrait, `BlockrunClient`, the Anthropic-compatible client and
  `SolanaLLMClient`) now throws `PaymentReplayError`, a `PaymentError`
  subclass exported with the `PAYMENT_REPLAY` constant and the
  `WalletAuthChallenge` type. It carries the gateway's `message`/`details`
  (`serverMessage`, `details`) and any `poll_url`, `job_id`,
  `recoverable`, `wallet_auth` and `payer` verbatim (`pollUrl`, `jobId`,
  `recoverable`, `walletAuth`, `payer`, and raw on `response`). The SDK
  signs nothing new for it: the earlier request may already have been
  charged, and a fresh authorization for the same request can charge twice. A
  video poll that gets `PAYMENT_REPLAY` no longer treats it as an expired
  signature and re-signs. Every site goes through one helper,
  `buildPaymentRejectedError` / `paymentRejectedErrorFromBody` (exported, with
  `isPaymentReplay`), matching the Python SDK.
- **Other refused payments say what the gateway said.** A non-replay 402 (for
  example `PAYMENT_MALFORMED`) throws with the gateway's own reason instead of
  asserting a balance problem. `PaymentError` now carries `statusCode` and
  `response`. An image or music poll answered 402 throws `PaymentError`
  instead of `APIError`.

Not yet: answering a `wallet_auth` challenge automatically (sign it once with
the paying wallet and resend). Until then, use `PaymentReplayError.walletAuth`.

## [4.0.0] - 2026-11-10

### Breaking — batch-settlement peers narrowed

Major version because the optional peer ranges narrow: `@x402/core` /
`@x402/svm` `~2.28.0` → `~2.30.0` and `@solana/kit` `>=5.1.0` → `>=8.0.0`.
The SDK API is unchanged. Details and upgrade steps below.

### Security — x402 2.30, zod 4

- Batch-settlement peers move to `@x402/core` / `@x402/svm` `~2.30.0`.
  `@x402/core` 2.28 depended on zod 3, which is open to an out-of-memory
  attack through oversized arrays (fixed in zod 4.6.6). 2.30 depends on
  zod `^4.6.6`, so wallets that install the batch peers no longer pull in zod 3.
- `@solana/kit` peer is now `>=8.0.0`, which `@x402/svm` 2.30 requires.
- **Peer ranges narrowed.** Batch users on `@x402/*` 2.28 or `@solana/kit` 5–7
  must upgrade both. Apps that don't use batch are unaffected at runtime,
  but npm 7+ refuses the install (ERESOLVE) when the app already has kit 5–7
  installed for its own code; upgrade kit or install with `--legacy-peer-deps`.
- Batch payments are unchanged unless the gateway opts in: with no
  `transactionVersions` in the 402's `extra`, the scheme still builds v0
  transactions (`CLIENT_SUPPORTED_TRANSACTION_VERSIONS` is `[0, 1]`). The
  channel storage key, the channel account layout (256 bytes, rent payer at
  216), `resolveDepositAmount` and `loadChannel` are the same as in 2.28, so
  the escrow cap, refund preloading and layout guard work as before.
- New in 2.30, all refused before anything is signed, so the call pays
  `exact` instead (unpaid): an accept whose fee payer is the wallet itself, and
  a malformed `extra.transactionVersions`. Corrective voucher state is checked
  more strictly (`checkCorrectiveState`); a rejected one is resynced from the
  chain as before.
- Refund lookup: when `close()` runs without the channel preloaded, a
  server-signed refund now reads the stored record before scanning the chain.
  A record that still needs a resync therefore fails `close()` with
  `ChannelResyncRequiredError` instead of falling through to the scan. Nothing
  is signed or forgotten; retry once the RPC can settle the record.
- `@x402/core` 2.30's client code is unchanged from 2.28. Its headers must now
  decode to a JSON object, network IDs must match CAIP-2 exactly, and a 402
  may list at most 1,024 accepts; BlockRun's 402s already comply.
- Upgrade: `npm install @x402/core@~2.30.0 @x402/svm@~2.30.0 @solana/kit@^8`.

## [3.26.5] - 2026-11-09

### Fixed — Solana exact payments sign on the 402's quoted blockhash

- When a Solana `exact` 402 carries `extra.recentBlockhash`, the payment
  transaction is now signed on that blockhash instead of one the SDK fetched
  from its own RPC. The gateway can quote a `finalized` blockhash that every
  facilitator verifier has already seen, and can bind its own checks to it.
  The batch scheme already did this.
- Only a string that decodes from base58 to 32 bytes is used; anything else
  is ignored and the payment is built exactly as before. With no quote the
  transaction is byte-for-byte unchanged.
- A quoted blockhash never enters the client's own blockhash cache, and the
  duplicate-transaction guard covers it, so two same-priced payments on one
  quoted hash still produce distinct transactions.
- A stale-blockhash re-sign signs on the new 402's quote.

## [3.26.4] - 2026-11-08

### Fixed — router-core 273c2af (2026-11 router audit)

- Bump @blockrun/router-core to 273c2af. Smart routing (`smartChat()`,
  `blockrun/auto` · `eco` · `premium`) picks up the audit fixes, and its
  decisions again match the Python SDK's port exactly:
  - Chinese debug, refactor, extraction and proof prompts are no longer
    classified as chat. Japanese prompts no longer get the Mandarin
    extraction band.
  - With tools attached, a bare language name ("java coffee prices online")
    is no longer routed to the code-agent pool.
  - Tool-name verbs, airline reservation ids and the multi-step signal no
    longer fire on look-alike text ("add" in "address", "CANCEL", a
    sentence ending in a number). Full-width `？` now counts as a question.
  - An unpriced candidate no longer outranks priced ones on cost. NaN
    prices and malformed performance data no longer leak NaN into costs or
    the ranking. `calculateModelCost` reports no savings for an unpriced
    model.
  - `toRoutingCatalog` keeps the bundled vision evidence (Haiku 4.5, Sonnet
    4.6) and the fail-closed vision overrides instead of reading only the
    catalog's category tags.
  - Capability snapshot synced to the 2026-11-08 catalog. `moonshot/kimi-k3`
    is retained; DeepSeek chat, reasoner and V4.1 Flash stay text-only until
    an image probe confirms the catalog's new vision tag.

## [3.26.3] - 2026-11-07

### Fixed — only `exact` payment options are signed

- `extractPaymentDetails` took the 402's first option whatever its scheme, and
  every caller signs an exact transfer. A gateway listing `upto` or
  `batch-settlement` first would have had an exact payment signed against its
  terms, against `upto` for the ceiling. It now selects an `exact` option (or one
  with no scheme, v1) in any position, and throws when there is none.

## [3.26.2] - 2026-11-07

### Fixed — a failed job says what happened to the payment

- A failed job or request now keeps `payment_status`, `tx_hash` and `payment_note`
  on `APIError.response`, and a failed job's message says whether the payment
  settled. A paid job can still fail, and the error said nothing about the money,
  so a caller could pay for it again. The Solana video docs no longer say a failed
  job is never charged.

## [3.26.1] - 2026-11-06

### Fixed — `MusicClient.generate()` returned an empty result for slow tracks

- A track past the gateway's inline window answers `202` + `poll_url`. The
  client returned that job pointer as the result, with no `data` and no error,
  so the caller had no track and nothing was charged. It now polls with the same
  payment header until the track is ready, as `ImageClient` does. Dropped
  connections and 502/503/504 keep polling, because a repeat poll of a settled
  job returns it with no second charge.
- `getSpending()` now books the amount actually signed, once the track arrives.
  It used to book a fixed $0.1575 at submit, whatever the price or outcome.

## [3.26.0] - 2026-11-02

### Fixed — bs58 under the CommonJS build (batch settlement, poll ownership)

- `require("@blockrun/llm")` consumers got `bs58` as `{ default: codec }`
  (bs58 v6's CJS entry + the bundler's node-mode interop), so every
  `bs58.encode` threw. Batch settlement could not read its channel before a
  top-up (`channel_resync_failed: import_bs582.default.encode is not a
  function`) and fell back to `exact`; the Solana `x-poll-*` ownership headers
  threw the same way. ESM consumers were unaffected. Verified on mainnet
  through the packed CJS build: before the fix, Beam calls fell back to
  `exact`; after it, they settle via batch.

### Added — `reasoningEffort` on chat calls

- `chat`, `chatCompletion`, `smartChat`, `smartChatCompletion` and
  `chatCompletionStream` (`LLMClient`), and `chat`, `chatCompletion`,
  `smartChat` and `smartChatCompletion` (`SolanaLLMClient`) take `reasoningEffort`
  (`"none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"`), sent
  as `reasoning_effort`. The OpenAI-compatible wrapper maps `reasoning_effort`.
  Unset means the field is not sent and the model's own default applies, as
  before.
- Before this there was no way to choose it from the SDK, so every call ran
  at the model's default. For some reasoning models that is the most
  expensive setting: Reflection Beam (`reflection/beam-1.0-501b-a23b`) defaults
  to `"max"`, and reasoning tokens bill as output. New exported type:
  `ReasoningEffort`.

## [3.25.0] - 2026-10-27

### Added — `batch.onLocked`: wait or fail instead of paying exact (issue #96)

- Batch pays in one process per wallet: the process that opened the channel
  holds its store's lock until it exits, and other processes on the wallet
  paid `exact` (1.5–2.5x the metered price), seen only as a
  `channel_store_locked` fallback. The README now says so. New
  `batch.onLocked: "exact" | "wait" | "throw"` (default `"exact"`, unchanged)
  and `batch.lockWaitMs` (default 60000): `"wait"` waits for the lock and then
  pays with batch, `"throw"` raises the new `BatchChannelLockedError`
  (`"unpaid"`, nothing signed), as does `"wait"` once its wait runs out.
  Exported: `BatchChannelLockedError`, `DEFAULT_BATCH_LOCK_WAIT_MS`.

## [3.24.10] - 2026-10-27

### Fixed — SolanaLLMClient waits as long as LLMClient (issue #93)

- `SolanaLLMClient` aborted every request after a fixed 60 s, while
  `LLMClient` waits 600 s and honours `BLOCKRUN_CHAT_TIMEOUT`. A reasoning
  model's long turn (`moonshot/kimi-k3.1-pro` at 60.3 s) was aborted after its
  batch payment was sent, ending in `BatchPaymentUnresolvedError`. Both clients
  now share one default: `BLOCKRUN_CHAT_TIMEOUT` (seconds) when set, else
  600 s; the `timeout` option still overrides it.

### Fixed — batch deposits sign with a finalized blockhash

- When a batch 402 names no `recentBlockhash`, `@x402/svm` built a deposit
  (open or top-up) with a blockhash read at @solana/kit's default `confirmed`
  commitment. PayAI's verifier runs behind the tip and can reject it as
  `BlockhashNotFound`: the deposit is refused and the call pays exact. The SDK
  now adds a blockhash read at `finalized` from your RPC (cached 10 s per RPC
  URL) to its copy of the 402 when the payment will likely carry a deposit.
  A blockhash the 402 names is kept; authorizations read nothing; a failed read
  leaves the scheme's own read in place.

## [3.24.9] - 2026-10-27

### Fixed — a reclaimed channel with deposit to spare is re-read when refused

- The chain was read only before a top-up, so a reclaimed channel whose record
  still had deposit to spare got an authorization signed into it on every call.
  The gateway refuses those at verify with a plain 402, and every call paid
  exact. Now an authorization refused with a plain 402 (no receipt, not an
  admission refusal) re-reads its channel at once: open and the wallet's → kept;
  closing, closed or not the wallet's → re-read through resync; gone at
  finalized and confirmed → the same anchored wait as a top-up (exact for about
  two minutes, then the record is dropped and the next call opens afresh).
  The saved anchor is read before the payment is built (the scheme rewrites the
  record without it), so a process that makes one call per run still finishes
  the wait. Closes the known gap noted in 3.24.8.

### Fixed — a skipped-settlement header never hides a real charge

- A response that names a skipped settlement (`X-Settlement-Skipped` /
  `X-Payment-Waived`) but also proves the payment settled (a successful
  `PAYMENT-RESPONSE` with a transaction or a positive charge, or an
  `X-Payment-Receipt` hash) is now booked as charged, and the conflict is
  logged to stderr. The gateways never send both today (a free-fallback
  receipt has an empty transaction and no amount); this keeps a future gateway
  change from making `getSpending()` under-report money that moved.
- A header value that says the opposite (`false`, `0`, `no`, `none`) is no
  longer read as a skip.
- `BlockrunClient` books each call's own signed cost. It kept one pending cost
  per client, so a skipped call could zero a concurrent call's charge on the
  same client, which was then never booked.

### Fixed — a paid call the gateway did not settle is booked at $0

- The gateways now serve some paid requests without settling them and say so:
  `X-Settlement-Skipped: empty-result` (sol `/v1/pm/*` empty search, with
  `X-Payment-Waived`), `X-Settlement-Skipped: unexecuted` (sol `/v1/rpc/*`
  JSON-RPC never executed), `X-Settlement-Skipped: free-fallback` (chat), and
  `X-Payment-Waived: empty-result` alone (blockrun.ai `/v1/pm/*`). The SDK only
  recognised `free-fallback`, and only on the chat path, so `getSpending()` and
  the cost log booked the full signed amount for calls that moved no money.
  `settlementSkipped()` now treats any non-empty `X-Settlement-Skipped` or
  `X-Payment-Waived` as skipped, and every booking site (LLMClient raw GET/POST,
  chat, streams; SolanaLLMClient exact, batch, stream, raw, 202 media, video
  delivery; BlockrunClient; Video, Voice, Speech, Music, Rpc, Portrait, Phone
  clients) books $0 for it. `settlement.skipped` carries the gateway's reason.
  `X-Payment-Settled: false` alone is still booked: the payment is owed.

## [3.24.8] - 2026-10-27

### Fixed — a reclaimed channel is dropped on the SDK's own chain evidence

- 3.24.7 dropped a stored channel whose account was missing at finalized once
  the finalized slot passed the record's `openSlot` + withdraw delay. Both
  values come from the 402 (`extra.recentSlot`, `extra.withdrawDelay`), so a
  stale `recentSlot` could drop a channel opened seconds earlier and not yet
  finalized, forgetting a funded channel and opening a second. Now an account
  missing at finalized is read again at `confirmed`: present means not
  finalized yet (top-up as before); gone there too queues a re-read
  anchored at the SDK's own block height, which pays exact until finality is
  300 blocks past it (about two minutes), and only then drops the record. The
  anchor is saved in the channel file (`reclaimAnchorHeight`), so short-lived
  processes finish the wait instead of restarting it. A channel closed within
  a day of its open is no longer stuck for up to a day.
- Older SDK copies keep their own behaviour on a shared channel file: 3.24.7
  still drops on the 402's `openSlot`, and earlier versions still top up a
  reclaimed channel. Upgrade every process that shares a wallet.
- Known gap (unchanged): a reclaimed channel with deposit left over is only
  re-read when a call needs a top-up; calls that fit sign an authorization the
  gateway refuses and pay exact. Fix to follow.

## [3.24.7] - 2026-10-26

### Fixed — a channel the facilitator closed is reopened, not topped up

- When a stored batch channel's account no longer exists on-chain (PayAI closes
  channels idle for 3 days, `idleCloseSeconds`, and reclaims the account), a
  call that needed a top-up treated the missing account as "not finalized yet"
  and signed a top-up into the closed channel. The gateway refused it with a
  bare 402 and every later call fell back to exact, at 1.5–4.5× the metered
  price, until the local channel file was removed by hand. A confirmed record
  opened more than its withdraw delay ago whose account is gone is now dropped
  through resync, and the call opens a fresh channel. A younger open keeps the
  previous behaviour (it may not be finalized yet). blockrun-sol #507.

## [3.24.6] - 2026-10-26

### Changed — router-core fd6d03d

- Bump @blockrun/router-core to fd6d03d: adds the shared parseModelCatalog /
  toRoutingCatalog catalog API (chat, image, video, music). No routing behavior
  change.

## [3.24.5] - 2026-10-25

### Fixed — a streamed call reuses cached payment terms only for a same-size request

- `chatCompletionStream` re-signed the model's last 402 terms for any request to
  skip the 402 round trip. A quote prices one request (input size and
  `max_tokens`), and an exact payment settles the whole signed amount, so a
  smaller request paid the larger one's price. Cached terms are now reused only
  for a request body of the length they were quoted for; any other request pays
  its own quote. The gateway also refuses a payment signed more than 3% over the
  price (`PAYMENT_OVERSIGNED`, nothing charged), so older versions are no longer
  overcharged either.

## [3.24.4] - 2026-10-20

### Changed — router-core 8773a99

- `@blockrun/router-core` moves to BlockRunAI/router-core@8773a99. A live probe
  confirmed tool calls from `deepseek/deepseek-v4.1-flash` and
  `openai/gpt-6.1-sol`, so both join the verified tool fallbacks behind the
  configured chains. No primary changes.

### Docs

- README model list adds `google/gemini-4-argon` (Gemini 4 Argon, live on the
  gateway on Base and Solana since 2026-10-20). Catalog only: routing tiers are
  unchanged until router-core lists it.

## [3.24.3] - 2026-10-20

### Changed — router-core 2cd5a10

- `@blockrun/router-core` moves to BlockRunAI/router-core@2cd5a10, which adds
  capability rows for `deepseek/deepseek-v4.1-flash`, `openai/gpt-6.1-sol` and
  `mistral/mistral-large-4`. The routing algorithm is unchanged since 0.3.0.

## [3.24.2] - 2026-10-18

### Changed — router-core 0.3.0

- `@blockrun/router-core` moves to 0.3.0 (BlockRunAI/router-core@65a92c8).
  Auto routing now reads only the user turn for structured-output, stakes,
  latency and language cues; a system prompt that lists tool schemas or says
  "be quick" no longer lifts a request off the cheapest tier. CJK input is
  sized at about one token per character, so a long Chinese document reaches
  the long-context models instead of overflowing a smaller window. Keyword
  scoring matches whole words ("classic" is no longer code, "history" is no
  longer creative), a stale speed probe fades toward neutral instead of toward
  zero, and a model with no catalog price no longer reports 100% savings.

## [3.24.1] - 2026-10-16

### Changed — router-core 0.2.0

- `@blockrun/router-core` moves to 0.2.0 (BlockRunAI/router-core@27125a3).
  Eleven newly tool-verified models (Claude Fable 5.1 / Opus 5.5 / Sonnet 5.5,
  Gemini 3.8 Flash, GPT-5.1, GPT-6 Astra / Luna / Sol, Grok 4.6 / 4.7, MiMo
  2.5) become availability fallbacks for tool-required turns. Primary
  selection is unchanged; on `eco` and `auto` the new fallbacks are tried
  cheapest first.

## [3.24.0] - 2026-10-12

### Changed — `smartChat` with search falls back to an xAI model instead of failing

- Search (`x_search` / `web_search` tools, `search`, `searchParameters`) runs on
  `xai/*` models only. Since 3.22.0 a routed search call kept only the route's
  `xai/*` candidates and threw when there were none, which, because the router
  seldom ranks xAI, was most calls. It now falls back to the catalog's
  search-capable xAI chat models (tagged `search` in `/v1/models`; any `xai/*`
  chat model if none is tagged): cheapest first on `eco` / `auto`, most
  capable (priciest) first on `premium`, newer id on a tie. The rest of that
  list are the fallbacks, and `routing.reasoning` names the fallback. It only
  throws, before anything is sent or paid, when the catalog has no `xai/*`
  chat model at all.

### Fixed — `batch.onEvent` accepts a callback that returns a value

- `SolanaBatchOptions.onEvent` was typed `(event) => void | PromiseLike<void>`,
  so `onEvent: (e) => events.push(e)` (or any callback returning a value) failed
  to type-check, although the SDK already ignores the return value unless it is
  a promise. It is now typed `(event) => unknown`; runtime behaviour is unchanged.

## [3.23.2] - 2026-10-12

### Deprecated — `SurfClient`: the gateway retired Surf

- Every `/v1/surf/*` call has answered `410 endpoint_retired` since
  2026-09-06. `SurfClient` and `SurfClientOptions` are marked `@deprecated`,
  and the first `SurfClient` constructed in a process logs one warning naming
  the replacements (`PriceClient`, `LLMClient.defi*`, `LLMClient.pm()`,
  `LLMClient.dex*`). It will be removed in the next major version.

### Fixed — `LLMClient` reads `BLOCKRUN_WALLET_KEY`

- Every other EVM client already did. `LLMClient` now falls back to it when
  `BASE_CHAIN_WALLET_KEY` is unset. `BASE_CHAIN_WALLET_KEY` keeps precedence,
  so a process holding both keys never switches the paying wallet, and
  `BLOCKRUN_API_KEY` still beats both.

### Docs — search sources

- `SearchClient` / `search()` docs and the `SearchOptions.sources` TSDoc said
  `"x"` was a source; the gateway rejects it with a 400. Sources are `web` and
  `news`; X search runs in chat on `xai/*` models (`x_search`). Pricing is a
  flat price per call. `BlockrunClient`'s examples no longer use Surf.

## [3.23.1] - 2026-10-12

### Fixed — `configureClient` hooks belong to the payer that registered them

- Payers of the same wallet share its channel and scheme client, and 3.23.0
  ran `configureClient` against that shared client, so only the first payer's
  hooks were ever installed: a second payer's spend rules were silently
  skipped and its payments ran the first payer's hooks instead. Each payer now
  keeps its own hooks, and the shared client runs the hooks of the payer whose
  `pay()` is in progress, and only those. `configureClient` is now called when
  the payer is constructed.
- An after-hook that threw left the payment the scheme had just recorded as
  pending, so every later call on that channel fell back with
  `channel_pending` until the scheme was rebuilt. The payment is now rolled
  back unsent, the payer's failure hooks are told, the call falls back, and
  the next call pays normally.
- Failure hooks registered through `configureClient` are notifications only.
  A payload one returns as `recovered` is ignored: a batch payment is never
  replaced by one built outside the batch scheme.

## [3.23.0] - 2026-10-12

### Added — `SolanaBatchPayer` for embedders

- `SolanaBatchPayer` is now exported, with `SolanaBatchPayerInit`,
  `BatchAttempt`, `Rechallenge`, `X402ClientLike` and `X402HookContext`, so a
  proxy can pay Solana batch-settlement with the same payer
  `SolanaLLMClient` uses instead of a second implementation.
- New optional `configureClient(client)` on `SolanaBatchPayerInit`: called once
  with the batch scheme's `x402Client`, before anything is signed, so an
  embedder can register its own payment-creation hooks. They see each batch
  payment at its per-call ceiling (`selectedRequirements.amount`), not the
  channel deposit. A before-hook that throws refuses the payment: nothing is
  signed or sent, and `pay()` returns a fallback.
- `SolanaLLMClient` is unchanged.

### Fixed — `OpenAI.chat.completions.create({ stream: true })` is typed as a stream

- The non-stream overload was listed first, so TypeScript resolved a
  `stream: true` call to `OpenAIChatCompletionResponse` and `for await` over it
  failed to compile in strict mode. The stream overload now comes first.
  Runtime behavior was already correct.
- vitest's typecheck pass now compiles `test/**/*.test-d.ts` (it only covered
  `src/` before), and a type test pins both overloads.

### Docs — README rewritten: every example checked against src, model tables regenerated

- TypeScript examples were typechecked against the exported API, and 58 audited
  inaccuracies are fixed: router example picks and savings, the retired Surf
  section, Search sources (`web` / `news` only), Predexon endpoints and params,
  Arc's env var, the cost-log path, cache behavior, env vars, and error handling
  in account mode.
- Model tables regenerated from `GET /v1/models`: adds `openai/gpt-6.1-sol`,
  `qwen/qwen3.8-max`, Mistral / Tencent / Poolside, the GPT Image 2.5 and Grok
  Imagine 2.0 rows, the seventh free model `nvidia/muse-glimmer-30b`, and the
  current video limits; new Music and Phone sections.
- Restructured and deduplicated (smart routing first, one free-model table, one
  credential-precedence statement, merged Wallets and Configuration sections).
- The Solana batch-settlement reference moved to `docs/solana-batch.md`, with
  the missing `admission_refused`, `batch_cancelled` and `deposit_refused`
  event reasons added.

## [3.22.1] - 2026-10-11

### Fixed — a paid call answered by a free fallback no longer counts as spend

- When the Base / Arc gateway serves a paid chat request from a free fallback
  model it skips settlement (`X-Settlement-Skipped: free-fallback`): nothing
  moves on chain. `LLMClient` still booked the signed price into
  `getSpending()` and the cost log, and 3.22.0's `costUsd` reported it. Such a
  call now reports `costUsd: 0` and `settlement.skipped: "free-fallback"`
  (`quotedUsd` still states what was signed) and books nothing.
  `SolanaLLMClient`'s exact path reads the same header.
- Tests: the fee-nonce exhaustion test in `x402-solana-cache.test.ts` signs 67
  real transactions and could pass vitest's 5s default under load; it now has
  30s.

## [3.22.0] - 2026-10-11

### Added — a batch payment in doubt is recovered through `payment-identifier`

- When the gateway's 402 declares the x402 `payment-identifier` extension,
  every Solana batch payment carries a new payment id. A payment left in
  doubt is replayed byte for byte (the same `PAYMENT-SIGNATURE` header, id
  included, and the same request body) for as long as the gateway's answer
  says a later replay can succeed: no answer (a timeout, an abort, a network
  error), a 5xx, a 429, or a 409 with `Retry-After` (the original is still
  running). Each wait is the answer's `Retry-After`, or about 1s, 2s, 4s...
  with jitter, clamped to 1-30 s. A gateway that stores each paid response
  under its id answers a replay of a completed request with the original
  response and receipt, so the call is served and booked once instead of
  raising `BatchPaymentUnresolvedError`. This also recovers a generation that
  outlasts the client's 60 s `timeout`. A 409 without `Retry-After`, a 402, a
  2xx without a receipt the SDK can verify, or running out of time raises
  (`replay_unresolved` once a replay was sent; the message counts them).
  Every error answer (and a replay's 2xx without a success receipt) is held
  back from the scheme until no replay follows it, so a later success
  receipt still reconciles the channel. The scheme is then handed the last
  answer, unless an earlier one carried a success receipt and the later
  ones do not: a 500 carrying the operator's voucher stays booked even if
  its replay is answered 409, 402 or nothing before time runs out. When the
  extension is declared, an `exact` payment carries its own new id (never
  the batch payment's), so a gateway that declares it `required` accepts
  the exact fallback too. Without the extension nothing changes.
- New option `batch.inDoubt.maxWaitMs` (default `300000`, exported as
  `DEFAULT_BATCH_IN_DOUBT`): how long one call keeps replaying a payment in
  doubt that carries a payment id, counted from its first answer in doubt,
  waits and replays included. No replay starts once its wait would end past
  it; one already sent runs until its answer or the client's `timeout`.
  These replays do not count against `batch.rateLimit`.

### Fixed — every send of a chat call carries the same body

- `requestWithPayment` serializes the request body once per call and sends
  those bytes with the unpaid request, the batch payment and its replays,
  and the exact payment, so every payment matches the request it was
  challenged for even if the caller edits its `messages` while the call
  waits.

### Fixed — xAI search filters reached the gateway as camelCase and were dropped

- `searchParameters` was sent verbatim (`includedXHandles`, `fromDate`, …).
  The gateways validate the snake_case body with a non-strict schema, so every
  filter was stripped and a "these X handles since yesterday" search ran over
  all of X. Both clients now send `toWireSearchParameters(...)` (snake_case,
  `@` stripped from handles). Raw snake_case dicts cast to the type still work.

### Added — native xAI search tools, per-call cost and settlement receipt

- `tools` accepts `{ type: "x_search", allowedXHandles, excludedXHandles,
  fromDate, toDate, enableImageUnderstanding, enableVideoUnderstanding }` and
  `{ type: "web_search", allowedDomains, excludedDomains }` on xai/* models
  (`AnyTool`). `SearchParameters.maxTurns` bounds xAI's agentic search rounds.
- `ChatResponse.costUsd` — what the call cost, equal to what it added to
  `getSpending()`: the metered `extra.chargedAmount` under batch, the signed
  price under exact, 0 for a free model on either client (undefined in API-key
  mode). `ChatResponse.settlement` — `{ scheme, quotedUsd, transaction?,
  network? }` from the PAYMENT-RESPONSE receipt; a bare `X-Payment-Receipt`
  transaction hash is used when the receipt names none. Both clients (Solana
  and EVM).
- Response types: `message.annotations` (URL citations with positions),
  `search_calls`, `usage.server_side_tool_usage` (x_posts_fetched, …).
- `ChatCompletionOptions.timeout` — per-call timeout on `LLMClient` and
  `SolanaLLMClient`, applied to every request of the call, paid or not (the
  client default stays 60 s).
- `SolanaLLMClient.getBalance({ strict: true })` throws on an RPC failure
  instead of reporting it as a 0 balance.
- Smart routing with search: when `smartChat` / `smartChatCompletion` /
  `route()` (and the `blockrun/*` aliases) carry `x_search` / `web_search`
  tools or search parameters, the routed chain keeps only its `xai/*`
  candidates, in the router's order. The gateway refuses search on any other
  model with a non-transient 400 (`SEARCH_UNSUPPORTED_MODEL`), so a non-xai
  pick used to fail outright; a route with no `xai/*` candidate now throws
  before anything is sent or paid.

### Fixed — every PayAI admission refusal of a batch deposit is read as "nothing broadcast", and parks batch briefly

- PayAI refuses a deposit before broadcasting it with 16 `batch_*` codes
  (capacity, rate, signer funding headroom, new channels disabled, account
  paused, fee-payer lane, deposit amount / asset / withdraw delay), always
  with an empty transaction; sol.blockrun.ai answers each as a 402 carrying
  that failed receipt. The SDK already paid `exact` for the call, but forgot
  the deposit at once only for the three capacity / rate codes and re-read
  the other 13 from the chain for about 300 blocks. It now forgets all 16.
- Most of these do not clear by the next call, so after one the wallet's
  calls (every client of the wallet in the process) pay `exact` at once
  without signing a deposit to be refused again: a `fallback` event with
  reason `admission_refused`, naming the code as `errorReason` and the time
  left as `retryAfterMs`. The pause is `Retry-After` when the gateway sends
  one (at most 15 min), else 60s, or 10 min for a refusal of the deposit's
  own amount, asset or withdraw delay. Nothing waits for it, unlike a 429's
  cooldown. A refusal that arrives as a 429 still backs off and retries as
  before.

## [3.21.0] - 2026-10-11

### Added — Solana media polls sign a poll proof, not a payment

- `SolanaLLMClient` polls a slow image, music or video job with the
  `x-poll-wallet` / `x-poll-timestamp` / `x-poll-signature` headers: the
  submitting wallet's ed25519 signature over
  `blockrun-poll:v1:<kind>:<job id>:<unix seconds>`, signed fresh per poll. No
  Solana transaction is built for a poll any more (a long job used to sign one
  every few seconds). Base polling is unchanged.
- New `SolanaLLMClient.video()` and `.music()`. A video's POST is only
  verified; the finished job answers the proof poll with a 402 and ONE payment
  is signed for it (recorded in `getSpending()` on delivery). A failed video is
  never charged. Music and image are paid at the POST and never sign a payment
  on a poll.
- If the gateway refuses the proof (video `400 Invalid job id`, image/music
  `404`) or answers it with a plain payment challenge (a batch-billed image job,
  or a gateway without poll proofs), that job falls back once to the old
  payment-per-poll polling, logged to stderr.
- Fixed: a Solana image job's relative `poll_url` (`/api/v1/...`) was appended
  to `apiUrl`, which already ends in `/api`. An absolute `poll_url` must now be
  on the gateway's origin.

- Fixed: a paid Solana music or video POST now waits up to 120s (was the
  client's 60s default). The music route can answer inline for up to 60s, so
  the old timeout could abort a POST that had already been paid for.
- A paid media POST that fails in transit is reported as `paid-or-in-doubt`,
  and a paid video completion poll that fails in transit keeps polling
  (bounded), so a payment that did settle is still delivered.

## [3.20.1] - 2026-10-05

### Fixed — an API key's chat call fails over again when the gateway itself answers 5xx

- 3.20.0 stopped `fallbackModels` from moving on after any 5xx in account
  (API key) mode. api.blockrun.ai debits a chat request only on an accepted
  2xx and releases the credit hold on any other answer, so its own 5xx (one
  carrying its JSON error envelope) is `'unpaid'` again and moves on. A 5xx
  without that envelope (an HTML or empty 502/504 from a proxy in front of
  it), a timeout or a network error stays `'paid-or-in-doubt'`.

### Fixed — Solana exact and batch agree on `PAYMENT_VERIFICATION_UNAVAILABLE`

- A `503 PAYMENT_VERIFICATION_UNAVAILABLE` in answer to an exact payment is
  `'unpaid'`, as it already was on the batch path: sol.blockrun.ai sends it
  only when verification could not run, so nothing was settled or broadcast.
  This holds on every exact-paid Solana endpoint. Any other 503, or the code
  on another status, stays `'paid-or-in-doubt'`.

### Fixed — a capacity-refused batch deposit no longer parks the wallet on exact

- sol.blockrun.ai answers a deposit that PayAI refused for capacity or rate
  (`batch_account_channel_capacity_exhausted`, `batch_channel_capacity_exhausted`,
  `batch_deposit_rate_limited`, empty `transaction`) with a 402 carrying
  PayAI's failed receipt. The call pays `exact` at once, as before. The SDK
  now also reads that receipt as proof that nothing was broadcast, so it
  forgets the deposit immediately. Before, it re-read the channel from the
  chain for about 300 blocks, paying `exact` in the meantime. A bare 402 with
  no receipt still keeps the deposit in doubt.

### Fixed — `AnthropicClient` in wallet mode charged up to three times for one call

- The Anthropic SDK retries 408, 409, 429, 5xx and connection errors on its
  own (`maxRetries` defaults to 2) by calling the client's fetch again. In
  wallet mode that fetch runs the whole x402 flow (unpaid request, 402, sign,
  send), so each retry signed and sent a NEW payment: one
  `messages.create` that met a 5xx after paying sent three payments. The SDK
  now runs with `maxRetries: 0` in wallet mode too (account mode already
  did). A failure after the payment raises; retry it yourself only if you
  accept paying again. Present in 3.20.0 and earlier.

## [3.20.0] - 2026-10-05

### Fixed — a Base streamed chat call never pays twice

- `chatCompletionStream` reuses the last 402's terms and sends a signed
  payment on its first request ("pre-auth"). Until now, any answer other
  than a 2xx, or no answer at all (timeout, network error), fell through to
  the normal flow, which signs and sends a SECOND payment. A 5xx or a
  timeout after the first payment cannot be told apart from a call the
  gateway verified, served and settled (a proxy's 502/504 or the client's
  own timeout says nothing about the handler behind it), so the call could
  be charged twice. Now only a 402 (the payment was
  refused at verification, e.g. the price changed) falls through and pays
  once. Any other failure raises: `APIError` "API error after payment"
  for an answer, or the network error itself, each with retry disposition
  `'paid-or-in-doubt'`. A failed signature (nothing sent) still falls
  through. The cached terms are evicted either way.

### Fixed — a Solana batch call the gateway cancelled can fail over to another model

- When an upstream model fails after a batch authorization was verified
  (a 503 `MODEL_UNAVAILABLE`, a 504, an upstream 429…), the gateway cancels
  the authorization: nothing is settled, so nothing is charged. It now says
  so with a failed receipt, `PAYMENT-RESPONSE {success: false, errorReason:
  "batch_cancelled", transaction: ""}`. On a first send the SDK raises that
  error as an `APIError` with retry disposition `'unpaid'` (event
  `recovered`, reason `batch_cancelled`), so `fallbackModels` and
  `smartChat()` move on to the next model. Before, the receipt-less answer
  could not be told from a charged failure and raised
  `BatchPaymentUnresolvedError`, so batch never failed over where `exact`
  did. The call is not paid again with `exact`, which would hit the same
  failure.
- Only for an authorization: a deposit's funding transaction may already be
  on chain, so a cancelled receipt on an open or top-up is not trusted and
  stays in doubt. On a replay it only describes the replay, and the
  original stays in doubt. Needs the matching blockrun-sol gateway change;
  until it ships, nothing changes.

### Changed — a failure after a payment never buys another model

- `fallbackModels`, and the fallback chain `smartChat()` /
  `smartChatCompletion()` route through, used to move on to the next model
  on any timeout, network error, 429 or 5xx, whether or not a payment had
  already been sent for the failed call. After an `exact` payment (Base or
  Solana) or a batch payment, that bought a second model while the first
  payment may already have been charged. Now every error from a chat call
  carries a retry disposition, and the chain is walked only for `'unpaid'`
  ones: the unpaid first request and its 402 challenge, or signing. Anything
  after the signed payment was sent (a timeout, abort or network error, any
  error status, a 2xx whose body cannot be read) is `'paid-or-in-doubt'` and
  propagates. An error without a disposition counts as `'paid-or-in-doubt'`.
- With an API key the request itself is billed, so only the account API's
  explicit 4xx answer (such as a 429) moves on; a 5xx, a timeout or a
  network error no longer does. This matches the account transport, which
  already never re-sends a POST after a 5xx.
- New export `retryDisposition(err)` returns `'unpaid'`,
  `'paid-or-in-doubt'` or `undefined`, for your own retry wrappers
  (type `RetryDisposition`). `BatchPaymentUnresolvedError` is always
  `'paid-or-in-doubt'`.
- Unchanged: a 429 or 5xx before any payment still falls back, the Base
  client's one retry of a 502/503 still re-sends the same signed payment
  (it can settle at most once), and the Solana stale-blockhash re-sign
  still happens inside the payment step.

### Changed — a Solana batch payment in doubt is raised, never paid again

Batch now separates what the gateway's answer to a sent payment proves into
charged, not charged, and in doubt, in one place, and a call in doubt is
never paid a second time.

- **Trust model.** The gateway's explicit answer to a payment's first send is
  proof that nothing was charged: a 402 or a recognised refusal
  (`batch_payer_not_allowed`, `batch_payer_not_admitted`,
  `batch_admission_paused`, `batch_server_signed_only`, `batch_unavailable`,
  `batch_channel_limit`, `PAYMENT_VERIFICATION_UNAVAILABLE`), with no receipt or a failed one with
  no transaction, or a 429 whose failed receipt proves nothing was broadcast
  (`batch_account_channel_capacity_exhausted`,
  `batch_channel_capacity_exhausted`, `batch_deposit_rate_limited`). The
  call then pays `exact`, or after such a 429 backs off and pays again with
  a new batch payment built from a fresh 402 (`exact` once `rateLimit` runs
  out). The refusal list is closed: an unknown `batch_*` code is no longer
  taken as "nothing charged".
- **A refused deposit is not forgotten.** The gateway settles a deposit
  inside verification and answers one it judged "did not land" (its funding
  transaction broadcast, then a confirmation or bookkeeping failure) with a
  plain 402 or `PAYMENT_VERIFICATION_UNAVAILABLE`, without a receipt. The
  call was charged nothing and pays `exact`, but the open or top-up stays
  journaled and its channel is re-read from finalized chain state
  (`deposit_refused`) before anything pays into the wallet again. Only the
  refusals the gateway gives before it starts a batch request
  (`batch_payer_not_allowed`, `batch_payer_not_admitted`,
  `batch_admission_paused`, `batch_server_signed_only`, `batch_unavailable`,
  `batch_channel_limit`) forget the deposit at once. `batch_channel_limit` is
  sol.blockrun.ai's 403 (since 2026-10-05) for a deposit that would open a
  second live channel for the payer; it is answered before verification, so
  the deposit was never broadcast.
- **A receipt the scheme did not record is re-read.** `@x402/svm` rolls a
  voucher whose cumulative is out of range, or whose commitment it cannot
  match, back to the confirmed state without throwing. A success receipt
  that did not advance the channel record is now treated as unreconciled:
  the call is served and booked, and the channel is re-read from the chain
  before the next payment (`receipt_unreconciled`). On a replay it does not
  end the doubt.
- **Everything else is in doubt** and throws `BatchPaymentUnresolvedError`:
  an exception after the payment was sent (timeout, abort, network error,
  whatever its `cause.code`); a 5xx or other error status without a
  recognised refusal; a receipt naming a transaction, saying
  `settlement_pending`, or saying it succeeded on an error status; a 429 with
  any receipt that does not prove nothing was broadcast. Before, a timeout or
  a bare 5xx after a batch payment surfaced as a raw error or an `APIError`.
- **Breaking for error handlers.** Any non-2xx after a batch payment (a
  deterministic 4xx such as a context-length error included) is now a
  `BatchPaymentUnresolvedError`, a `PaymentError` with no `statusCode`; the
  gateway's answer is its `cause` (an `APIError`). Code that checked
  `err instanceof APIError && err.statusCode` after a batch call must read
  `err.cause`. Match it by `err.name === 'BatchPaymentUnresolvedError'` or
  `retryDisposition(err) === 'paid-or-in-doubt'`: `instanceof` fails when the
  error comes from another loaded copy of the SDK (the CJS and ESM builds).
- **A 429 without a receipt** gets ONE byte-identical replay after its
  backoff (same request id, signed authorization and signed deposit
  transaction). Only a 2xx with a success receipt ends the doubt; any other
  answer to the replay (a 402 or `duplicate_settlement`, which mean the
  original reached the gateway, another 429, a 5xx, a timeout, a 2xx without
  a success receipt) raises. Before, it was replayed up to `maxAttempts - 1`
  times.
- **Nothing replaces a payment in doubt**: no new authorization, no new
  deposit, no `exact`, and no `fallbackModels` / `smartChat()` fallback
  model. The chain-proof rule that let an expired, absent channel open be
  rebuilt from a fresh 402 is gone, with every use of the 402's
  `lastValidBlockHeight`: a hostile 402 could name 0 and get a second open
  signed, and chain state never proves the gateway did not charge.
- `BatchPaymentUnresolvedError` (a `PaymentError`, retry disposition
  `'paid-or-in-doubt'`) carries `wallet`, `requestId`, `channelId`,
  `payloadKind` (`'open' | 'top-up' | 'authorization'`), `depositInDoubt`,
  `status`, `cause` (the gateway's answer as an `APIError`, or the transport
  error) and `reason`: `'replay_unresolved'`, `'ambiguous_rate_limit'`,
  `'no_response'`, `'duplicate_settlement'` or `'outcome_unknown'`. Each raise is an `unresolved`
  event, one stderr line, and counts in `getBatchStats().unresolved` /
  `unresolvedByReason`.
- Resolving a payment in doubt automatically needs gateway support (a
  receipt on every response to a paid request, and a request-status lookup
  that fences an unknown request id). Until then the SDK raises.

### Fixed — a 429 on a Solana batch payment backs off and retries

- A 429 from the gateway on a batch payment (channel open, top-up or
  authorization) raised `APIError`, so the call failed. Every later call then
  built and sent a fresh channel open, spending the account's deposit-attempt
  budget at the facilitator again. Now the call waits for `Retry-After`
  (seconds or an HTTP date; without one, about 1s, 2s, 4s with jitter) and
  tries again as above (a new payment when the 429 proves nothing was
  broadcast, the one replay when it has no receipt). While the wallet cools
  down, its other calls wait too instead of sending opens of their own.
- New `batch.rateLimit: { maxAttempts, maxWaitMs }` bounds it per call
  (defaults `3` batch payments sent, the first included, and `60000` ms of
  waiting; exported as `DEFAULT_BATCH_RATE_LIMIT`).
- A retried payment is rebuilt from a fresh 402 challenge (the original's
  blockhash and slot hints may be stale by then). That challenge is the
  request itself, sent unpaid: a 2xx answer is the call's result, with
  nothing paid (`recovered`, `served_unpaid_on_rechallenge`); any other
  answer, or none, is thrown with retry disposition `'unpaid'`.
- A `Retry-After` that is not finite (a long run of digits made the delay
  `Infinity`) or longer than a day is ignored, and the default backoff
  applies. Before, `Infinity` went into the wallet's shared cooldown and
  kept every later call on `exact` until the process restarted. The shared
  cooldown is also capped at `maxWaitMs`; a call that cannot wait out the
  header within its own budget still pays `exact` at once.

### Fixed — a deposit in doubt is settled from finalized chain state only

- Every channel read (the re-read of a record in doubt, and the settled
  amount that sizes a top-up under `maxDeposit`) is now at `finalized`
  commitment. A confirmed read could come from a fork that loses.
- While an open or top-up is in doubt, the wallet signs no batch payment at
  all, so no second deposit can land next to it; its calls pay `exact`
  (`channel_resync_pending`). The deposit has landed once the finalized
  channel holds it, and has provably never landed once the finalized chain
  is 300 blocks past a block height the SDK read itself after building the
  payment and a read at least that recent still does not show it. The old
  two-minute wall-clock window is gone: block height does not advance on a
  halted cluster. A finalized read that lags a confirmed top-up no longer
  shrinks the record.
- A deposit is expected exactly once. When an open or top-up got an error
  status with a valid success receipt, the scheme committed the deposit and
  the re-read then added it to the record a second time, so the finalized
  channel always looked short and batch and close stayed blocked until the
  300-block expiry. The re-read now uses the deposit computed before the
  payment was sent (the journaled value).
- If the chain shows a larger deposit than the record before a top-up, the
  call pays `exact` and the channel is re-read first (`deposit_unrecorded`),
  instead of sizing the top-up from the stale record.
- If that read shows the stored channel closing or closed, or not this
  wallet's for its operator and mint, no top-up is signed into it. Before,
  the check only skipped the settled-amount read, and the scheme signed a
  top-up against the stale record. The record is re-read at once
  (`channel_unusable`): a closed channel's record is dropped and the call
  goes on as with no channel (a fresh open when it fits), anything else
  keeps the record and pays `exact` (`channel_unreadable`).

### Fixed — crash safety for batch deposits

- With the file store, every open or top-up is journaled to
  `<wallet>.json.deposit-intents`, the store's full path plus a suffix, so
  two stores never share one (`/x/channels` and `/x/channels.json` did when
  the name was derived by stripping `.json`; intents an earlier build wrote
  under the old name are moved on start, only the wallet's own, and an old
  journal that cannot be read keeps batch off) (mode `0600`; the file and its directory
  fsynced where the platform allows) before it is sent, and removed once
  reconciled. After a crash, each intent left there is treated as a deposit
  in doubt: no deposit is signed for the wallet until the chain settles it,
  and the old payment is never re-sent nor its request paid again. A
  deposit that cannot be journaled is not sent (`deposit_journal_failed`,
  paid `exact`). Only a missing journal counts as empty: one that cannot be
  read or is not a well-formed version-1 journal (no `intents`, an unknown
  `version`, a malformed intent) keeps batch off for the wallet
  (`deposit_journal_unreadable`, paid `exact`), so an in-flight deposit is
  never dropped by reading a damaged file as empty.
- With `channelStore: false` crash recovery of a deposit in doubt is not
  available; the README says so.
- A charge is counted once when the scheme cannot save a reconciled
  receipt (say, the disk is full): the SDK's view of the channel kept the
  new cumulative even though the save failed, and the re-read then added
  that call's charge on top, persisting an inflated cumulative. The view is
  now updated only after the save succeeds.
- Recovering an intent never moves the saved cumulative charge backwards. If
  the process died, or the journal could not be cleared, after a deposit's
  receipt was reconciled and saved, the leftover intent still held the
  cumulative from before the deposit; the chain's settled amount can lag
  too, because vouchers are redeemed later. The re-read rewrote the record
  with that stale value, and every later voucher failed to reconcile. It now
  keeps the highest of the intent's, the saved record's and the settled
  amount.

### Fixed — two copies of the SDK in one process no longer steal each other's channel lock

- The CJS and ESM builds (or two installs of the package) loaded in one
  process had separate batch state but the same pid, so the second copy took
  the first copy's live channel-file lock for a stale one, removed it, and
  ran its own scheme over the same channel: both could open a channel or top
  it up from the same balance, past `maxDeposit` together. Batch wallet
  state and held locks now live in one process-wide registry shared by
  every copy; a random ownership token in a sidecar beside the lock
  (`<lock>.owner`) makes sure a release only removes the lock its own owner
  took; and a lock naming the current process that this SDK version did not
  take is not treated as stale, unless it was written before this process
  started (a container restarted under the same pid after a SIGKILL or an
  OOM kill, which never ran its exit hook, no longer keeps batch off until
  the lock is deleted by hand).
- Before every batch payment, the process checks that it still holds the
  lock it took (its pid, its token, and the very lock file it created). One
  that lost it (a racing takeover of a stale lock, or a 3.19.x copy loaded in
  the same process, which takes its own pid's lock for a stale one and
  re-creates it) pays `exact` (`channel_store_locked`) instead of paying into
  channels another owner may also be paying into. Running 3.19.x and this
  version in one process is not supported.
- A release removes the ownership sidecar before the lock, so it never
  deletes the sidecar of an owner that took the lock in between. On a
  filesystem without hard links (FAT/exFAT, many SMB shares) the lock is
  taken with an exclusive create, as 3.19.x did, instead of failing.
- A refusal to use batch that can clear (`channel_store_locked`,
  `deposit_journal_unreadable`, a store directory that could not be created)
  is no longer kept for the client's lifetime: the next call asks again.
- The lock file itself still holds only the bare pid, the format released
  versions write and read (`Number(raw.trim())`). A lock in any other format
  reads as `NaN` to them, so a process still on 3.19.x sharing the channel
  store (a rolling upgrade) would take a live lock for a stale one, remove
  it, and both could top up past `maxDeposit`.

### Changed — `closeBatchChannel()` waits for doubt to clear

- It now throws `BatchCloseDeferredError` and closes nothing while a batch
  call for the wallet is in flight (`reason: 'call_in_flight'`) or while any
  of its deposits is in doubt (`reason: 'deposit_in_doubt'`, with
  `channelIds`). Before, a close after a failed re-read refunded anyway, so
  a deposit that landed later could be stranded.
- A chat that was still waiting for its first, unpaid answer when a close
  completed pays `exact` (`closed_during_call`) instead of opening a new
  channel once its 402 arrives. The close could not see it: a call counted
  as in flight only once it had its 402.

### Fixed — Solana batch never opens a client-signed channel

- A gateway could offer a client-signed batch accept (`extra.voucherSigner`
  omitted or `"client"`), and `@x402/svm` would open that channel: when it was
  the only batch accept, or as its fallback when the server-signed accept
  named an untrusted operator. `closeBatchChannel()` closes only against a
  trusted server-signed accept, so that channel's escrow could not be
  refunded through the SDK. Client-signed batch accepts are now removed
  before the scheme sees the 402; a 402 whose only batch accepts are
  client-signed pays `exact` (`client_signed_not_supported`).
- A client-signed channel an earlier SDK version opened stays refundable:
  when the trusted server-signed accept has no stored record (or there is
  none), `closeBatchChannel()` closes the stored client-signed channel the
  challenge's client-signed accept names, through `@x402/svm`'s client-signed
  refund (a payer-signed voucher at its confirmed cumulative).

### Changed — `maxDeposit` caps the escrow at stake, not lifetime deposits

- `@x402/svm` checks a top-up against `maxDeposit - deposit`, where `deposit`
  is everything the channel ever took. Once a long-lived channel's deposits
  added up to `maxDeposit`, every top-up failed and the client paid `exact`
  forever while its channel stayed open. A top-up is now allowed while
  `(deposit - settled) + topUp <= maxDeposit`, with `settled` read from the
  channel account on-chain (at `finalized` commitment) just before the
  top-up. If that read fails, no top-up is signed: the call pays `exact`
  (`channel_resync_failed`) and the record is kept, because a record behind
  the chain (a deposit it never heard about landed) could size a top-up past
  `maxDeposit`.
- **Migration.** Lifetime deposits on a long-lived channel can now exceed
  `maxDeposit`. If you used it as a lifetime budget, size it as "the most I am
  willing to have at stake" instead, and track total spend with
  `getSpending()`.
- That read now runs the same `@x402/svm` channel-layout check as the
  re-read of a record in doubt. Before, a peer `@x402/svm` with a moved
  layout would have been decoded with stale offsets, so a wrong `deposit` or
  `settled` could size the top-up and widen `maxDeposit`. When the layout
  does not match, nothing is decoded: the call signs no deposit and pays
  `exact` (`channel_unreadable`), and the record is kept. The same goes for
  an account at the channel's address that cannot be read as a channel
  (another owner, short data, an unsupported encoding): before, that was
  taken for a failed read, and the top-up was signed anyway. A re-read that
  fails the check now reports `channel_unreadable` too (was
  `channel_resync_failed`).
- The trust bound is unchanged in kind: `maxDeposit` is the most the operator
  could claim beyond what has already been settled on-chain without a new
  payer-signed authorization.

### Docs — the batch deposit rule

- The README said the default deposit is 5x the call's ceiling. The scheme
  first uses the 402's `extra.minDeposit` when it covers the ceiling (the
  `@x402/svm` server defaults it to 3x the ceiling), else 5x the ceiling,
  never less than the call needs and never more than the room `maxDeposit`
  leaves.

### Fixed — Solana batch sends your RPC headers

- RPC requests that carry `rpcHeaders` (the scheme's, through the scoped
  `fetch` wrapper, and the SDK's own channel reads) never follow a redirect:
  `fetch` strips `authorization` on a cross-origin hop, not a custom header
  such as `x-api-key`. A `Request` passed to the wrapped `fetch` keeps its
  own headers.
- A re-read of a deposit in doubt never deletes or overwrites the record
  stored under its key when that record now names another channel (a stale
  intent outliving a closed channel whose key a new channel reuses), and
  closing a channel clears any intent left under its key.

- The batch scheme was built with `rpcUrl` only, so `rpcHeaders`,
  `SOLANA_RPC_HEADERS` and `SOLANA_RPC_API_KEY` never reached its RPC calls.
  An endpoint that needs header auth refused them, and every call silently
  paid `exact`. The scheme's RPC requests (mint, blockhash, slot, channel
  scan) and the SDK's own channel re-reads now carry the same headers as the
  `exact` path. `@x402/svm` takes no headers, so they are added by a wrapper
  around the global `fetch` that only touches requests to exactly that RPC URL
  made during a batch payment, and is installed only when headers are set.
- Clients of one wallet with different RPC headers count as different batch
  options, like a different `rpcUrl`.

### Fixed — Solana batch keeps a funded channel instead of forgetting it

- Any deposit or top-up without a clean receipt made the SDK delete its
  channel record, including a top-up the gateway refused on a healthy
  channel. The scheme then had to find the channel again with an on-chain
  program scan, which many RPCs refuse; when the scan came back empty it
  opened a second channel. A refused or rate-limited deposit charges nothing,
  so the record is now kept as it was confirmed.
- When the record really is in doubt (a deposit that got no answer or failed
  after it may have been funded, a receipt that is missing or was rebuilt
  without a voucher, or a pending deposit left by a process that died), the
  SDK re-reads that channel by its address before the next payment and
  rewrites the record from the chain: the on-chain deposit, and the higher of
  the confirmed cumulative charge and the on-chain settled amount. Crash
  recovery no longer deletes the record.
- Only an absent account (`value: null`) counts as "no channel". An account
  at the channel's address that cannot be read as this wallet's channel keeps
  the record and pays `exact` (`channel_unreadable`); it never leads to a new
  deposit.
- Until the re-read succeeds the call pays `exact` (`channel_resync_failed`),
  and a channel the chain does not show yet is pending until finality proves
  its deposit can no longer land (`channel_resync_pending`, see above), so
  nothing opens a second channel over a deposit that may still land. Each
  re-read emits a `resync` event and counts in `getBatchStats().resyncs`.
  `SolanaBatchEvent.type` gains `'resync'`.
- `channelStore: false` now keeps records in an in-memory store, so a
  repaired record survives the scheme being rebuilt.
- `closeBatchChannel()` throws while a chat call for the wallet is in flight,
  including one sleeping out a 429 before its retry or replay. Before, a
  close could refund the channel during that sleep, and the waking call then
  opened a new channel the caller believed was closed.
- `closeBatchChannel()` re-reads a record left in doubt (such as a pending
  deposit from a process that died) and loads the stored channel into the
  scheme before refunding. `@x402/svm`'s refund otherwise finds a channel it
  does not hold in memory only by an on-chain scan, so the escrow could not be
  recovered on an RPC that refuses scans until another paid call ran.
- `closeBatchChannel()` closes only the channel the gateway's refund
  challenge names (its trusted operator, receiver authorizer, fee payer,
  asset and receiver), and afterwards forgets only that channel's record.
  Before, it loaded every stored channel, and `@x402/svm`'s refund falls back
  to the first one in memory for the same receiver and asset, so during an
  operator-key rotation a close could target the other operator's channel or
  fail. A successful close also deleted every record, stranding the other
  channel's escrow on an RPC that refuses program scans.

### Added — batch-settlement fallbacks are never silent

- Every fallback, 429 backoff and recovery now logs one structured line to
  stderr each time (`[@blockrun/llm] batch-settlement event=... reason=...
  status=... errorReason=... retryAfterMs=... attempt=... wallet=... next=...`).
  Before, each fallback reason was logged once per process and some were not
  logged at all.
- `batch.onEvent` receives the same events as `SolanaBatchEvent` objects:
  `{ type: 'fallback' | 'backoff' | 'recovered' | 'resync' | 'unresolved',
  reason, status?, errorReason?, retryAfterMs?, attempt?, detail?, wallet, at }`.
- `SolanaLLMClient.getBatchStats()` returns the client's counters:
  `{ fallbacks, fallbacksByReason, backoffs, retries, recoveries, resyncs,
  unresolved, unresolvedByReason }`.

### Fixed — batch-settlement spend is the metered charge, not the ceiling

- `getSpending()` booked each batch call at its ceiling (the `max_tokens`
  quote). sol.blockrun.ai reports the metered charge in the receipt's
  `extra.chargedAmount` and leaves the top-level `amount` empty, so the
  ceiling fallback was what got recorded. The charge now comes from
  `extra.chargedAmount`, then from a non-empty top-level `amount` (a receipt
  the gateway rebuilt after confirming its commit). It is never taken from the
  ceiling. Accounting only: what the gateway charged was always correct.

## [3.19.1] - 2026-10-02

### Added — BlockRun's Solana batch operator key

- `BLOCKRUN_SOL_OPERATOR` exports BlockRun's production batch-settlement
  operator public key, `5YKPQUFjw5WQqhSUkEGKNNfYYVqnRRNbpYyL71qQ1vm3`. It is
  the same key in both channel roles: voucher signer and receiver authorizer.
  To opt in, pass `batch: { operators: [BLOCKRUN_SOL_OPERATOR] }`. Batch still
  needs that explicit opt-in: the SDK never trusts the operator a 402 names.

## [3.19.0] - 2026-10-02

### Added — Solana x402 batch-settlement (metered billing), opt-in

`SolanaLLMClient` takes a `batch` option. It pays chat completions through a
deposit-backed payment channel, using the official `@x402/svm` 2.28
`batch-settlement` client in server-signed (operator) mode, which
sol.blockrun.ai now serves on its LLM routes. Each call is charged what it
actually cost, at most its quoted ceiling, instead of the ceiling as one SPL
transfer.

- `batch.operators` (required) lists the operator public keys you trust. The
  SDK ships no default key. `batch.maxDeposit` (default `"$1"`) caps the total
  escrow, and with it the most an operator could claim.
- Fails open to `exact`, which charges only once:
  - the 402 has no batch accept, or names an untrusted operator;
  - the deposit would exceed the cap;
  - the gateway answers with a `batch_*` refusal, a 402, or
    `PAYMENT_VERIFICATION_UNAVAILABLE`, none of which charges;
  - a second call for the wallet arrives while one is in flight.

  A model error after a batch payment is raised, not re-paid.
- One channel per wallet. Clients of the same wallet in a process share it, and
  a pid lock gives one live process ownership of the channel file. Otherwise
  two owners could open two channels, or top up from stale balances past
  `maxDeposit`.
- Scope: `chat`, `chatCompletion`, `smartChat`, `smartChatCompletion`.
  `stream()` and media jobs stay on `exact`. Streamed responses carry no
  `PAYMENT-RESPONSE` receipt to reconcile the channel against.
- Channel state persists to `~/.blockrun/solana-batch/<wallet>.json` (0600).
  `channelStore: false` keeps it in memory and rediscovers the channel
  on-chain. A pending request left by a dead process is dropped on load, so
  it cannot wedge the channel.
- If a deposit (open or top-up) gets no clean receipt, the SDK forgets the
  saved channel and re-reads it from the chain. That deposit may have landed,
  and topping up from the stale figure could exceed `maxDeposit`.
- `closeBatchChannel()` closes the channel, refunds the unused escrow, and
  forgets the channel, so later calls open a new one instead of paying into
  the closed one.
- New optional peers: `@x402/core` and `@x402/svm` (~2.28.0), `@solana/kit`.
  They are loaded only when `batch` is set.

### Changed

- The Solana `exact` signer now skips `batch-settlement` accepts explicitly,
  so it never signs a transfer against a channel accept, whatever the 402's
  order.

## [3.18.0] - 2026-09-30

### Fixed — Solana settlement timing is per route, not per chain

3.17.1 said every Solana job settles at POST. That holds for **image** routes
only. Solana **video** verifies at POST and settles on the poll that sees
`completed`, like Base, so a failed video job is not charged (a stale blockhash
on that poll gets a fresh 402 to re-sign). No code change: `SolanaLLMClient`
has no video method, and its poll loop serves image routes, where
record-at-POST is correct. The comments and the 3.17.1 entry now say so.

### Added — Seedance reference media and output controls

- `VideoClient.generate()` takes `referenceVideos` and `referenceAudios`
  (1–3 http(s) clips each, Seedance 2.0 / Fast / Mini), which may be combined
  with `referenceImageUrls`. Seedance 2.5 accepts up to 30 reference images
  (2.0 stays at 9). Reference media is served by `api.blockrun.ai` only — it
  needs an account API key; the wallet gateways refuse it with a 400 before
  payment.
- New output controls on both `generate()` and `generateFromContent()`:
  `bitrateMode` (Seedance 2.x), `outputFormat` (2.5), `cameraFixed` (1.5-pro),
  `safetyIdentifier`, and `inputType`, which makes the gateway 400 instead of
  rendering a different mode than the one the caller meant.
- `VideoClip.last_frame_url` / `last_frame_backed_up` surface the final frame
  when `returnLastFrame` is set and the upstream returns one.

The client refuses a malformed reference request before the 402: clips outside
1–3, non-http(s) URLs, a `role` other than `"reference"`, reference clips mixed
with frame seeds, and reference audio without an image or video beside it.
`returnLastFrame: false` is now sent explicitly instead of being dropped.

## [3.17.1] - 2026-09-29

### Fixed — settlement timing on Solana

3.17.0's new poll loop recorded the cost when the job completed. Solana image
routes settle **at POST**, optimistically, because a signed transaction expires with its
blockhash (~60-90s) and a long render outlives it — so the charge has already
happened by the time the first poll runs. Recording it on completion dropped the
cost from session accounting whenever a paid job then failed or timed out. The
cost is now recorded at submit, where it is actually incurred, and the poll loop
only fetches the result.

This is the difference between the two chains and it is not cosmetic: on Base a
job that fails after submit is not charged; on Solana it is. (Images only —
Solana video settles on the completed poll; see [Unreleased].)

## [3.17.0] - 2026-09-29

### Fixed — Solana async jobs

`SolanaLLMClient` did not follow a 202 job to completion. A slow model answers
`202 { id, poll_url }` instead of the media, and the wallet path returned that
envelope as if it were the result: the caller got a job id where it expected an
image, and nothing ever settled. It now polls to completion.

The poll loop **re-signs on every poll**. A Solana payment is a transaction
pinned to a recent blockhash and expires in ~150 blocks (~60s), so the Base
pattern of replaying one EIP-3009 authorization cannot work here. The gateway
binds a job to the payer address rather than to the signature, which makes
re-signing legal, and it settles exactly once — on the poll that returns
`completed` — so signing per poll costs signatures, never money.

Reported by Anchorage Digital, who hit it moving from Base to Solana.

### Added

- `SolanaLLMClient.image(prompt, options)` — plain image generation on Solana.
  Only `imageEdit` existed before, so generating an image on `sol.blockrun.ai`
  meant hand-rolling the request.

### Docs

- `BlockrunClient.poll()` now states that it is EVM-only and why: `signFrom402`
  already refuses a `solana:` network, so the replay loop is unreachable on
  Solana rather than silently expiring mid-job.

All notable changes to @blockrun/llm will be documented in this file.

## [3.16.0] - 2026-09-16

### Added

- **Arc.** `LLMClient` pays on Circle's Arc when `apiUrl` is `https://arc.blockrun.ai/api`. The signed EIP-712 domain now follows the 402's `network`: until this release it was one constant — Base's USDC, "USD Coin" v2, chainId 8453, `0x8335…` — whatever the 402 said, so against arc.blockrun.ai (`eip155:5042`, USDC at `0x3600…`, domain name `USDC`) or testnet.blockrun.ai (Base Sepolia) every payment was a signature over the wrong domain: the facilitator recovered a different signer and answered 401 after the SDK had reported a payment.

  The 402 still never supplies the domain. It selects a network from the exported `EVM_NETWORKS` table (Base, Arc, Base Sepolia), and the SDK's own values for that network are signed — the rule the single constant enforced, that a hostile 402's `extra` cannot steer a signature onto another contract, holds. A 402 naming a network the table lacks is refused with the list of what is supported; a 402 whose `asset` is not that network's USDC is refused before anything is signed. `accepted.asset` and `accepted.extra` in the payload now describe the network actually signed. New exports: `EVM_NETWORKS`, `evmNetwork()`, `ARC_CHAIN_ID`, `USDC_ARC`.

## [3.15.1] - 2026-09-08

### Fixed

- **A sanitized error now says what happened — and whether money moved.** `sanitizeErrorResponse` kept only `error` and `code`, which reduced a BlockRun gateway 502 to `"Upstream provider error"` and dropped the field that carries the cause: `"Predexon 500: An unexpected error occurred (payment NOT charged)"`. A caller saw `API error after payment: 502` with no reason and no settlement status, while "after payment" asserted a charge the gateway had just said did not happen. Reported as blockrun-mcp#132, where the reporter's wallet balance was unchanged and the tool still described a post-payment failure.

  The gateway's `message` now survives as `detail` (when it differs from `error`), and `hint` survives as `hint`. Both are gateway-authored operator text — the same strings an unauthenticated caller already gets back — so surfacing them exposes nothing new. Everything else (`details`, `endpoint`, `status`, `method`, upstream payloads) stays dropped. Consumers that print `APIError.response` should read `detail` alongside `message`; `@blockrun/mcp` does from its next release.

## [3.15.0] - 2026-09-05

### Added

- **`SolanaLLMClient.stream()`** — streaming chat paid on Solana. Its absence was not a missing convenience: `SolanaLLMClient` had `chat`, `chatCompletion`, `search`, `exa` and the rest, but no way to consume a response as it arrived, so any caller built around streaming — every agent harness on this SDK — was Base-only whatever the docs said. `chatCompletion` buffers the whole answer, which is the wrong shape for an agent loop and for anything that shows tokens as they are produced.

  Same signature as `BlockrunClient.stream()`: `stream<T>(path, body?)`, yielding each `data:` frame already parsed as JSON and stopping at `[DONE]`. The x402 handshake completes before the first frame is handed out — 402, sign an SPL TransferChecked authorization locally, replay with `PAYMENT-SIGNATURE` — including the same verification-phase fresh-blockhash re-sign the non-streaming paths do. A settlement-phase rejection is still never re-signed, because it may already have moved USDC.

  A `200` on the first request is streamed as-is and settles nothing: that is the free tier, and it is also API-key mode, where the account is billed instead of a wallet. Verified against the live gateway — a free model streams unpaid, and `deepseek/deepseek-chat` completes the full 402 → sign → replay → SSE round trip and records $0.001.

  `stream: true` is the caller's to set. This method does not inject it: the gateway prices a streaming and a non-streaming request identically, and silently rewriting a caller's body is how you end up debugging a request you did not send.

- **`src/sse.ts`** — the SSE frame reader, now shared by both clients rather than copied. The `[DONE]` sentinel, the partial-line buffer across chunk boundaries, and skipping a malformed frame instead of aborting the stream are each behaviour a caller depends on, and a second copy would have drifted from the first.

### Changed

- **The Solana 402 signing block is written once instead of three times.** `handlePaymentAndRetry`, `handlePaymentAndRetryRaw` and `handleGetPaymentAndRetryRaw` each carried their own copy of "parse the payment requirements, check the network, sign the transfer" — identical but for which URL they claim as the resource. That is the code that signs a transfer of the caller's USDC, so three copies meant every fix to it had to be applied three times or quietly apply to two thirds of the paths. They now share `signPaymentFrom402()`, plus `assertPaid()` for the post-payment classification and `recordSettlement()` for the session total. No behaviour change; the existing suite covers it.

## [3.14.4] - 2026-09-05

### Fixed

- **A billed account POST could be replayed three times.** `ApiKeyAuth` retries only GET/HEAD, but the Anthropic SDK has its own retry layer above it, and in account mode `_x402Fetch` runs with `raiseErrors=false` — so a 429 or 5xx arrived as an ordinary response and the SDK re-sent the request. `maxRetries: 0` in account mode. Wallet mode keeps its retries, since its first POST is the unpaid 402 challenge.

- **Cancellation was ignored on two paths.** The transient-retry backoff was a bare `setTimeout`, so an aborted request still slept out its delay; and the Anthropic compat fetch built its init from its own controller, discarding the caller's signal entirely. Both propagate abort now, and a discarded response body is cancelled before the backoff rather than leaking the connection.

- **The published type declarations did not resolve for ordinary consumers.** `dist/index.d.ts` opens with `import * as _anthropic_ai_sdk from '@anthropic-ai/sdk'` while that package sat in `optionalDependencies`, so anyone running `npm install --omit=optional` got an SDK whose public types would not compile. This is the same failure class the router-core rule in CLAUDE.md exists to prevent. `@anthropic-ai/sdk` is now a regular dependency at the same version range; the Solana signing peers stay optional.

- **`new OpenAI({ walletKey: '', privateKey: '0xREAL' })` used the wrong credential.** A blank string is not nullish, so the blank alias shadowed the real key and the client fell back to `BASE_CHAIN_WALLET_KEY`. The first real key from either alias now wins, and a blank one is used only when that is all the caller passed — so the legacy empty-key convention and explicit key precedence both hold.

### Added

- **`npm run test:package`** packs the tarball, installs it into a throwaway consumer with `--omit=optional`, compiles the public types under `--strict`, and exercises the ESM and CJS account constructors. Wired into `ci.yml` (Node 22 leg) and into `publish.yml` immediately after `Verify package` — that step is `npm pack --dry-run`, which only proves the tarball builds and never installs it, which is exactly how 3.14.3 shipped with unresolvable declarations.

### Changed

- Video polling timeouts no longer claim "No payment was taken". That held for wallet settlement, which happens on the first completed poll, but not for an account debit; the message now points at account Activity or wallet receipts.
- The Solana concurrency test mocks the SDK's own `solana-deps` loader instead of `@solana/web3.js`, and asserts the guarantee the cache actually makes — a warm burst performs no additional RPC. The previous cold-burst bound was timing-dependent, because `getBlockhash` caches completed results with no in-flight coalescing.

## [3.14.3] - 2026-09-05

### Changed

- **Finishes the price removal 3.14.2 started.** That pass swept the tables and doc comments but missed prices living inside README code blocks — 14 Polymarket and Exa examples annotated with `($0.001/request)`, `($0.005/request — tier 2)` and the like — plus the FAQ's "Prices start at $0.0002 per request" and the integration-test cost estimate. Tier labels are kept, since a tier is a stable classification; the rates are gone. Audited: every remaining dollar figure in `README.md` is a `$0` free-tier statement, the "$5 covers thousands of requests" framing, wallet funding guidance, or a sample balance in example output.

## [3.14.2] - 2026-09-05

### Changed

- **Prices are no longer written down in this repo.** They change, and a number copied into a README or a TSDoc comment is wrong shortly after it lands — the image prices sitting in these docs were the pre-margin catalog values, which is not what anyone was ever charged. Removed 95 hardcoded prices from `README.md` (17 tables lost their price column) and 88 from doc comments across 13 source files. The source-comment ones mattered most: TSDoc ships into `dist/index.d.ts`, so 59 stale prices were reaching users on IDE hover.

  Live rates now come from one place: [blockrun.ai/models](https://blockrun.ai/models), or `client.listModels()` / `client.listImageModels()` at runtime, which return exactly what the gateway charges. Model tables keep their ids, context windows and capability notes — only the price columns are gone. `$0` free-tier statements stay, since those do not drift.

## [3.14.1] - 2026-09-05

### Fixed

- **`listImageModels()` reported `$0` for every image model, and had since 3.0.0.** The normaliser's fallback chain looked for `pricing.flat`, a field `/v1/models` has never sent; the gateway sends `pricing.per_image`. Both `LLMClient` and `ImageClient` carried the same chain, so every caller sizing an image budget off the SDK saw free. Verified live against `api.blockrun.ai`: `openai/gpt-image-1` is $0.021, `openai/gpt-image-2` $0.063, `google/nano-banana` $0.0525 — all three read `0` before this fix.

  The bug survived three years of tests because `buildImageModelsResponse()` hand-authored `pricePerImage` at the top level, which the chain matches first, so the nested branch was never exercised. The regression test now uses `buildGatewayImageModelsResponse()`, a verbatim row from the live catalog. Same failure shape as the 402 classifier in PR #33: a fixture that agrees with the SDK instead of with the server proves nothing.

## [3.14.0] - 2026-09-04

### Added

- **Account API keys — you can now use the SDK without a wallet.** Set `apiKey` (or `BLOCKRUN_API_KEY`) on any client and requests bill a BlockRun account at `https://api.blockrun.ai` instead of settling USDC on-chain. Register, mint a key and top up credits at https://user.blockrun.ai — [sign in](https://user.blockrun.ai), [API Keys](https://user.blockrun.ai/dashboard/keys), [Credits](https://user.blockrun.ai/dashboard/credits). Covers every client: `LLMClient`, `SolanaLLMClient`, `ImageClient`, `VideoClient`, `MusicClient`, `SpeechClient`, `VoiceClient`, `PhoneClient`, `PortraitClient`, `PriceClient`, `SearchClient`, `SurfClient`, `RpcClient`, `BlockrunClient`, plus the OpenAI and Anthropic compatibility wrappers. Wallet mode is unchanged.

- **`setupAgentClient()`** — one entry point that picks account billing when a key is configured, otherwise honours a saved `~/.blockrun/payment-chain` preference, keeps Base-only installs on Base, and puts new wallets on Solana. `setupAgentWallet()` / `setupAgentSolanaWallet()` keep their existing chain-specific behaviour.

- **`client.authMode`** reports `'api-key'` or `'wallet'`, and `APIError.retryAfter` carries the account gateway's `Retry-After`.

### Security

- Account credentials are pinned to the configured origin. `ApiKeyAuth.resolveUrl()` refuses a cross-origin, off-port, or credentialed URL — including a `poll_url` handed back by the gateway — so a redirected or attacker-influenced job URL can never receive the key. Requests are sent with `redirect: "error"`, caller-supplied `*payment*` and `x-api-key` headers are stripped, and the key is redacted out of error bodies.

- **An account error never falls back to spending from a wallet.** In account mode any non-2xx raises before the x402 signing path is reachable, so an invalid or exhausted key fails loudly instead of quietly draining a funded wallet. 401 and 402 responses carry a link to the key and credit pages.

### Changed

- Transient gateway failures (502/503/504/522/524) are retried twice on idempotent `GET`/`HEAD` requests only. A billed `POST` is never replayed — in account mode the first POST is the charged one, unlike the wallet path where it is the unpaid 402 challenge. `ApiKeyAuth.poll()` rides out a transient error and keeps polling to the deadline rather than abandoning a job the account has already paid for; 401/402/404 still fail immediately.
- Async image / video / music jobs and `BlockrunClient.poll()` follow `poll_url` from the first authenticated response in account mode — no 402 challenge and no second POST, so a job is never submitted twice.
- Wallet-only surfaces throw a clear error in account mode rather than inventing a wallet identity: `getWalletAddress()`, `getBalance()`, and `getSpending()` (account usage lives in the dashboard; `getSpending()` only ever tracked x402 settlements).
- `README.md`, `AGENTS.md`, `CLAUDE.md`, and the package description document both authentication modes and lead with the registration link. Solana is now listed ahead of Base as the recommended wallet chain.
- `cache` and `cost-log` tests run against a temporary `homedir()` instead of the developer's real `~/.blockrun` files.

## [3.13.6] - 2026-09-02

### Fixed

- **`eco` was routing every SIMPLE request to a model that no longer exists.** `nvidia/step-3.7-flash` was `ecoTiers.SIMPLE.primary` in the pinned engine, and NVIDIA published 410 Gone for it on 2026-08-30 along with three of the other four visible free models. Nothing looked broken because blockrun server-redirects retired free ids: calls kept returning answers, from a model the router had not named, while `result.model` reported an id absent from `/v1/models` and from the pricing page. Verified before the fix — `route('What is the capital of France?', { routingProfile: 'eco' })` returned `nvidia/step-3.7-flash`; after, `nvidia/nemotron-3.5-lightning`, with `nvidia/nemotron-3-nano-30b` as the free fallback rung.

  The fix is upstream and was already reviewed there: `@blockrun/router-core` re-pinned `5d91187` -> `814fd3b`, which carries `5ee7c23` ("retarget the eco free rungs"). All 38 model ids the routing config names are now present in the live catalog, so the README's V3.5 guarantee — every primary and every fallback rung is a model listed on `/v1/models` — holds again; it did not while this repo sat on the older pin.

- **`README.md` described the pinned engine as "Router v3.4"** in two places while `DEFAULT_ROUTING_CONFIG.version` reads `3.5`, and the routing-profile table still named `step-3.7-flash` as eco's SIMPLE primary.

- **`CLAUDE.md`'s source tree omitted `version.ts` and `solana-deps.ts`.**

## [3.13.5] - 2026-09-02

### Security

- **19 of the 20 advisories `pnpm audit` reported are gone.** Seventeen fell out with the toolchain bumps below — `eslint` 9.39.5, `typescript-eslint` 8.69.0 and `vitest` 3.2.7 pull fixed `brace-expansion`, `js-yaml`, `nanoid`, `postcss` and `vite` transitively. The other two needed overrides: `uuid@<11.1.1` (bounds check in v3/v5/v6, reached through `jayson` under `@solana/web3.js` v1) and `esbuild@<0.28.1` (arbitrary file read from the dev server on Windows, reached through `tsup` > `bundle-require`).

- **`bigint-buffer` (high, GHSA-3gc7-fjrx-p6mg) is left in place because no fixed version exists.** 1.1.5 is the latest release, `@solana/buffer-layout-utils@0.3.0` — also the latest — still requires `^1.1.5`, and the advisory's patched range is empty. It is reached only through `@solana/spl-token`, an **optional** peer dependency, so it enters a consumer's tree only if they opt into Solana support. Escaping it means moving off `@solana/web3.js` v1 to `@solana/kit`, which changes the Solana public surface and does not belong in a dependency patch. Note that the `pnpm.overrides` above bind this repo's own install tree; they are not inherited by consumers of the published package.

### Changed

- Dependency bumps: `viem` 2.49.0 -> 2.56.3 (the only runtime dependency here), `@solana/spl-token` peer range `^0.4.14` -> `^0.4.15`, and dev: `eslint` + `@eslint/js` 9.39.5, `typescript-eslint` 8.69.0, `vitest` 3.2.7, `@types/node` 20.19.43. Full CI green on all of them — lint, typecheck, 282 tests, build, and `dist/index.d.ts` still carries no `router-core` import.

## [3.13.4] - 2026-09-02

### Fixed

- **3.13.3 never reached npm, so this release is what actually ships the Solana stale-blockhash re-sign.** `v3.13.3` was tagged and pushed on 2026-08-26, but no GitHub Release was cut — and `publish.yml` triggers on `release: published`, not on a tag. npm therefore sat on 3.13.2 while `main`, the changelog and the tag all read 3.13.3, and every installed copy of the SDK still failed a funded Solana wallet with `Payment was rejected. Check your Solana USDC balance.` when a blockhash aged out mid-flight. See the 3.13.3 entry below for what that fix does; nothing about it changed here.

- **`AGENTS.md` documented the wrong Solana environment variable.** It named `BLOCKRUN_SOLANA_KEY`, while `src/solana-wallet.ts` reads `SOLANA_WALLET_KEY` — so an agent following the file it was written for would set a variable nothing reads and get "private key required".

### Changed

- **The README's model catalog is regenerated from the live `GET /v1/models`.** It had drifted past staleness into being wrong: the free tier listed five models that no longer exist and none of the seven that do; the tier is no longer NVIDIA-only (`cohere/north-mini-code` and `poolside/laguna-xs-2.1` are free), so "pin an `nvidia/*` id for guaranteed $0" was bad advice, not just an old name. Prices were wrong on the models that survived (`deepseek/deepseek-v4-pro` $0.435 -> $1.32 in, `google/gemini-3.5-flash` $3.00 -> $9.00 out, `deepseek/deepseek-reasoner` $0.20 -> $0.14). `anthropic/claude-opus-5` and `claude-sonnet-5` were absent from the Anthropic table even though opus-5 is the baseline the savings claim is measured against, and the GPT-5.6, Qwen, Z.ai GLM, Tencent and Xiaomi families were missing outright, as were `seedream-5-pro`, `nano-banana-2`, `sora-2`, the Seedance 2.x SKUs and `seed-audio-1.0`.

  Nothing failed while this rotted: the gateway redirects retired ids, so every example pinning `kimi-k2.5`, `grok-3-mini` or `claude-sonnet-4` kept returning 200 while naming a model no caller can select. The `br:` markers do not cover this — they sync counts and percentages, not the tables.

- **The "E2E Verified Models" table is removed rather than refreshed.** It asserted a Feb 2026 end-to-end run over models that have since left the catalog, and no job kept it honest. `client.listModels()` answers the same question from the live catalog.

- **Brand numbers re-synced to the published artifact**: 74 chat models (was 76), 98 visible (100), 259 router aliases (229), and the fallback counts moved with the Router Core V3.5 repin — 37 models with a fallback chain (48), 76 chain entries (89). `AGENTS.md`'s savings and free-model counts are now `br:` markers, so they stay current instead of rotting unnoticed.

- **`scripts/sync-brand-numbers.mjs` re-vendored from `BlockRunAI/blockrun`** (#34). Markers inside fenced blocks can now opt in with `@live` and any that silently disagree with the artifact are reported; fence offsets are recomputed per marker (a badge expands 2 characters into ~150 and shifted every later fence test); an unterminated fence runs to EOF instead of un-fencing the tail; and the walk is filtered through `git ls-files`, which the header always claimed but never implemented.

## [3.13.3] - 2026-08-26

### Fixed

- **Solana payments now recover from an expired blockhash instead of failing the call.** A Solana payment is pinned to a blockhash valid for ~150 slots (~60s). When one aged out mid-flight the caller got a flat `Payment was rejected. Check your Solana USDC balance.` — wrong advice for a funded wallet, and a dead end for an agent that only had to re-sign. `SolanaLLMClient` now makes at most two bounded re-sign attempts (500ms, 2000ms backoff) across the chat, raw POST and raw GET payment paths.

  Retries are deliberately narrow. A re-sign fires only on an explicitly verification-phase stale signal; settlement failures, phase-ambiguous 402s, insufficient funds, malformed bodies and bare simulation failures all stay terminal. Verification runs strictly before settlement on the gateway, so a caller that sees the retryable signal has provably had no transaction broadcast and cannot be double-charged.

  Requires the gateway change in `BlockRunAI/blockrun@7e26ea1`, which gives payment-verification 402s a machine-readable `code` (`PAYMENT_BLOCKHASH_STALE`). Before it, no gateway response carried any field this classifier could match, on any endpoint.

- **The re-sign was reusing the same expired blockhash**, which made it incapable of succeeding. `createSolanaPaymentPayload` read the client blockhash cache with `forceRefresh: false`, and the 10s TTL outlives the 2.5s retry window — so a re-sign was handed back the hash the facilitator had just rejected. The fee-nonce duplicate guard then nudged the priority fee, so the transaction bytes differed while staying pinned to the dead blockhash: the retry looked productive and failed identically. New `forceFreshBlockhash` option on `CreateSolanaPaymentOptions`, set only on a re-sign, so the first attempt keeps the cached fast path.

## [3.13.2] - 2026-08-16

### Changed

- **`@blockrun/router-core` pinned forward to `18bf4ab`** (was `d430804`). Upstream retired `free/deepseek-v4-flash` from the eco SIMPLE fallback chain after NVIDIA EOL'd it (HTTP 410, 2026-08-12), alongside `seed-oss-36b` which went the same way on 2026-08-03. `free/gpt-oss-120b` and `-20b` already headed that chain, so the rungs are dropped rather than retargeted and eco routing is unchanged for every request that was already being served. Before this, an eco SIMPLE request that fell past the two gpt-oss entries walked into a dead model and burned a hop.

  This is also the commit the Python SDK's Router Core port tracks (`blockrun-llm` 1.11.0), so both SDKs and the gateway now route from the same configuration. Verified: 24 request shapes (chat, reasoning, MCQ, math, code edit, tool/code agent, terminal, retail, airline, web research, long context, vision, structured output, and the eco/premium profiles) produce identical model, tier, task type and full candidate chain across both SDKs against the live catalog.

### Fixed

- **`VERSION` was left at 3.13.0 when 3.13.1 shipped**, and 3.13.1 was never recorded in this changelog — so `main` has been failing the version-consistency guard since 2026-08-12. The release workflow publishes on a GitHub Release and does not run the test suite, so the red was only visible on the push-triggered CI run, after the fact. Both files are corrected here; the 3.13.1 entry below is written retroactively.

## [3.13.1] - 2026-08-12

### Changed

- Docs-only patch: the README's free-tier section was refreshed after NVIDIA EOL'd `deepseek-v4-flash` (HTTP 410, 2026-08-12) and the brand markers were re-synced to the live catalog (70 chat / 93 total / 5 free). No runtime change — recorded here after the fact, see the note in 3.13.2.

## [3.13.0] - 2026-08-11

### Changed

- **Wallet resolution now comes from `@blockrun/core`, so every BlockRun product reads the same wallet by construction.** `scanWallets`, `listDiscoveredWallets`, `importWallet`, `loadWallet`, `getOrCreateWallet`, and `getWalletAddress` delegate to the shared kernel instead of re-implementing the canonical order (`env → ~/.blockrun/.session → legacy wallet.key`) in this package. That duplication is what let the two drift: this SDK fixed provider-wallet takeover in 3.7.1 (#14) while core kept resolving provider `wallet.json` files first until `@blockrun/core@0.1.0`, so the `blockrun` CLI signed x402 payments with whatever key a planted `~/.<app>/wallet.json` supplied. Public signatures are unchanged and all ten canonical-selection regression tests pass against the delegated implementation — including the ones proving a discovered wallet is never adopted automatically and that a file cannot claim an address it holds no key for. `src/wallet.ts` drops 128 lines of duplicated logic.
- **`BLOCKRUN_HOME` now overrides the wallet directory.** Path resolution comes from core, which supports this for test isolation and power users. Previously this module always used the OS home directory. Unset, behaviour is identical.

### Notes

- `@blockrun/core` is **bundled into the SDK at build time** (devDependency + tsup `noExternal`), not installed by consumers. Two reasons, both from the pre-merge review: core publishes ESM-only, so keeping it external made the CJS entry (`require('@blockrun/llm')`) throw `ERR_PACKAGE_PATH_NOT_EXPORTED` at load for every CommonJS consumer (reproduced; invisible to the all-ESM CI); and bundling freezes the reviewed kernel bytes into `dist`, so a compromised or regressed core patch release cannot reach users through a floating `^0.1.0` range. Core `>=0.1.0` remains the source floor — earlier versions carry the provider-takeover defect described above.
- **Wallet paths are resolved per call, never snapshotted at import** — also from the review: core re-reads `BLOCKRUN_HOME` on every resolution, and a load-time snapshot in this package let the read path (core) and write path (`saveWallet`) disagree once `BLOCKRUN_HOME` changed after import (e.g. `dotenv.config()` after the SDK import). In that state `getOrCreateWallet()` minted a fresh key and wrote it over the user's real, possibly funded `~/.blockrun/.session` — with no backup. Reproduced, fixed, and pinned by a regression test. The exported `WALLET_FILE_PATH`/`WALLET_DIR_PATH` constants remain import-time snapshots for API compatibility and are documented as such.
- `scanWallets()` semantics tightened by the delegation (documented): the returned address is now **derived from the discovered key** — the file's own `address` field is ignored, files without one are discoverable, and entries whose key does not parse are dropped. Keys stored without a `0x` prefix now resolve (core's `normalize`), matching the 3.9.0 key-format compatibility work.
- `BLOCKRUN_HOME` is documented as security-sensitive: it redirects where the signing key is read from and written to, equivalent in power to `BLOCKRUN_WALLET_KEY`.
- The security properties that moved into core are now pinned by tests on this side: env-beats-file precedence, `.session`-before-legacy ordering, derived-address adoption, backup-on-replace, no-backup on re-adopting the active wallet, and the post-import `BLOCKRUN_HOME` split-brain regression.
- Solana wallet resolution is still SDK-local — core has no Solana key store yet — and does not honor `BLOCKRUN_HOME`.

## [3.12.0] - 2026-08-10

### Added — Router Core V3 is bundled into both chain clients (PR #25, reviewed and hardened)

The routing engine moves from an optional peer dependency into the SDK itself. Base work by @KillerQueen-Z (#25); merged after a seven-pass review (4 specialists + Claude/Codex adversarial + Codex structured) with the fixes below.

- **The SDK bundles the product-neutral [`@blockrun/router-core`](https://github.com/BlockRunAI/router-core) V3 runtime**, pinned to a reviewed immutable commit and inlined into both the shipped JS and the declarations. `@blockrun/clawrouter` is no longer a peer dependency (optional or otherwise); users install nothing to route.
- **`blockrun/auto`, `blockrun/eco`, and `blockrun/premium`** are accepted as model ids by `chat()`, `chatCompletion()`, and `chatCompletionStream()` on `LLMClient`, `SolanaLLMClient`, and the OpenAI-compat layer — resolved locally before the first x402 quote, no extra inference call. The Anthropic-compat layer proxies `/v1/messages` raw and does **not** resolve them; pass a concrete model id there.
- **`smartChatCompletion(messages, options)`** routes a full OpenAI-compatible agent/tool conversation and returns the complete response with the local decision attached (`response.routing`). **`route(prompt, options)`** inspects a decision without making or paying for a model call.
- **Solana reaches routing parity**: same portfolio strategy, catalog filtering, transient fallback walk (now with per-hop stderr logging, matching Base), and pricing cache.
- Flat-billed models now route on their real `flatPrice` via router-core's `calculateModelCost` instead of a synthesized per-token rate.
- `getBalance()` uses the valid PublicNode Base RPC hostname, honors `BASE_RPC_URL`, and fails over on malformed RPC responses instead of silently returning 0.

### Fixed — review findings applied before merge

- **eco stays $0.** The PR's strict catalog filter dropped the router's `free/*` candidates (a proxy namespace — the gateway's ids are `nvidia/*`), silently converting eco into a paid profile. v3.11.0's mapping is restored inside the bundled adapter: `free/<m>` resolves to the catalog-listed `nvidia/<m>`, proxy-only ids are dropped, and ids withheld from `/v1/models` but gateway-callable (e.g. `moonshot/kimi-k2.7`, premium's SIMPLE pick) are kept — the ranking is trusted, exactly as the v3.11.0 fix established. Verified live: eco answers from `nvidia/deepseek-v4-flash` at $0.
- **429 stays transient on both chains.** `isTransientError` (now a single shared implementation in `router-adapter.ts`) walks the fallback chain on 429 alongside timeouts, network failures, and 5xx — the Solana client shipped without it and a naive conflict resolution would have dropped it from Base.
- **Capacity checks see the whole conversation.** `smartChatCompletion()` routed a full agent transcript on the size of its last user message, so a 200k-token conversation could select a small-context model and die on a non-transient 400. The adapter now estimates against the full transcript (and detects image parts → `hasVision`) and filters candidates through router-core's capacity check; models unknown to the capability snapshot get the benefit of the doubt.
- **Empty `candidates` arrays fall back to the tier chain** instead of throwing (`?.length` semantics restored, with the guard test back in the suite); when nothing survives resolution, the router's own pick is called as-is so the gateway's real error surfaces.
- **Free models report $0 metadata.** The x402 payment floor (Base $0.002 / Solana $0.001, now named constants) no longer inflates `costEstimate` for catalog-$0 models — free calls settle without a payment and report `savings: 1`.
- **Caller-supplied `fallbackModels` wins over the routed chain** on every smart/alias path instead of being silently discarded.
- **Catalog robustness:** rows marked `available: false` are excluded from routing, and malformed price fields are clamped (previously `Number("abc")` → NaN could silently poison scoring and cost metadata).

### Docs — README rebuilt to flagship-repo standard

Centered hero (tagline: "Cut your LLM bill by 88%. One line of TypeScript."), full badge wall (npm version/downloads, CI, license, Node, TypeScript, Base/Solana/x402/Telegram), a quick-links row, a "Why This SDK" feature grid, a "How It Compares" table vs OpenAI SDK / OpenRouter / LiteLLM, a mermaid routing-flow diagram in the Smart Routing section, and a star CTA footer. Onboarding order fixed: Install → Quick Start → Try It Free → Smart Routing now flow uninterrupted — the `BlockrunClient` deep-dive and payment mechanics moved below the selling points, and the Solana peer-dependency rationale and chain matrix collapsed into `<details>`.

### Docs — the router's savings lead the README

The router is the product's main selling point, but the README's opening pitch mentioned "smart routing" as the sixth feature in a list and the Quick Start's first line taught pinning `openai/gpt-4o` by hand. Repositioned: the headline now opens with "cuts your LLM bill by up to 88%", a hero demo right under the badges shows a real routed request with its measured 96% saving (taken verbatim from the v3.11.0 E2E run), Quick Start leads with `smartChat()`, and the FAQ / AGENTS.md pitches follow suit. All numbers marker-managed.

### Docs — retire the `routingProfile: 'free'` claim, refresh the free-model catalog

- README (three places) and AGENTS.md advertised `routingProfile: 'free'`, but `SmartChatOptions.routingProfile` has only ever accepted `'eco' | 'auto' | 'premium'` — the examples did not even typecheck, and `route()` treats an unknown profile as `auto`, silently routing to **paid** models. The docs now teach the two paths that actually exist: pin a `nvidia/*` model for guaranteed $0, or use `eco`, whose portfolio ranks the free NVIDIA tier first (verified live in the v3.11.0 E2E run: `nvidia/deepseek-v4-flash`, $0, 100% reported savings). Each spot also states explicitly that `/model free` belongs to ClawRouter's proxy, not to this SDK's router options.
- The free-model table was a 2026-06-07 snapshot listing three retired models (`llama-4-maverick`, `qwen3-coder-480b`, `mistral-small-4-119b`); it now mirrors the live `/v1/models` catalog (6 visible + the hidden gpt-oss pair), and the stale hand-written counts (README "7", AGENTS.md "9") follow the marker-managed 6.

## [3.11.0] - 2026-08-10

### Changed — smartChat() synced to ClawRouter's Router v3.4 portfolio strategy

ClawRouter v0.12.242 made the deterministic portfolio router the Auto default and moved the routing engine into `BlockRunAI/router-core`. This release syncs the SDK to that surface:

- **`RoutingDecision` carries the portfolio metadata.** `method` gains the `"portfolio"` value (it was typed `"rules" | "llm"`, so the value every default route now actually returns was unrepresentable), and the decision exposes `candidates` (the ordered, capability-eligible portfolio — first entry is the selected model), `taskType`, `routerVersion`, `candidateScores`, and `tierConfigs`. New exported types: `RoutingTaskType`, `RoutingTierConfig`.
- **The fallback chain follows the portfolio ranking.** `smartChat()` now builds `routing.fallbacks` from `decision.candidates` when present, so transient-error failover walks the same capability-filtered order the router chose, instead of the static tier chain. Rules-mode decisions (`routing.strategy = "rules"`) and older routers still fall back to `getFallbackChain()` over the tier configs. The primary is excluded, as before.

### Fixed — two failures found by live end-to-end testing against the gateway

- **`eco` was un-callable: ClawRouter's `free/*` ids drew a hard 400 from the gateway.** The eco/free portfolios rank ClawRouter's free tier first, but `free/<model>` is a namespace resolved by ClawRouter's own proxy — the gateway's ids are `nvidia/<model>`, and 400 is not a transient error, so the fallback chain never engaged and `smartChat(..., { routingProfile: 'eco' })` simply failed. The SDK now maps `free/*` to the catalog-listed `nvidia/*` id (dropping proxy-only ids like the withheld gpt-oss pair, which exist only behind ClawRouter's proxy), and calls the first gateway-callable entry in the ranking. Verified live: eco now answers from `nvidia/deepseek-v4-flash` at $0 with 100% reported savings. Ids withheld from `/v1/models` but served by direct id (e.g. `moonshot/kimi-k2.7`, premium's SIMPLE pick) are deliberately **not** filtered — the router priced them from its own snapshot, and skipping them would silently swap the model the router chose.
- **429 joins the transient-error set.** A saturated upstream (free tier especially) returned 429 and the SDK gave up even with a populated fallback chain — but the next model in the chain is a different upstream, which is exactly what a rate limit calls for. `chat()` / `chatCompletion()` now walk the chain on 429 alongside timeouts, network failures, and 502/503/504/522/524.
- **Routing types come from `@blockrun/router-core` itself, pinned to the commit ClawRouter ships.** Since v0.12.242 ClawRouter's published `dist/index.d.ts` re-exports its routing types from `@blockrun/router-core` — a package that is inlined into its bundle at build time, absent from npm and from consumer trees — so `typeof import("@blockrun/clawrouter")` resolves to `any` (this SDK's own `tsc --noEmit` failed with TS7006 against 0.12.244). The SDK now adds router-core as a devDependency pinned to the **same immutable commit** (`6a790eb`) ClawRouter's published build inlines, derives `RoutingDecision` / `RoutingTier` / `RoutingTaskType` / `RoutingTierConfig` and the `route` / `DEFAULT_ROUTING_CONFIG` / `getFallbackChain` signatures from it, and has tsup's DTS bundling inline those declarations into the shipped `.d.ts` (`dts.resolve` in the new `tsup.config.ts` — the CLI flags moved there; `--dts` alone leaves an unresolvable `import from '@blockrun/router-core'` at the top of the artifact, reproducing clawrouter's exact gap). Verified from a consumer's seat: the packed tarball installed into a clean project with neither router-core nor clawrouter typechecks with `skipLibCheck: false`, and the `method` union is closed — no `any` leakage. Types now provably cannot drift from the routing runtime.
- **Optional peer floor: `@blockrun/clawrouter` `^0.12.222` → `^0.12.242`.** Below 0.12.242 there are no `candidates` (functionally fine — the tier-chain path covers it), but 0.12.241/0.12.242 also removed retired free models from the fallback chains that the gateway server-redirects — routes that silently defeat `/exclude`. The floor keeps consumers off those chains.

### Docs

- README's routing sections describe the portfolio strategy (hard capability filters, ranked candidates, rules rollback) instead of the retired "14-dimension rule-based classifier" prose, and the stale 87% savings examples follow the published 88% number.
- The router finally has real documentation. README: `smartChat()`'s requirement on the optional `@blockrun/clawrouter` peer is stated where the feature is taught (it was documented nowhere — the FAQ even called the router "built-in"), plus a full `RoutingDecision` field reference and a note that the routing types ship inlined (no install needed to typecheck). CONTRIBUTING: the two-package bump procedure — re-pin the router-core tarball to the commit the new ClawRouter pins, then prove `dist/index.d.ts` kept zero router-core references. CLAUDE.md / AGENTS.md: the smartChat architecture (lazy load, portfolio candidates → fallback chain, derived types) for humans and agents working on the repo.
- README's routing section brought up to ClawRouter's own README standard: the defensible savings claim (88% auto / 98% eco vs pinning Claude Opus 5, priced against the published [`savings-mix.json`](https://github.com/BlockRunAI/blockrun/blob/main/src/brand/savings-mix.json) — not an "up to" figure), a per-profile savings column, the tier × profile primary-model table with live prices (and the `†` withheld-from-`/v1/models` footnote), and a Going Deeper link block into ClawRouter's routing docs. The eco savings number is marker-managed (`br:savings.ecoVsBaselinePct`), so the brand bot keeps it fresh.

## [3.10.0] - 2026-08-08

### Changed — the Solana packages are optional PEER dependencies now

`@solana/web3.js` and `@solana/spl-token` move from `optionalDependencies` to `peerDependencies` + `peerDependenciesMeta.optional`. npm installs optional dependencies automatically; it does not install optional peers. That is the whole point.

**Why:** `@solana/spl-token` pulls `@solana/buffer-layout-utils` → `bigint-buffer`, whose native `toBigIntLE()` carries an unpatched buffer overflow ([GHSA-3gc7-fjrx-p6mg](https://github.com/advisories/GHSA-3gc7-fjrx-p6mg)). There is no fixed release anywhere: 1.1.5 is the last publish, from 2019, and `@trufflesuite/bigint-buffer@1.1.10` ships **byte-identical** `src/bigint-buffer.c` — the fork exists for prebuild reasons, not security, so overriding onto it would launder the advisory without fixing anything.

As an optional *dependency* it reached the lockfile of every consumer, including projects that only ever pay on Base and never touch a Solana code path. As an optional *peer* it reaches only the projects that ask for it. Verified by installing the packed tarball into a clean project: **3.9.0 pulls `bigint-buffer`; 3.10.0 pulls neither it nor `@solana/spl-token`.**

**Migration — if you make Solana payments, install the two packages explicitly:**

```bash
npm install @solana/web3.js @solana/spl-token
```

Base/EVM-only consumers do nothing and get a smaller tree. This mirrors what 3.6.0 already did to `@blockrun/clawrouter` for the same reason.

- New `src/solana-deps.ts` wraps the three lazy `await import()` sites. A missing peer now throws an error naming the package, the exact install command, and why it is not automatic, instead of a bare `ERR_MODULE_NOT_FOUND` surfacing from inside a payment call.
- `@anthropic-ai/sdk` deliberately stays an `optionalDependency`: `anthropic-compat.ts` uses it in **type** positions (`import('@anthropic-ai/sdk').default`), so consumers without it installed would fail to typecheck the shipped `.d.ts`. The Solana packages have no such type exposure.

## [3.9.0] - 2026-07-28

### Added

- **`solanaKeyToBytes` accepts the key formats users actually have on disk.** A Solana private key arrives in one of three encodings depending on where it came from: bs58 (what this SDK writes), the JSON byte array the Solana CLI writes to `~/.config/solana/id.json`, and raw hex from various exporters. Only the first was accepted; the other two died at startup with `Invalid Solana private key: Non-base58 character` — seen in the field when a user's `.solana-session` held a CLI-format key. All three now decode: JSON byte arrays (64 values) and 64-byte hex (with or without `0x`) are converted in place. The length gate makes this unambiguous — a bs58-encoded 64-byte key is 86-88 characters, so 64/128-character hex strings and `[`-prefixed arrays can't collide with valid bs58 input.

### Changed

- **An invalid Solana key now says where it was loaded from and what it appears to be.** The old error — `Invalid Solana private key: Non-base58 character`, thrown deep in `solanaKeyToBytes` — left the user to guess which of the SDK's key sources held the bad value. `getOrCreateSolanaWallet` failures now name the source (`the SOLANA_WALLET_KEY environment variable` or the `~/.blockrun/.solana-session` path). A 32-byte hex key is called out as the EVM (Base) wallet format rather than rejected as a character-set error, and unrecognized input gets the list of accepted formats.

## [3.8.4] - 2026-07-27

### Changed

- **Solana payments no longer make two RPC round-trips before they can sign.** `getMint` and `getLatestBlockhash` sat on the critical path of every payment, measured at ~107ms each against `sol.blockrun.ai` — ~212ms of the ~286ms median gap between the 402 landing and the paid retry going out, against 2ms for the Base equivalent. `getMint` is gone entirely: SPL Token fixes `decimals` in `InitializeMint` and ships no instruction to change it, this path only ever transfers USDC, and the module already exported `SOLANA_USDC_DECIMALS = 6` — so the call was fetching a constant over the network. `getLatestBlockhash` is cached for 10s; a blockhash is valid ~150 slots (~60s) and the default RPC already caches the method 30s server-side, so the worst case lands around 40s and leaves ~20s of settlement margin. Measured over 24 real payments per run on the live gateway: the Solana sign gap drops from a 286ms median to 7ms, and end-to-end from 1686ms to 1412ms on `openai/chat-latest` and 1532ms to 1143ms on `anthropic/claude-haiku-4.5`.

### Fixed

- **Two same-priced payments in a row no longer collide.** Reusing a blockhash exposes a hazard that fetching a fresh one per payment mostly hid: two payments sharing a blockhash with identical economics compile to a byte-identical message, and ed25519 is deterministic, so both carry the same signature and Solana rejects the second as already-processed. Two same-priced calls in a row is an ordinary agent pattern. Each cached blockhash now tracks the transactions already signed against it, and a collision is resolved by nudging the priority fee until the message is distinct — no network round-trip. One step is +1 microLamport/CU over 8000 CU = 0.008 lamports, `feePayer` is the facilitator, and the top of the range sits three orders of magnitude under the facilitator's 50,000 microLamport/CU ceiling, so it is not the user's cost and it cannot trip verification. This hazard predates blockhash caching: the RPC's own 30s server-side cache already handed the same blockhash to consecutive calls, so same-priced payments inside that window could already collide. They no longer can.
- **Two RPC endpoints serving the same blockhash no longer produce the same transaction twice.** The record of what had already been signed was filed per endpoint, but Solana never sees which URL served a blockhash — a transaction's identity is its blockhash plus its economics. A client with a fallback RPC configured could therefore send a payment through the primary and the byte-identical payment through the fallback, and the second was rejected as already-processed. The record is now keyed by blockhash and shared across endpoints. Endpoints keep their own blockhash and TTL, which they genuinely need. Both maps are bounded to a window of 8 recent entries, oldest dropped first so the one in use is never the one pruned: a blockhash expires in ~60s, so an older record cannot describe a transaction that could still land, and a caller that builds a fresh URL per request no longer leaves a dead entry behind forever.
- **Payments fired concurrently no longer collide.** Eight simultaneous same-priced payments produced only two or three distinct transactions; the rest were byte-identical duplicates that Solana rejects as already-processed. A burst is all inside `getLatestBlockhash` at the same moment, so every call reads the blockhash cache before any of them has written to it. The cache lookup was read into a local before that wait and still trusted after it, so each call missed what its siblings had stored, created its own entry with an empty record of issued transactions, and rebuilt the same bytes. The lookup now re-reads after the wait, and a burst converges on one entry: eight concurrent payments give eight distinct transactions, with the blockhash still fetched once for the burst rather than once per payment.
- **The blockhash cache is keyed per RPC URL and fails loudly when it cannot produce a distinct transaction.** A single cache slot meant a client alternating between a primary and a fallback endpoint evicted the entry on every call and discarded the record of what had already been signed — disabling the duplicate guard exactly when two endpoints fronting one cluster can return the same blockhash. Separately, once the 65-value fee-nonce range was spent on one blockhash, the fallback fetched a fresh one and rebuilt at the default price; but a forced refresh can legitimately return the *same* blockhash, and rebuilding there reproduced the first transaction byte for byte and re-emitted it as a silent duplicate — and stayed stuck that way until the blockhash rotated. The nonce search now re-runs against the refreshed entry, and a genuinely exhausted range throws instead of emitting a transaction already known to be a duplicate.

## [3.8.3] - 2026-07-21

### Removed

- **`MAX_TOKENS_SANITY_LIMIT` is gone, and `maxTokens` no longer has a client-side ceiling.** Verified against the gateway's route handler: `max_tokens` is `z.number().int().min(1).optional()` with deliberately no upper bound, and every request is clamped with `min(requested, model.maxOutput, contextHeadroom)` before being quoted on a fraction of the clamped value. `1e9` and `1_000_000` therefore produce an identical quote. A ceiling in the SDK could only ever reject a request the gateway would have accepted and priced correctly, so it is removed rather than re-tuned. If you imported the constant, drop it — there is no replacement, because there is no client-side limit to read.

### Fixed

- **The 3.8.1 ceiling was justified by a claim that was never checked.** Its comment said the bound stopped a stray `1e9` from "becoming a payment quote". It does not: the gateway clamps first, so the oversized value never reaches pricing. That claim was asserted in the source without being verified against the route handler — the same failure as the old `"maxTokens too large (maximum: 100000)"` message, which was mistaken for an upstream model ceiling and recorded as one downstream. `validateMaxTokens` now mirrors the gateway's schema exactly: integer, at least 1, no ceiling.

## [3.8.2] - 2026-07-21

### Fixed

- **The SDK now reports its real version to the gateway.** `User-Agent` was built from a version constant hardcoded separately in each client, and both had rotted: `client.ts` sent `blockrun-ts/1.5.0` and `solana-client.ts` sent `blockrun-ts/0.3.0` while the package was on 3.8.1. Every request identified itself as a release that had not shipped in months, so server-side logs could not attribute traffic to a version that existed. Both clients now read `SDK_VERSION` from `src/version.ts`, and `test/unit/version-consistency.test.ts` fails the build if it drifts from `package.json` or if a client re-declares its own copy.

## [3.8.1] - 2026-07-21

### Fixed

- **`maxTokens` no longer capped below what models actually serve.** The client-side guard rejected anything above `100000`. Probed against the live gateway on 2026-07-21: 19 models advertise a higher ceiling and all 19 accepted it, including `zai/glm-5.2` at 262144 and the whole 128000 class. The bound is now `MAX_TOKENS_SANITY_LIMIT = 1_000_000` — a typo guard, deliberately set far above any real model so it can never be the binding constraint again.
- **The guard is now actually applied.** `validateMaxTokens` had no call sites: no client invoked it, so the old bound never blocked a real request and only affected callers who imported the validator directly. It now runs in `LLMClient.chatCompletion`, `LLMClient.chatCompletionStream`, and `SolanaLLMClient.chatCompletion`.

### Added

- `MAX_TOKENS_SANITY_LIMIT` is exported from the package entry point, so callers can read the bound instead of hardcoding it.
- The rejection carries `code: "MAX_TOKENS_SANITY_LIMIT"` and `limit`, so consumers match on a field rather than on error prose. The previous failure was a bare `Error` whose only handle was the string `too large (maximum: 100000)`.

### Changed

- The rejection message no longer reads like a provider response. The old text was mistaken for an upstream model ceiling and recorded as one; it now states the number is the SDK's and that the gateway owns the real per-model limit.

## [3.8.0] - 2026-07-18

### Added

- **Adopt a wallet you already own, deliberately.** `listDiscoveredWallets()` shows wallets belonging to other applications on your system, and `importWallet(address)` makes one of them the active BlockRun wallet. Automatic selection still never adopts a discovered wallet — this is the opt-in path for users whose funds live in a wallet another tool created. Solana counterparts: `listDiscoveredSolanaWallets()` / `importSolanaWallet(address)`.
- **Adopting backs up the wallet it replaces.** The outgoing key is written to `~/.blockrun/.session.backup-<timestamp>` (mode 0600) before being overwritten, so switching wallets can never strand funds in the old one.
- **Matching is on the derived address, never the file's claim.** `listDiscoveredWallets()` returns no private keys, and `importWallet()` resolves each candidate's address from its key. A wallet file naming an address it cannot sign for can neither be displayed as that address nor adopted by it.

### Changed

- `scanWallets()` / `scanSolanaWallets()` now also return `source`, the path the wallet was found at, so a user can tell which application a discovered address belongs to.

## [3.7.1] - 2026-07-18

### Security

- **Keep the canonical BlockRun wallet authoritative.** `loadWallet()` and
  `getOrCreateWallet()` no longer auto-adopt a `wallet.json` found in another
  application's dot-directory. A newly installed provider could otherwise
  become active merely because its file was newer than
  `~/.blockrun/.session`, causing the wrong address and balance to be shown.
  The same correction applies to Solana. `scanWallets()` and
  `scanSolanaWallets()` remain available for an explicit, user-confirmed
  migration flow.
- **Migration notice on first run after the lockdown.** When a new wallet is
  created and other providers' wallets exist on the system,
  `setupAgentWallet()` and `setupAgentSolanaWallet()` now name those addresses
  and explain how to import one deliberately, instead of silently leaving the
  user on an empty wallet. Addresses are derived from the discovered key, so a
  wallet file claiming an address it cannot sign for cannot trick you into
  funding it. Exposed as `formatWalletMigrationNotice()` and
  `formatSolanaWalletMigrationNotice()`.

## [3.7.0] - 2026-07-14

### Added

- **BlockRun's x402 builder code is now attached to every payment this SDK signs** (#9, @KillerQueen-Z). The ERC-8021 Schema 2 service code (`s: ["blockrun"]`) is merged into the payload's `builder-code` extension on both the EVM and Solana paths, so settlements are attributable to BlockRun on-chain. Any app code (`a`) the server echoes back in its 402 is preserved rather than replaced.
- **The signed authorization is byte-identical.** `extensions` sits on the outer x402 envelope — it is not in the EIP-712 `message`, not in `TRANSFER_TYPES`, and not in `domain`. `signTypedData` covers only `{from, to, value, validAfter, validBefore, nonce}`, so `amount`, `payTo`, the validity window and the nonce are untouched. This is attribution metadata, not a change to what gets signed.
- **Verified with a real settle, not just unit tests.** The one thing tests could not prove was whether the CDP facilitator accepts an unregistered service code — and the blast radius was total, since this SDK is the payment layer for both `@blockrun/mcp` and ClawRouter: if the facilitator errored on an unrecognised `s`, every payment on every chain would break. So the branch was built, installed into `@blockrun/mcp`, and driven through one real x402 call on Base (`blockrun_markets` → live Polymarket data, wallet `64.902027 → 64.899027`). CDP accepted it.

### Fixed

- **One package manager, one lockfile** (#12). `package.json` declares `pnpm` and `ci.yml` used `pnpm install --frozen-lockfile`, but `publish.yml` ran `npm ci` against a second lockfile nothing else read — so a `package.json` change could pass CI and still kill the publish. That is exactly how v3.6.0 died (`lock file's @blockrun/clawrouter@0.12.220 does not satisfy 0.12.223`), forcing 3.6.1 to be re-cut. `publish.yml` now installs with pnpm; `package-lock.json` is deleted and gitignored. This release is the first to go out through that path.

## [3.6.1] - 2026-07-14

Same change as 3.6.0, which never reached npm: its release tag predated the
package-lock.json sync, so the publish job died on `npm ci` and no artifact was
ever produced. Re-cut from a commit that has the fix.


### Changed

- **`@blockrun/clawrouter` is now an optional _peer_ dependency — npm no longer
  installs it.** 3.5.2 stopped *loading* the router unless `smartChat()` was
  called, but it stayed in `optionalDependencies`, which npm installs by default
  and `npx` consumers cannot opt out of (`--omit=optional` is not reachable
  through `npx`). So every install still paid **~50MB** — about 15% of a
  `@blockrun/mcp` install tree — for a routing engine most consumers never call.
  Moving it to `peerDependencies` + `peerDependenciesMeta.optional: true` means
  npm skips it entirely unless a consumer asks for it.
- No code change: `smartChat()` already resolved the router through a guarded
  `await import()` and threw an actionable error when it was absent (3.5.2). The
  packaging simply did not match that intent — the dependency was always
  designed to be optional, and now it is declared that way. Verified: with the
  router absent, the SDK imports cleanly, `LLMClient` / `BlockrunClient` /
  `createPaymentPayload` / `PaymentError` all work, and `smartChat()` fails with
  "requires the optional '@blockrun/clawrouter' routing engine".

### Upgrading

- Callers of `chat()`, the wallet helpers, or the payment helpers: **no action**.
- Callers of **`smartChat()`**: add `@blockrun/clawrouter` to your own
  dependencies (`npm i @blockrun/clawrouter`). It is no longer installed for you.

## [3.5.2] - 2026-07-13

### Fixed

- **Decouple the router (`@blockrun/clawrouter`) from the SDK's import graph.**
  It was a top-level `import` in `client.ts`, so every consumer loaded it even
  though only `smartChat()` uses it — meaning a broken or absent router build
  (e.g. the malformed `@blockrun/clawrouter@0.12.220` bundle) crashed at
  *import time* for apps that only use the wallet / payment / `chat()` helpers.
  It is now loaded lazily via `await import()` inside `smartChat()`, wrapped so
  a missing/broken router surfaces a clear error to `smartChat()` callers only,
  and moved from `dependencies` to `optionalDependencies` (marked `--external`
  in the build). Importing the SDK no longer depends on the router's health.

## [3.5.1] - 2026-06-29

### Security

- **Patch transitive advisories via pnpm `overrides` + a dev-tool bump.** Force
  the patched `ws` (≥8.21.0 on the 8.x line, ≥7.5.11 on 7.x — fixes the
  memory-exhaustion DoS that reached consumers through `viem` / `@solana/kit`)
  and `form-data` (≥4.0.6, CRLF injection, pulled via the optional
  `@anthropic-ai/sdk`), and bump `vitest` 1→3 (clears the dev-only Vitest-UI
  critical plus the vite/esbuild dev advisories). Dependency-only — no API or
  source changes; typecheck, build, and all 197 tests pass. The remaining
  advisories are dev-only (vite/esbuild under vitest, js-yaml under eslint) or
  have no upstream fix yet (`bigint-buffer`, deep in the optional Solana
  `spl-token` path).

## [3.4.0] - 2026-06-11

### Added

- **`LLMClient.onramp(address)` — Coinbase Onramp link.** Mints a one-time
  `pay.coinbase.com` URL that funds a wallet with USDC on Base via card/bank
  (60+ fiat → Base USDC). POSTs `{ address, network: "base", asset: "USDC" }` to
  `/v1/onramp/token` over x402. **FREE** (the signature only authenticates the
  wallet — no charge), so the funding `address` must equal the signing wallet.
  The returned URL is single-use and expires ~5min — mint at click time, never
  cache. Validates `address` against `^0x[0-9a-fA-F]{40}$` and verifies the URL
  starts with `https://pay.coinbase.com/`, else throws "gateway returned no
  onramp url". **Base-only** — not added to `SolanaLLMClient`. New `OnrampResult`
  type (`{ url: string }`) exported from `types`.
- **Claude Fable 5** (`anthropic/claude-fable-5`) surfaced in the model catalog.
  Anthropic Mythos-class model above Opus: 1M context, 128K output, always-on
  thinking, input $10/M, output $50/M, fallback `claude-opus-4.8`. (Model IDs
  pass through; this is a docs/catalog addition.)

### Changed

- **README payment section rewritten** into an explicit two-phase money flow:
  Phase 1 fund your wallet once (buy with a card via `onramp()`, transfer
  existing USDC, or skip with free NVIDIA models), Phase 2 every request pays
  itself via automatic x402. Clarifies that payment settles on **Base or Solana**
  depending on the client, while **onramp is Base-only**, plus how to track spend
  (`getSpending()` / `getCostSummary()`) and verify settlements on Basescan.

## [3.3.0] - 2026-06-11

### Changed

- **Video poll budget default raised 5min → 15min** (`DEFAULT_GENERATE_BUDGET_MS`
  = 900_000). Generation itself is 1-3min, but the upstream pipeline can lag the
  status read-path several minutes behind actual completion (observed 2026-06-11:
  video done in 100s, status flipped ~7.5min later). Jobs stay claimable ~48h, so
  a patient default beats a premature give-up. Override per call with `budgetMs`.

### Added

- **Automatic mid-poll re-signing.** The x402 authorization window is 600s; on
  budgets longer than that a poll eventually 402s. The client now fetches a fresh
  challenge from the same poll_url and re-signs with the same wallet (the gateway
  enforces wallet binding, not signature equality), capped at 2 re-signs — a fresh
  signature that 402s again raises `PaymentError` (genuine payment problem).
- **Recoverable timeouts.** The budget-exhausted `APIError` now carries `poll_url`
  in its details and explains that the job stays claimable for ~48h — re-GET the
  poll_url with a fresh same-wallet signature to fetch (and settle) the finished
  video. A client timeout is no longer a dead end.

## [3.2.3] - 2026-06-08

### Fixed

- **Video session cost is now the actual settled amount, not a hardcoded
  per-second rate.** `submitAndPoll` accounted every video as xAI Grok's
  `$0.05/sec`, so `getSpending()` misreported every Seedance job (the common
  case, and all of `generateFromContent`). It now uses the signed 402 amount
  (micro-USDC), matching the Go SDK and the real on-chain charge.
- **Video poll: terminal success keyed on `status === "completed"`, not a
  literal HTTP 200** (parity with the Go 0.16.2 fix). A completed-but-non-200
  poll no longer spins to the deadline and reports "not charged" for a job the
  caller was already charged for.

## [3.2.2] - 2026-06-08

### Fixed

- **`generateFromContent`: the validated `content` argument can no longer be
  clobbered by a stray `content` key inside `options`.** The body is now built as
  `{ ...extra, content }` (extra spread first), so the positional `content` (and
  the mapped render options) always win over arbitrary keys passed in options.

## [3.2.1] - 2026-06-08

### Fixed

- **`generateFromContent` now maps camelCase render options to snake_case.**
  3.2.0 spread caller options into the `/v1/videos` body verbatim, but the
  gateway reads snake_case only — so `durationSeconds` / `aspectRatio` /
  `generateAudio` / `returnLastFrame` were silently dropped (still billed). They
  are now mapped to `duration_seconds` etc., matching `generate()`. Other keys
  are still forwarded verbatim (pass those in snake_case).

## [3.2.0] - 2026-06-08

### Added

- **`VideoClient.generateFromContent(content, options?)`** — submits a standard
  Seedance `content[]` body to the gateway's `POST /v1/videos` endpoint
  (validates unsupported inputs before charging, then delegates to the same
  x402 submit+poll pipeline as `generate`). For migrating existing
  `content[]`-shaped payloads unchanged; most callers should still prefer
  `generate(prompt, …)` with structured options.

## [3.1.0] - 2026-06-07

### Added

- **DefiLlama passthrough (`/v1/defillama/*`, live since 2026-05-02 — coverage
  backfill).** `defi(path, params?)` plus `defiProtocols` / `defiProtocol` /
  `defiChains` / `defiYields` / `defiPrices` on `LLMClient` and
  `SolanaLLMClient`. $0.005/call ($0.001 for prices).
- **0x DEX passthrough (`/v1/zerox/*`, live since 2026-05-02 — coverage
  backfill).** Free (no x402; BlockRun monetizes via on-chain affiliate fee):
  `dex(path, params?, body?)` + `dexPrice` / `dexQuote` / `dexGaslessPrice` /
  `dexGaslessQuote` / `dexGaslessSubmit` / `dexGaslessStatus` / `dexChains` /
  `dexGaslessChains` on both clients.
- **Modal sandbox compute (`/v1/modal/*`, live since 2026-04-09 — coverage
  backfill).** `modal(path, body?)` + `modalSandboxCreate` ($0.01 CPU /
  $0.05 GPU) / `modalSandboxExec` / `modalSandboxStatus` /
  `modalSandboxTerminate` ($0.001 each) on both clients.

## [3.0.0] - 2026-06-07

### Removed (BREAKING)

- **`XClient` and the entire X/Twitter (AttentionVC) surface.** The backend
  removed the AttentionVC integration on 2026-04-30; every `/v1/x/*` endpoint
  has returned HTTP 404 since. Deleted: `x-client.ts` (`XClient` + its option
  types), the 15 `x*` methods on `LLMClient` / `SolanaLLMClient`
  (`xUserLookup`, `xFollowers`, `xSearch`, ...), and the 18 `X*` response
  types. `XSearchSource` (Grok Live Search `sources: ["x"]`) is unrelated and
  stays. If you need X/Twitter data, use Grok Live Search (`SearchClient` or
  `client.search(...)` with the `x` source) instead.

## [2.13.0] - 2026-06-07

### Added

- **`RpcClient` — Multi-chain JSON-RPC (40+ chains).** Mirrors the new backend
  `POST /v1/rpc/{network}` (Tatum gateway passthrough, launched 2026-06-07).
  Flat $0.002 per call; a JSON-RPC batch charges per element.
  - `call(network, method, params?)` — single JSON-RPC 2.0 call. EVM chains
    speak `eth_*`; non-EVM (Solana / Bitcoin-family / NEAR / Sui / XRP Ledger /
    Polkadot) speak their native JSON-RPC.
  - `batch(network, requests)` — JSON-RPC batch, priced per element.
  - `SUPPORTED_NETWORKS` (40 curated chains), `NETWORK_ALIASES` (eth, arb, op,
    matic, bnb, avax, sol, btc, xrp, dot, ...), `RPC_PRICE_USD`. Unknown
    well-formed slugs fall through server-side to `{slug}-mainnet`, so new
    Tatum chains work without an SDK update.
  - New types: `RpcClientOptions`, `RpcResponse<T>` (JSON-RPC envelope +
    `network` / `cacheHit` / `txHash` gateway metadata), `RpcError`,
    `RpcBatchRequest`, `RpcNetwork`.
- **`VideoClient.generate()` new Seedance parameters** (backend 2026-06-02):
  - `lastFrameUrl` — first-and-last-frame interpolation: the model tweens from
    `imageUrl` (first frame) to `lastFrameUrl` (final frame). Requires
    `imageUrl` + a Seedance model. Priced as image-to-video.
  - `referenceImageUrls` — omni / multi-reference: up to 9 reference images for
    character/style consistency (Seedance 2.0 only); cite them as "image 1",
    "image 2" in the prompt. Mutually exclusive with `imageUrl` /
    `lastFrameUrl` / `realFaceAssetId`.
  - Client-side validation mirrors the backend mutual-exclusion rules.

### Changed

- **README free-model tables refreshed from a 2026-06-07 live sweep:**
  `nvidia/qwen3-next-80b-a3b-thinking` retired (NVIDIA end-of-life 2026-05-21,
  HTTP 410 — gateway auto-redirects to `nvidia/llama-4-maverick`);
  `nvidia/mistral-small-4-119b` flagged as timing out upstream (3/3 probes
  >60s). Free-tier example now uses `nvidia/deepseek-v4-flash`.

## [2.12.0] - 2026-06-05

### Added

- **`SpeechClient` — BlockRun Voice (ElevenLabs TTS + sound effects).**
  - `generate()` (alias `speak()`) → `POST /v1/audio/speech` — OpenAI-compatible
    text-to-speech. Models: `elevenlabs/flash-v2.5` (default, $0.05/1k chars),
    `elevenlabs/turbo-v2.5` ($0.05/1k), `elevenlabs/multilingual-v2` ($0.10/1k),
    `elevenlabs/v3` ($0.10/1k). Voice aliases (sarah, george, laura, charlie,
    river, roger, callum, harry) or raw ElevenLabs voice_ids; `responseFormat`
    mp3/opus/pcm/wav; optional `speed` 0.7–1.2. Price scales with character
    count, minimum $0.001/request.
  - `soundEffect()` → `POST /v1/audio/sound-effects` — cinematic sound effects
    up to 22s, flat $0.05/generation (`elevenlabs/sound-effects`).
  - `listVoices()` → `GET /v1/audio/voices` — free voice discovery
    (rate-limited 60 req/min/IP).
  - New types: `SpeechResponse`, `SpeechAudio`, `SpeechClientOptions`,
    `SpeechModel`, `SpeechVoice`, `SpeechGenerateOptions`,
    `SoundEffectOptions`, `VoiceInfo`.
- **xAI catalog additions (resold via OpenRouter credit pool, 2026-06-04):**
  `xai/grok-4.3` ($1.50/$4.00, 1M context, reasoning + vision) and
  `xai/grok-build-0.1` ($1.50/$3.00, 256K, fast agentic coding).

### Changed

- **README model catalog refresh:** older Grok chat SKUs (grok-3/3-mini,
  grok-4-fast / 4-1-fast families, grok-code-fast-1, grok-4-0709,
  grok-2-vision) are now hidden from `/v1/models` (direct calls still work);
  `deepseek/deepseek-v4-pro` pricing corrected to $0.435/$0.87 (the 75% launch
  promo became the permanent list price after 2026-05-31); removed the retired
  `minimax/minimax-m2.5` row.

## [2.11.0] - 2026-05-31

### Added

- **`responseFormat` (JSON mode) and `stop` sequences on chat.** The gateway
  now honors both OpenAI params on `/v1/chat/completions` — natively for
  OpenAI/Azure, and emulated for Anthropic/Bedrock (a raw-JSON system
  instruction with code-fence stripping for `{ type: "json_object" }`; `stop`
  mapped to `stop_sequences`). Added a `ResponseFormat` type and threaded
  `responseFormat` / `stop` through `chat`, `chatCompletion`,
  `chatCompletionStream`, and `smartChat`. Mirrors blockrun-llm 0.35.0.

### Fixed

- **OpenAI-compat layer now forwards `stop` and `response_format`.** The
  `OpenAIChatCompletionParams.stop` field was declared but never sent upstream,
  and `response_format` was missing entirely — both are now passed through on
  the streaming and non-streaming paths.

## [2.10.0] - 2026-05-29

### Added

- **`anthropic/claude-opus-4.8`** ($5/$25 per M, 1M context, 128K output,
  agentic coding + adaptive thinking) — Anthropic's most capable Claude.
  Promoted as the flagship Anthropic entry in the README pricing table;
  `opus-4.7` retained for direct calls. Mirrors blockrun-llm 0.33.0.

## [2.9.1] - 2026-05-26

### Changed

- **Default image-edit model is now `openai/gpt-image-2`** (was `openai/gpt-image-1`)
  across `ImageClient.edit()`, `LLMClient.imageEdit()`, and `SolanaLLMClient.imageEdit()`.
  Matches the production `/v1/images/image2image` schema default and aligns the
  TypeScript, Python, and Go SDKs. Pass `{ model }` explicitly to keep using the
  cheaper `gpt-image-1`.

## [2.9.0] - 2026-05-26

### Added

- **Multi-image fusion across all edit entry points.** The `image` parameter
  now accepts `string | string[]` on `ImageClient.edit()`, `LLMClient.imageEdit()`,
  and `SolanaLLMClient.imageEdit()` — pass a single base64 `data:image/...` URI
  to edit one image, or an array of 2–4 URIs to fuse them (e.g. a subject photo +
  a brand logo). Matches the now-live `/v1/images/image2image` contract
  (`image: string | string[]`). Single-string calls are unchanged and fully
  backward compatible. Fusion caps mirror the server: `openai/*` up to 4 source
  images, `google/*` (Nano Banana) up to 3; a `mask` cannot be combined with
  multiple source images.

### Changed

- **Default edit model is now `openai/gpt-image-2`** (was `openai/gpt-image-1`)
  across `ImageClient.edit()`, `LLMClient.imageEdit()`, and
  `SolanaLLMClient.imageEdit()`, matching the server's `image2image` schema
  default. Pass `model` explicitly to pin a specific edit model.

### Fixed

- Documented the full set of edit-capable models. Image editing works with
  `openai/gpt-image-1`, `openai/gpt-image-2`, `google/nano-banana`, and
  `google/nano-banana-pro` — the README previously listed only the two OpenAI
  models. Also corrected the `edit()` docstring, which incorrectly claimed it
  accepted a URL; the route requires a base64 `data:image/...` URI.

## [2.8.0] - 2026-05-24

### Added

- **`PortraitClient` — enroll a Virtual Portrait via x402.** Wraps
  `POST /v1/portrait/enroll` (flat **$0.01 USDC** promo, no KYC).
  `enroll({ name, imageUrl })` uploads a face image by URL and returns a Token360
  asset id (`ta_xxxxxx`), which you then pass as `realFaceAssetId` on a Seedance
  2.0 video generation for character consistency across clips — the producer side
  of the consumer field added in 2.7.0. Client-side validation rejects names
  outside 1–64 chars and non-`http(s)` image URLs before spending a round-trip;
  the gateway settles payment only after Token360 confirms enrollment, so failed
  enrollments never charge. The response surfaces the gateway-mirrored
  `image_url` plus `source_image_url` / `mirrored`, and a flat `txHash` derived
  from `settlement.tx_hash`. Exports `PORTRAIT_ENROLLMENT_PRICE_USD` and the
  `PortraitClientOptions` / `PortraitEnrollOptions` / `PortraitEnrollResponse`
  types. Real-person likeness is not supported on BlockRun — enrolled portraits
  are AI characters.

  > Note: the 2.7.0 entry below quoted **$0.50** for `/v1/portrait/enroll` —
  > that was never the live price. The gateway charges **$0.01** (promotional);
  > the `realFaceAssetId` docstring has been corrected to match.

## [2.7.0] - 2026-05-23

### Added

- **`VideoGenerateOptions.realFaceAssetId` — condition Seedance 2.0 fast/pro
  on a pre-enrolled Virtual Portrait for character consistency across clips.**
  Pass the `ta_xxxxxx` asset id returned by `POST /v1/portrait/enroll` (no KYC,
  $0.50 USDC per enrollment) and the same AI character will appear as the
  first frame's face reference. Mutually exclusive with `imageUrl` — both
  fields seed the first frame, so the SDK throws synchronously if you pass
  both. The asset id is validated against `^ta_[A-Za-z0-9]+$` (the same
  regex the gateway enforces) so malformed ids fail in-client instead of
  costing a round-trip. Real-person likeness is not supported on BlockRun.

### Changed

- **`VideoGenerateOptions.generateAudio` JSDoc now reflects actual server
  defaults.** Previously the doc claimed the gateway "did not send the flag"
  when omitted; the gateway in fact defaults Seedance audio to `true` for
  text-to-video and `false` for image- or face-conditioned generation
  (matching Token360's quality profile). Behavior unchanged — pass an
  explicit boolean to override.

## [2.6.0] - 2026-05-18

### Added

- **`PhoneClient` — Twilio-backed phone lookup + number provisioning via x402.**
  New module `src/phone.ts` wraps the backend's `/v1/phone/*` partner endpoints.
  Methods:
  - `lookup(phoneNumber)` — carrier + line-type ($0.01)
  - `lookupFraud(phoneNumber)` — adds SIM-swap / call-forwarding signals ($0.05)
  - `buyNumber({ country?, areaCode? })` — provision a US/CA number with a
    30-day lease bound to your wallet ($5.00). Settlement is held until Twilio
    confirms the purchase, so failed buys never charge your wallet.
  - `renewNumber(phoneNumber)` — extend by 30 days ($5.00)
  - `listNumbers()` — list your active numbers ($0.001)
  - `releaseNumber(phoneNumber)` — return a number to the pool (free, still
    flows through x402 for wallet-identity verification)
  Use the provisioned number as the `from` caller ID in `VoiceClient.call()`.
  Exported as `PhoneClient` with public types `PhoneClientOptions`,
  `PhoneLookupResponse`, `PhoneBuyOptions`, `PhoneBuyResponse`,
  `PhoneRenewResponse`, `PhoneNumberRecord`, `PhoneListResponse`,
  `PhoneReleaseResponse`. Per-endpoint USD prices exposed as the
  `PHONE_PRICES` constant.

### Changed

- **Default Solana RPC is now BlockRun's proxy.** `SolanaLLMClient` resolves
  its RPC endpoint to `https://sol.blockrun.ai/api/v1/solana/rpc` when no
  `SOLANA_RPC_URL` env var or explicit `rpcUrl` option is set. BlockRun's
  multi-region, Tatum-backed Solana JSON-RPC proxy is free for SDK users
  (bundled into LLM inference fees) and applies method-aware caching on the
  server side (`getLatestBlockhash` at 30s TTL), collapsing bursty signing
  traffic to a handful of upstream RPC calls. The previous default
  `https://api.mainnet-beta.solana.com` is still reachable via explicit
  `rpcUrl` / `SOLANA_RPC_URL` but is no longer the default — its public
  rate limit (~10–40 RPS) is too aggressive for any real concurrency.
  No code change required to opt in; upgrade and you're on it.

- **Custom Solana RPC config via env vars.** `SolanaLLMClient` now reads, in
  priority order: explicit `rpcUrl` / `rpcHeaders` args, then the env vars
  `SOLANA_RPC_URL` (full RPC URL), `SOLANA_RPC_API_KEY` (shortcut for
  `x-api-key: <value>`, Tatum-style), and `SOLANA_RPC_HEADERS` (JSON dict
  for arbitrary header schemes), then the BlockRun default. Helius-style
  in-URL auth keeps working with `SOLANA_RPC_URL` alone; Tatum-style
  header-auth gateways now work end-to-end because the underlying
  `@solana/web3.js` `Connection` is constructed with `httpHeaders` when
  custom headers are supplied. New `rpcHeaders?: Record<string, string>`
  option on `SolanaLLMClientOptions` and `CreateSolanaPaymentOptions`.

## [2.5.0] - 2026-05-17

### Added

- **`BlockrunClient` — the universal x402-paying HTTP primitive.** One class
  that speaks to *every* BlockRun endpoint, with four call shapes:
  - `get<T>(path, params?)` — synchronous GET (price, ranking, news, lists)
  - `post<T>(path, body?)` — synchronous POST (on-chain SQL, search, chat-non-stream)
  - `poll<T>(path, body?, { budgetMs, intervalMs })` — submit + poll (image,
    video, music, voice); settles payment only on `status: "completed"`,
    handles 504 transient hiccups, surfaces upstream failure cleanly
  - `stream<T>(path, body?)` — async iterator over Server-Sent Events
    (chat-stream); parses `data: …` lines, stops on `[DONE]`, skips malformed
    JSON, releases the reader lock on exit
- Strips a leading `/api` from paths (so both `/v1/x` and `/api/v1/x` work),
  serializes array query params as repeated keys, drops `undefined`/`null`
  params. Exposes `getWalletAddress()` and `getSpending()` mirroring the
  existing per-API clients.
- Exported as `BlockrunClient` from `@blockrun/llm` with public types
  `BlockrunClientOptions` and `PollOptions`. 15 new unit tests cover URL
  composition, 402 retry, payment-rejection failure, polling timeout, SSE
  chunk parsing, and SSE robustness against malformed JSON.

### Rationale

New BlockRun API surfaces (84-endpoint Surf catalog, Predexon prediction
markets, future additions) should ship as [Claude Code
skills](https://github.com/anthropics/skills) that drive `BlockrunClient`
directly — no new TypeScript class per surface, no SDK release per API.

### Deprecation timeline

- **2.5** (this release): `BlockrunClient` lands alongside the existing 9
  per-API client classes. No breaking changes; both paths coexist.
- **2.6**: The 9 per-API classes (`LLMClient`, `ImageClient`, `VideoClient`,
  `VoiceClient`, `MusicClient`, `SearchClient`, `XClient`, `PriceClient`,
  `SurfClient`) will be rewritten as thin shims over `BlockrunClient` and
  marked `@deprecated`. Surface-compatible — no caller changes required.
- **3.0**: Per-API classes removed. Only `BlockrunClient` plus the
  OpenAI/Anthropic compatibility layers remain in the SDK; per-API knowledge
  lives in Claude Code skills.

## [2.4.0] - 2026-05-17

### Added

- **`SurfClient` — pay-per-call crypto data via x402.** Thin wrapper around
  the 84+ endpoint Surf catalog mounted at `/api/v1/surf/*`: CEX/DEX market
  data, on-chain SQL against 80+ ClickHouse tables, wallet intelligence
  (100M+ labeled wallets across 13 chains), Polymarket + Kalshi prediction
  markets, Twitter/CT mindshare, news, VC fund profiles, and an
  OpenAI-compatible chat completion endpoint backed by `surf-1.5`.
  Three flat pricing tiers ($0.001 / $0.005 / $0.020 per call).
  Because the catalog is broad and evolving, the client ships a generic
  `get<T>(path, params?)` / `post<T>(path, body?)` pair instead of 84 typed
  wrappers — leading `/v1/surf` is auto-prepended, query arrays serialize as
  repeated keys, and undefined/null params are dropped. Exported as
  `SurfClient` with public type `SurfClientOptions`. See README
  "Surf Crypto Data" and the full catalog at
  <https://blockrun.ai/marketplace/surf>.

## [2.3.0] - 2026-05-16

### Added

- **Token360 / Seedance video passthrough options.** `VideoGenerateOptions`
  now accepts six new optional fields that forward directly to the gateway's
  Token360 video backends (xAI Grok video silently ignores them):
  - `aspectRatio` — `"adaptive" | "16:9" | "9:16" | "1:1" | "4:3" | "3:4" | "21:9" | "9:21"`
  - `resolution` — `"360p" | "480p" | "540p" | "720p" | "1080p" | "1K" | "2K" | "4K"`
  - `generateAudio` — explicit on/off; when omitted, no `generate_audio`
    field is sent and the upstream model applies its own default. Audio
    generation is usually a paid surcharge, so surface this as a user toggle.
  - `seed` — reproducibility seed when supported by the model
  - `watermark` — embed the upstream watermark on the output (gateway default: off)
  - `returnLastFrame` — return the last frame as an image for clip chaining
- All fields are optional and non-breaking. Existing callers passing only
  `model` / `imageUrl` / `durationSeconds` are unaffected.

## [2.2.0] - 2026-05-16

### Added

- **`VoiceClient` — AI-powered outbound phone calls via x402.** New module
  `src/voice.ts` wraps the backend's `POST /v1/voice/call` (paid, $0.54/call)
  and `GET /v1/voice/call/{callId}` (free polling). The AI agent dials a
  US/Canada E.164 number and conducts a real-time conversation following your
  `task` instructions; STT + LLM + TTS are handled upstream by Bland.ai. Full
  pass-through for `from`, `voice` (7 presets + custom Bland IDs),
  `max_duration` (1–30 min), `language`, `first_sentence`,
  `wait_for_greeting`, `interruption_threshold`, and `model` tier (`base` |
  `enhanced` | `turbo`). Status polling returns the full Bland call record
  (status, transcript, recording URL, ended_reason). Exported as `VoiceClient`
  from `@blockrun/llm` with public types `VoicePreset`, `CallModel`,
  `VoiceClientOptions`, `CallOptions`, `CallInitiatedResponse`,
  `CallStatusResponse`. See README "Voice Calls" section for usage.

## [2.1.1] - 2026-05-14

### Fixed

- **Export `VideoClient` from the package entry point.** The class was
  fully implemented in `src/video.ts` and documented in the README
  (`import { VideoClient } from '@blockrun/llm'`), but the export was
  missing from `src/index.ts`. Downstream consumers (Franklin,
  franklin-canvas) had to hand-roll their own x402 + polling loop
  against `/v1/videos/generations` even though a working client was
  already shipped — they just couldn't reach it. Restores the
  promised public surface; no source changes to `video.ts`.

### Changed

- **`RoutingProfile` removes `"free"` — breaking for TypeScript callers.**
  `@blockrun/clawrouter` 0.12.190 no longer accepts `"free"` as a
  routing profile in `route()`. The `"free"` literal is removed from the
  exported `RoutingProfile` union. TypeScript callers passing
  `routingProfile: 'free'` will get a compile error; JavaScript callers
  will fall through to auto-routing silently. Upgrade path: remove
  `routingProfile: 'free'` from your call sites (the gateway already
  routes to the most cost-effective model by default).

- **`RoutingDecision` adds `profile` and `agenticScore` fields.**
  Synced with `@blockrun/clawrouter` 0.12.190. `RoutingDecision.profile`
  now reflects the routing profile applied (`"eco" | "auto" | "premium" |
  "agentic"`). `RoutingDecision.agenticScore` surfaces the agentic
  routing score when the gateway activates agentic mode. Both fields are
  optional and absent when not applicable.

### Dependencies

- Bumped `@blockrun/clawrouter` `0.12.75` → `0.12.190`.
- Bumped `viem` `2.44.4` → `2.49.0`.

## 2.1.0

### Added

- **`ChatResponse.fallback` surfaces transparent gateway substitutions.**
  When the BlockRun gateway can't serve the requested model and routes
  to a free fallback, it sets `X-Fallback-Used`, `X-Fallback-Model`, and
  `X-Settlement-Skipped` on the HTTP response. The SDK now reads those
  headers and attaches a `fallback: { used: true, model, settlementSkipped }`
  field to the parsed `ChatResponse`. Without this, callers got a
  different model than they asked for with no signal — silent quality
  drop, and the on-chain balance didn't change even though the SDK's
  session counter incremented. Now:
  ```ts
  const r = await client.chatCompletion("openai/gpt-5.5", messages);
  if (r.fallback?.used) {
    console.warn(`got ${r.fallback.model} instead of gpt-5.5 (free)`);
  }
  ```
  Backwards-compatible: `fallback` is absent on normal responses.

## 2.0.0

### Breaking

- **Removed testnet support.** `testnetClient`, `LLMClient.isTestnet()`,
  and the `TESTNET_API_URL` constant are gone. Base Sepolia traffic
  has tailed off; the BlockRun gateway is mainnet-only. If you were
  using testnet, pin to `1.16.x` until you migrate.
- **`CostEntry` schema rewritten.** Old shape `{timestamp, model,
  inputTokens, outputTokens, costUsd}` → new shape `{ts, endpoint,
  cost_usd, model?, wallet?, network?, client_kind?}`. The new
  schema matches what Franklin's AgentClient already writes, so
  `cost_log.jsonl` is now a single unified stream. `getCostSummary()`
  tolerates the legacy `costUsd` field on older lines for one release.
- **Cost log path moved** from `~/.blockrun/data/costs.jsonl` to the
  canonical `~/.blockrun/cost_log.jsonl`. If you have analytics over
  the old path, point them at the new one.

### Fixed

- **`logCost()` is no longer dead code.** Every successful x402
  settlement on `LLMClient.chatCompletion`, `chatCompletionStream`,
  and the raw payment paths now writes a canonical cost_log entry.
  Previously the helper was defined but never invoked, so third-party
  SDK consumers had zero automatic cost visibility — only Franklin's
  Anthropic-compatible path was logging, via its own wrapper. After
  this release the SDK and Franklin share one ledger.

### Added

- **`getCostSummary()` now returns `byEndpoint`** alongside `byModel`,
  so you can see spend split across `/v1/chat/completions`,
  `/v1/images/generations`, `/v1/x/...`, etc.

## 1.16.0

Brings the TypeScript SDK in line with the Python SDK changes from
2026-05-09 (commits ee0d98e, 8bae0d0, 6f1370d, 3aacbc1).

### Added
- **`LLMClient.exa(path, body)` proxy method.** The four typed Exa wrappers
  (`exaSearch`, `exaFindSimilar`, `exaContents`, `exaAnswer`) were already on
  Base; the generic proxy now mirrors `SolanaLLMClient.exa()` so callers can
  reach Exa endpoints the typed wrappers don't surface. Base is the primary
  Exa path — the Solana gateway is awaiting `EXA_API_KEY` provisioning.
- **`fallbackModels` option on `chat()` / `chatCompletion()`.** When the
  primary model returns a transient error (timeouts, network failures,
  502/503/504/522/524), the SDK retries against the next model in the list
  before raising. 4xx and `PaymentError` propagate immediately. Each hop
  logs one stderr line.
- **`smartChat()` auto-populates the fallback chain.** `RoutingDecision`
  gains a `fallbacks?: string[]` field built from the chosen tier's fallback
  list (filtered to models the catalog can price). `smartChat` passes it
  through to `chat()` automatically — transient failures on the routed
  primary now fall over instead of bubbling up.
- **Synthesised per-token pricing for flat-billed models.** ZAI's GLM-5
  family now bills `pricing.flat` ($0.001/call) instead of per-token. The
  pricing map fed to ClawRouter previously resolved them to $0/$0, biasing
  routing decisions and inflating reported savings %. Flat models now get
  an equivalent per-token rate computed against an assumed ~1500-token
  call so router math reflects real cost.

### Changed
- **`listImageModels()` / `listAllModels()` use the unified `/v1/models`
  catalog.** The dedicated `/v1/images/models` endpoint was deprecated
  server-side; image rows now live alongside chat rows under the same
  endpoint, identified by `categories: ["image"]`. Both `LLMClient` and
  `ImageClient.listImageModels()` filter the unified catalog. `listAllModels`
  is now one fetch instead of two and tags rows by category. Existing
  callers see the same `ImageModel[]` / `(Model | ImageModel)[]` shapes.
- **README: Anthropic table now leads with `claude-opus-4.7`** ($5/$25 per
  1M, 1M context, agentic coding + adaptive thinking, 128K output);
  `claude-opus-4.6` marked hidden but still callable as in-family fallback.
  Free-model count corrected to 8 (6 visible + 2 hidden-callable). Exa
  documentation reworked to list Base (`LLMClient`) as the primary path.
  The contradictory "gpt-oss retired 2026-04-28" note replaced with a
  privacy advisory matching the re-enable on 2026-04-30.

### Removed
- **`black-forest/flux-1.1-pro` from public surface.** Backend dropped this
  model — README image-generation table no longer lists it and `image.ts`
  comment was trimmed. Existing callers who passed the ID directly will
  see a 404 from the gateway.

## 1.15.0

- **Predexon v2 endpoints exposed via typed helpers.** All v2 endpoints went live in production on 2026-05-07 (`blockrun-web-00451-cnw`). The generic `pm()` / `pmQuery()` passthrough already routed them, but agents can now discover the new shape from method names + JSDoc. Ten new convenience methods on `LLMClient` — each is a thin wrapper, no breaking changes:
  - **Canonical cross-venue (Tier 1):** `pmMarkets(params?)`, `pmListings(params?)`, `pmOutcome(predexonId)`. Predexon's unified data layer with cross-venue IDs across Polymarket, Kalshi, Limitless, Opinion, Predict.Fun.
  - **Polymarket keyset pagination (Tier 1):** `pmPolymarketMarketsKeyset(params?)`, `pmPolymarketEventsKeyset(params?)` — cursor-based for stable traversal of large result sets.
  - **Sports markets (Tier 1):** `pmSportsCategories()`, `pmSportsMarkets(params?)`.
  - **Wallet identity & clustering (Tier 2):** `pmWalletIdentity(wallet)` (GET), `pmWalletIdentities(addresses)` (POST, up to 200), `pmWalletCluster(address)` (GET on-chain relationship graph).
- `pm()` / `pmQuery()` JSDoc updated to advertise v2 examples and surface the Tier 1 / Tier 2 split inline.

## 1.14.0

- **DeepSeek V4 family in paid catalog.** Backend added `deepseek/deepseek-v4-pro` (1.6T MoE / 49B active, 1M context — strongest open-weight reasoner; MMLU-Pro 87.5, GPQA 90.1, SWE-bench 80.6, LiveCodeBench 93.5; **$0.50 in / $1.00 out per 1M under the 75% promo through 2026-05-31**, list $2.00/$4.00). The legacy `deepseek/deepseek-chat` and `deepseek/deepseek-reasoner` IDs are now V4 Flash non-thinking / thinking modes — repriced to **$0.20 in / $0.40 out per 1M, 1M context** (was $0.28/$0.42, 128K). Same upstream as `nvidia/deepseek-v4-flash` but on the paid endpoint with higher reliability and 5MB request bodies. No SDK source changes — `chat()` / `chatCompletion()` / smart routing pick up the new pricing automatically.
- README refresh: DeepSeek pricing table now shows V4 Pro / V4 Flash chat / V4 Flash reasoner with correct prices and 1M context. NVIDIA free table notes that `gpt-oss-120b/20b` are hidden from `/v1/models` but still callable by direct ID (re-enabled 2026-04-30 after a brief privacy delisting); `V4 Pro` / `V3.2` / `glm-4.7` listed as hidden + redirect targets.
- **`XClient` deprecated.** BlockRun's `/v1/x/*` (AttentionVC-partnered) integration was removed from the backend on 2026-04-30 (commit 80dcf52). The class is kept so existing imports do not break, but `new XClient()` now logs a one-time `console.warn` — all calls return HTTP 404 until a replacement upstream is wired up. JSDoc `@deprecated` tag added so editors flag use sites.
- **DeepSeek V4 thinking + tool-call multi-turn now works.** Backend commit `f8a2d44` (2026-05-03) preserves `reasoning_content` on assistant messages with `tool_calls` for DeepSeek V4 thinking-mode (`deepseek-reasoner` / `deepseek-v4-pro`). The SDK `ChatMessage` interface already carried `reasoning_content?` and `thinking?` fields, so the fix is purely server-side; this entry exists so users seeing past 5xx-retry-loop failures know they're resolved.

## 1.13.0

- **fix(solana): `createSolanaWallet` now uses `await import()` instead of `require()` for `@solana/web3.js` and `bs58`.** The previous CJS-style lazy require was wrapped by esbuild's `__require` shim during the ESM build, which threw `Dynamic require of "@solana/web3.js" is not supported` whenever an ESM consumer (e.g. Franklin under Node ≥ 20) called `franklin setup solana`. Switching to `await import()` matches the pattern already used by `solanaPublicKey` and `solanaKeyToBytes` in the same file. The optional-dep posture is preserved — `@solana/web3.js` and `bs58` are still loaded lazily.
- **Breaking-ish:** `createSolanaWallet` is now `async` (returns `Promise<{ address, privateKey }>`). The only internal caller (`getOrCreateSolanaWallet`, already async) was updated. External callers using `createSolanaWallet` directly must add `await`. Bumped as a minor since `getOrCreateSolanaWallet` — the recommended API — is unchanged.

## 1.12.1

- **Moonshot flagship: `moonshot/kimi-k2.6`** — 256K context, vision + text, returns `reasoning_content`. Pricing $0.95 in / $4.00 out per 1M tokens. Available in the catalog (FEATURED on the homepage); `kimi-k2.5` is now hidden as superseded but remains routable for clients pinned to its pricing. Pass the model ID like any other to `chat.completions`. No SDK source changes — smart routing lives in `@blockrun/clawrouter` and will pick up the new catalog flagship on its next release.
- README Moonshot section already lists `moonshot/kimi-k2.6` and `moonshot/kimi-k2.5` side-by-side.

## 1.11.0

- **New flagship model: `openai/gpt-5.5`** (released 2026-04-23, first fully retrained base since GPT-4.5). 1M context, 128K output, native agent + computer use. Pricing $5.00 / $30.00 per 1M tokens. Catalog-only entry in the README; chat/completions surface unchanged — pass the model ID like any other.
- Reconciles `VERSION` (was 1.9.0) with `package.json` (was 1.10.1); both now 1.11.0.

## 1.10.1

- **`ImageClient` default timeout 120s → 200s.** The gateway's per-call OpenAI
  timeout for `gpt-image-2` was bumped to 180s server-side (it routinely takes
  ~120-180s at 1536x1024 and larger), so the SDK's old 120s default was cutting
  the request before the server had a chance to return. New default leaves
  ~20s of buffer above the server cap. Existing users passing an explicit
  `timeout` option are unaffected.

## 1.10.0

- **VideoClient switches to async submit+poll**. Upstream `/v1/videos/generations`
  moved from sync to async on 2026-04-23 (submit returns a job id; client polls
  until completion). Public signature of `VideoClient.generate(...)` is unchanged
  — still blocks until the video is ready and returns `VideoResponse` with the
  MP4 URL and tx hash. Internally the client now signs once, submits, and
  replays the same signature on GET polls every 5s until upstream completes.
  Settlement only fires on the first completed poll, so upstream failure or
  budget exhaustion = zero charge.
- Added `budgetMs` option to `generate()` (default 300000) to cap the polling
  window.
- Bumped advertised `maxTimeoutSeconds` on video requests from 300s to 600s so
  the signed auth stays valid across the full polling window.

## 1.9.0

- **New image model: `openai/gpt-image-2`** (ChatGPT Images 2.0 — reasoning-driven, multilingual text rendering, character consistency, high-fidelity edits). Pricing $0.06 for 1024² / $0.12 for 1536×1024 or 1024×1536. Supports both `/v1/images/generations` and `/v1/images/image2image` edit endpoint. `gpt-image-1` remains available for legacy callers.
- **New video models: 3 ByteDance Seedance variants** on `VideoClient` via `/v1/videos/generations` (routed through the token360 provider backend-side):
  - `bytedance/seedance-1.5-pro` — $0.03/sec, 720p, 5s default (up to 10s), cheapest AI video on the gateway.
  - `bytedance/seedance-2.0-fast` — $0.15/sec, ~60-80s gen time, sweet-spot price/quality.
  - `bytedance/seedance-2.0` — $0.30/sec, 720p Pro quality.
  All three support text-to-video and image-to-video, with server-side 85s hard cap on the polling loop. No SDK surface change — pass the new model ID to `VideoClient.generate()`.
- `client.edit()` type narrowing widened to accept `"openai/gpt-image-1" | "openai/gpt-image-2"` per backend `EDIT_SUPPORTED_MODELS`.
- README: new rows in Image/Video model tables, plus note on which edit models are supported.

## 1.8.1

- **NVIDIA free-tier refresh (backend 2026-04-21).** README NVIDIA section now lists the 8 visible survivors + the two new models (`nvidia/qwen3-next-80b-a3b-thinking`, `nvidia/mistral-small-4-119b`), and points at `moonshot/kimi-k2.5` as the canonical replacement for the retired paid `nvidia/kimi-k2.5`. No SDK source changes — smart routing lives in `@blockrun/clawrouter` and will pick up the new catalogue on its next release.
- Smart Routing example in the README renamed `nvidia/kimi-k2.5` → `moonshot/kimi-k2.5` in the sample output.

## 1.8.0

- **New `SearchClient`** — wraps `POST /v1/search` (standalone Grok Live Search). $0.025 per source + margin, 1–50 sources per call.
- **New `XClient`** — 13 methods mapping the `/v1/x/*` endpoints (user lookup/info/followers/following/verified-followers/tweets/mentions, tweet lookup/replies/thread, search, trending, articles/rising). Fills the gap where `X*` response types were exported but had no caller.
- **New `PriceClient`** — Pyth-backed market data with `.price()`, `.history()`, `.listSymbols()`. Crypto, FX and commodity are fully free (price + history + list); stocks across 12 markets (us/hk/jp/kr/gb/de/fr/nl/ie/lu/cn/ca) and the `usstock` legacy alias charge for price + history, list stays free. The client handles both paths transparently; pass `requireWallet: false` for free-only usage.
- New types: `PriceCategory`, `StockMarket`, `BarResolution`, `MarketSession`, `PricePoint`, `PriceBar`, `PriceHistoryResponse`, `SymbolListResponse`, `PriceOptions`, `HistoryOptions`, `ListOptions`, plus `SearchClientOptions`, `XClientOptions`, `PriceClientOptions`.
- `ChatMessage` gains optional `reasoning_content` and `thinking` fields for reasoning-capable upstreams (DeepSeek Reasoner, Grok 4 / 4.20 reasoning).
- `ChatUsage` gains optional `cache_read_input_tokens` / `cache_creation_input_tokens` for Anthropic prompt-caching telemetry.
- `Model` gains optional `billingMode` (`paid`/`flat`/`free`), `flatPrice`, `hidden` so `/v1/models` metadata can round-trip.
- `VERSION` synced to match `package.json`.

## 1.7.0

- **New `VideoClient`** — generate AI videos via `xai/grok-imagine-video` ($0.05/sec, 8s default).
- `VideoResponse`, `VideoClip`, `VideoModel`, `VideoClientOptions`, `VideoGenerateOptions` exported.
- Text-to-video and image-to-video supported; client blocks until polling completes (~30-120s).
- `ImageData` gains optional `source_url` and `backed_up` fields for gateway-mirrored assets.
- Grok Imagine image models (`xai/grok-imagine-image`, `-pro`) routable via `ImageClient`.
- Grok 4.20 chat models (`xai/grok-4.20-reasoning`, `-non-reasoning`, `-multi-agent`) routable via the chat API.

## 1.6.1

- 41+ models with streaming support
- Base and Solana chain payments
- x402 v2 protocol (CDP Facilitator)
- Smart routing via @blockrun/clawrouter
- Anthropic SDK compatibility layer
- OpenAI SDK compatibility layer
- Image generation support
- Response caching and cost logging
