// `client.messages` used to be a Proxy that turned every property into an
// async function, so only awaited method calls worked: `messages.stream()`
// returned a Promise (no `.on()` / `.finalMessage()`), and sub-resources such
// as `messages.batches` were functions instead of objects. It must expose the
// SDK's real `messages` resource.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnthropicClient } from '../../src/anthropic-compat';

const sse = [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'anthropic/claude-sonnet-4.6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
].map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

beforeEach(() => {
  vi.stubEnv('BLOCKRUN_API_KEY', 'brk_test_key');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(sse, { headers: { 'content-type': 'text/event-stream' } })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('AnthropicClient.messages exposes the SDK resource', () => {
  it('messages.stream() returns a MessageStream with .on() and .finalMessage()', async () => {
    const client = new AnthropicClient();
    const stream = client.messages.stream({ model: 'anthropic/claude-sonnet-4.6', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] });
    const texts: string[] = [];
    stream.on('text', t => texts.push(t));
    const final = await stream.finalMessage();
    expect(texts.join('')).toBe('hello');
    expect(final.content[0]).toMatchObject({ type: 'text', text: 'hello' });
  });

  it('messages.batches is the batches resource, not a function', () => {
    const client = new AnthropicClient();
    expect(typeof client.messages.batches).toBe('object');
    expect(typeof client.messages.batches.create).toBe('function');
  });
});
