import { at } from '../flow/workflow.ts';
import { readResponse } from './http-response.ts';

export async function initializeMcp(fetcher: typeof fetch, url: URL, headers: Headers) {
  const response = await fetcher(url, {
    method: 'POST',
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'autobot-init',
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'autobot', version: '1.0.0' },
      },
    }),
  });
  if (!response.ok) throw new Error('MCP 初始化失败');
  const result = await readResponse(response, 'autobot-init');
  const version = at(result, 'result.protocolVersion');
  if (typeof version !== 'string' || at(result, 'error')) throw new Error('MCP 初始化响应无效');
  const session = response.headers.get('mcp-session-id');
  if (session) headers.set('mcp-session-id', session);
  headers.set('mcp-protocol-version', version);
  const notification = await fetcher(url, {
    method: 'POST',
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  await notification.body?.cancel();
  if (!notification.ok) throw new Error('MCP 会话确认失败');
}
