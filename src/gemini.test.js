import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadableStream } from 'node:stream/web';
import { listGeminiModels, streamGemini } from './gemini.js';

test('model discovery keeps only models that support content generation', async () => {
  const models = await listGeminiModels('test-key', async (_url, options) => {
    assert.equal(options.headers['x-goog-api-key'], 'test-key');
    return Response.json({ models: [
      { name: 'models/gemini-flash', displayName: 'Gemini Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-preview-tts', displayName: 'Gemini Flash TTS', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/antigravity-agent-preview', displayName: 'Antigravity Agent Preview', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embedding', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
      { name: 'not-a-model-path', supportedGenerationMethods: ['generateContent'] },
    ] });
  });
  assert.deepEqual(models, [{ slug: 'gemini-flash', displayName: 'Gemini Flash' }]);
});

test('model discovery maps authorization errors without leaking response bodies', async () => {
  await assert.rejects(
    listGeminiModels('secret', async () => new Response('sensitive provider detail', { status: 403 })),
    /Google rejected this Gemini API key/,
  );
});

test('streaming sends the selected text and instructions, then emits text deltas', async () => {
  let sent;
  const chunks = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"there"}]},"finishReason":"STOP"}]}\n\n',
  ];
  const response = new Response(new ReadableStream({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(new TextEncoder().encode(chunk));
      else controller.close();
    },
  }));
  const deltas = [];
  const result = await streamGemini({
    apiKey: 'test-key', model: 'gemini-flash', input: 'draft', instructions: 'correct it',
    onDelta: (delta) => deltas.push(delta),
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      assert.equal(options.headers['x-goog-api-key'], 'test-key');
      return response;
    },
  });
  assert.equal(sent.contents[0].parts[0].text, 'draft');
  assert.equal(sent.systemInstruction.parts[0].text, 'correct it');
  assert.deepEqual(deltas, ['Hello ', 'there']);
  assert.equal(result.text, 'Hello there');
});

test('the slow thinking step is turned off only for models that allow it', async () => {
  const bodies = {};
  for (const model of ['gemini-2.5-flash', 'gemini-2.5-pro']) {
    await streamGemini({ apiKey: 'k', model, input: 'x', instructions: 'y', onDelta: () => {},
      fetchImpl: async (_url, options) => { bodies[model] = JSON.parse(options.body); return new Response('data: {"candidates":[]}\n\n'); } });
  }
  assert.deepEqual(bodies['gemini-2.5-flash'].generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.equal('thinkingConfig' in bodies['gemini-2.5-pro'].generationConfig, false);
});

test('a key Google rejects is named as the problem, other bad requests are not', async () => {
  const answer = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const invalid = { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } };
  await assert.rejects(listGeminiModels('key', answer(400, invalid)), /rejected this Gemini API key/);
  await assert.rejects(listGeminiModels('key', answer(403, {})), /rejected this Gemini API key/);
  await assert.rejects(listGeminiModels('key', answer(400, { error: { message: 'Invalid argument' } })), /request failed \(400\)/);
});

test('an answer Gemini cut short is refused, never returned as finished', async () => {
  for (const ending of ['"finishReason":"MAX_TOKENS"', '"finishReason":"SAFETY"', '"index":0']) {
    const fetchImpl = async () => new Response(`data: {"candidates":[{"content":{"parts":[{"text":"Please ask"}]},${ending}}]}\n\n`);
    await assert.rejects(streamGemini({ apiKey: 'test-key', model: 'gemini-flash', input: 'draft', instructions: 'x', onDelta: () => {}, fetchImpl }), /before it finished/);
  }
});

test('a rate limit can be told apart, so automatic checks can wait', async () => {
  const fetchImpl = async () => new Response('{}', { status: 429 });
  await assert.rejects(streamGemini({ apiKey: 'test-key', model: 'gemini-flash', input: 'draft', instructions: 'x', onDelta: () => {}, fetchImpl }), { code: 'RATE_LIMIT' });
});
