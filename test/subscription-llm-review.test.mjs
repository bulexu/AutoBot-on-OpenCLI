import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewArticle } from '../examples/subscription-flow/subscription-llm-review.mjs';

test('AI review parses JSON wrapped in Markdown fences', async (t) => {
  const keys = ['AUTOBOT_LLM_URL', 'AUTOBOT_LLM_MODEL', 'AUTOBOT_LLM_AK'];
  const previous = keys.map((key) => process.env[key]);
  t.after(() =>
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    }),
  );
  process.env.AUTOBOT_LLM_URL = 'https://model.example/v1/chat/completions';
  process.env.AUTOBOT_LLM_MODEL = 'fixture';
  process.env.AUTOBOT_LLM_AK = 'fixture';
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [{ message: { content: '```json\n{"hits":[],"typos":[]}\n```' } }],
    }),
  );
  assert.deepEqual(
    await reviewArticle({ title: '测试', markdown: '正文', words: [], instructions: '审核' }),
    { hits: [], typos: [] },
  );
});

test('AI review exposes a plain-text gateway error without leaking its key', async (t) => {
  const { completeChat } = await import('../src/integrations/llm-chat.mjs');
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('unsupported model fixture-secret', { status: 400 }),
  );
  await assert.rejects(
    completeChat({
      endpoint: 'https://model.example/v1/chat/completions',
      model: 'fixture',
      apiKey: 'fixture-secret',
      messages: [],
    }),
    (error) => {
      assert.match(error.message, /HTTP 400.*unsupported model/);
      assert.doesNotMatch(error.message, /fixture-secret/);
      return true;
    },
  );
});
