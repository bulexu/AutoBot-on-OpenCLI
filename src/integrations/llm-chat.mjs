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
  if (!response.ok) {
    let detail = '';
    try {
      const raw = await response.text();
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = { message: raw };
      }
      const error =
        payload?.error ?? (typeof payload?.detail === 'object' ? payload.detail : undefined);
      detail = [
        typeof error === 'string' ? error : (error?.code ?? payload?.code),
        error?.message ?? payload?.message ?? payload?.msg ?? payload?.detail,
      ]
        .filter((value) => typeof value === 'string' || typeof value === 'number')
        .join('：')
        .split(apiKey)
        .join('[已隐藏密钥]')
        .replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]')
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 400);
    } catch {
      /* 错误响应不一定是 JSON。 */
    }
    throw new Error(`LLM 接口调用失败（HTTP ${response.status}）${detail ? '：' + detail : ''}`);
  }
  const payload = await response.json();
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('LLM 未返回文本内容');
  return content;
}
