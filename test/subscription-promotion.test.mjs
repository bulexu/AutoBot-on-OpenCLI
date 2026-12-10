import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePromotion } from '../examples/subscription-flow/subscription-promotion.mjs';

test('promotion uses configurable instructions and retries an invalid length', async () => {
  let calls = 0;
  const text = '稿'.repeat(100);
  const result = await generatePromotion(
    { title: '标题', markdown: '原投稿正文', instructions: '使用轻松的语言' },
    async ({ messages }) => {
      assert.match(messages[0].content, /使用轻松的语言/);
      assert.match(messages[1].content, /原投稿正文/);
      return ++calls === 1 ? '过短' : text;
    },
  );
  assert.equal(result, text);
  assert.equal(calls, 2);
});

test('promotion refuses an oversized result after one repair', async () => {
  await assert.rejects(
    generatePromotion({ title: '标题', markdown: '正文' }, async () => '字'.repeat(201)),
    /未创建草稿/,
  );
});
