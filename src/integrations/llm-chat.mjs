export async function completeChat({ endpoint, model, apiKey, messages }) {
  const url = URL.parse(endpoint);
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    !model ||
    !apiKey
  )
    throw new Error('请保存有效的 HTTP(S) llm_url、llm_model 和 llm_ak 凭证');
  if (!url.pathname.endsWith('/chat/completions'))
    url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';

  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages }),
  });
  if (!response.ok) throw new Error(`LLM 接口调用失败（HTTP ${response.status}）`);
  const payload = await response.json();
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('LLM 未返回文本内容');
  return content;
}
