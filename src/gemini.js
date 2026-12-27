const MODEL_LIST_TIMEOUT_MS = 15_000;
const API_ROOT = 'https://generativelanguage.googleapis.com/v1beta';

// Google answers a wrong key with 400, like any malformed request; only the body tells them apart.
async function isRejectedKey(response) {
  if (response.status === 401 || response.status === 403) return true;
  if (response.status !== 400) return false;
  try { return /API_KEY_INVALID|API key (?:not valid|expired)/i.test(await response.text()); } catch { return false; }
}

function responseError(status, rejectedKey) {
  if (rejectedKey) return new Error('Google rejected this Gemini API key, or Gemini API access is not enabled for its project.');
  if (status === 404) return new Error('Google could not find that Gemini model. Refresh the model list and choose another.');
  if (status === 429) return Object.assign(new Error('Gemini rate limit reached. Wait a moment and try again.'), { code: 'RATE_LIMIT' });
  if (status >= 500) return new Error('Gemini is temporarily unavailable. Try again shortly.');
  return new Error(`Gemini request failed (${status}). Check the key, model, and request settings.`);
}

async function request(url, apiKey, options = {}, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      headers: { 'x-goog-api-key': apiKey, ...options.headers },
    });
  } catch (error) {
    if (options.signal?.aborted && error?.name !== 'TimeoutError') throw error;
    if (error?.name === 'TimeoutError' && options.method === 'POST') throw error;
    throw new Error('Could not reach Gemini. Check your internet connection and try again.');
  }
  if (!response.ok) throw responseError(response.status, await isRejectedKey(response));
  return response;
}

export async function listGeminiModels(apiKey, fetchImpl = fetch) {
  const response = await request(`${API_ROOT}/models?pageSize=100`, apiKey, { signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS) }, fetchImpl);
  let body;
  try { body = await response.json(); }
  catch { throw new Error('Google returned an unreadable Gemini model list.'); }
  return (Array.isArray(body.models) ? body.models : [])
    .filter((model) => {
      if (typeof model.name !== 'string' || !/^models\/[\w.-]+$/.test(model.name) ||
          !model.supportedGenerationMethods?.includes('generateContent')) return false;
      const slug = model.name.slice('models/'.length);
      return /^(gemini|gemma)-/i.test(slug) &&
        !/(?:^|[-.])(tts|transcribe|computer-use|robotics|deep-research|research|omni|nano|lyria)(?:[-.]|$)/i.test(slug);
    })
    .map((model) => ({
      slug: model.name.slice('models/'.length),
      displayName: model.displayName || model.name.slice('models/'.length),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function appendText(payload, onDelta) {
  const text = (payload.candidates?.[0]?.content?.parts || [])
    .map((part) => typeof part.text === 'string' ? part.text : '')
    .join('');
  if (text) onDelta(text);
  return text;
}

// Proofreading does not need the model's long "thinking" step, which more than doubles the wait.
// Only for the Flash models documented to accept turning it off.
const canSkipThinking = (model) => /^gemini-2\.5-flash/.test(model);

export async function streamGemini({ apiKey, model, input, instructions, signal, onDelta, fetchImpl = fetch }) {
  if (!/^[\w.-]+$/.test(model)) throw new Error('Choose a valid Gemini model.');
  const response = await request(`${API_ROOT}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, apiKey, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instructions }] },
      contents: [{ role: 'user', parts: [{ text: input }] }],
      generationConfig: { temperature: 0.2, ...(canSkipThinking(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}) },
    }),
  }, fetchImpl);
  if (!response.body) throw new Error('Gemini did not return a response stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = '';
  let finishReason = '';
  const consume = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let payload;
    try { payload = JSON.parse(data); }
    catch { throw new Error('Gemini returned an invalid response stream.'); }
    result += appendText(payload, onDelta);
    finishReason = payload.candidates?.[0]?.finishReason || finishReason;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) consume(line);
      if (done) break;
    }
    if (buffer) consume(buffer);
  } finally {
    reader.releaseLock();
  }
  // A shortened answer must never pass for a correction: applying it would delete the rest.
  if (result && finishReason !== 'STOP') throw new Error('Gemini stopped before it finished its answer. Try again.');
  return { text: result };
}
