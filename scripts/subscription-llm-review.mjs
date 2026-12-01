import { completeChat } from '../src/integrations/llm-chat.mjs';

export async function reviewArticle({ title, markdown, words, instructions }) {
  const content = await completeChat({
    endpoint: process.env.AUTOBOT_LLM_URL?.trim(),
    model: process.env.AUTOBOT_LLM_MODEL?.trim(),
    apiKey: process.env.AUTOBOT_LLM_AK?.trim(),
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: JSON.stringify({ title, markdown, words }) },
    ],
  });
  let result;
  try {
    result = JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    throw new Error('AI 审核返回无效 JSON');
  }
  const allowed = new Set(words);
  if (
    !Array.isArray(result?.hits) ||
    !Array.isArray(result?.typos) ||
    !result.hits.every((hit) => allowed.has(hit)) ||
    !result.typos.every(
      (item) =>
        typeof item?.original === 'string' &&
        item.original.trim() &&
        typeof item.suggestion === 'string' &&
        item.suggestion.trim(),
    )
  )
    throw new Error('AI 审核结果不符合约定格式');
  return result;
}
