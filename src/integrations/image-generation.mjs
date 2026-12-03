export async function generateImage({ endpoint, model, apiKey, prompt, size, quality }) {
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
    throw new Error('请保存有效的 HTTP(S) image_url、image_model 和 image_ak 凭证');
  if (!url.pathname.endsWith('/images/generations'))
    url.pathname = url.pathname.replace(/\/$/, '') + '/images/generations';
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(180_000),
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt, size, ...(quality ? { quality } : {}) }),
  });
  if (!response.ok) throw new Error(`封面生成接口调用失败（HTTP ${response.status}）`);
  const result = await response.json();
  const base64 = result.data?.[0]?.b64_json;
  if (typeof base64 !== 'string' || base64.length > 14_000_000)
    throw new Error('封面接口须返回 data[0].b64_json，原图须小于 10 MB');
  const bytes = Buffer.from(base64, 'base64');
  const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  if ((!png && !jpeg) || bytes.length > 10_000_000)
    throw new Error('生成封面必须是 10 MB 以内的 PNG 或 JPG');
  return { bytes, mime: png ? 'image/png' : 'image/jpeg' };
}
