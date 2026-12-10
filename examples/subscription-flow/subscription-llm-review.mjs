import { completeChat } from '../../src/integrations/llm-chat.mjs';

export async function reviewArticle({ title, markdown, instructions }) {
  const content = await completeChat({
    endpoint: process.env.AUTOBOT_LLM_URL?.trim(),
    model: process.env.AUTOBOT_LLM_MODEL?.trim(),
    apiKey: process.env.AUTOBOT_LLM_AK?.trim(),
    messages: [
      {
        role: 'system',
        content: instructions
          .replace(
            '检查 words 字典里的违禁词',
            '依据企业内部投稿审核要求，直接检查明显的违规、敏感或不适宜发布用语',
          )
          .replace(
            'hits 只能填写 words 中的原词，每个词只列一次。',
            'hits 填写原文中实际出现的问题词句，每项只列一次，不编造命中。',
          ),
      },
      { role: 'user', content: JSON.stringify({ title, markdown }) },
    ],
  });
  let result;
  try {
    result = JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    throw new Error('AI 审核返回无效 JSON');
  }
  if (
    !Array.isArray(result?.hits) ||
    !Array.isArray(result?.typos) ||
    !result.hits.every(
      (hit) =>
        typeof hit === 'string' && hit.trim() && (title.includes(hit) || markdown.includes(hit)),
    ) ||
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
