import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { ensureLarkDocumentAuthorization } from '../../src/integrations/lark-user-auth.ts';
process.env.AUTOBOT_LARK_HOME = process.env.AUTOBOT_USER_HOME;
process.env.AUTOBOT_SUBSCRIPTION_RECEIPTS = join(
  process.env.AUTOBOT_FLOW_STATE,
  'subscription-receipts',
);
await ensureLarkDocumentAuthorization(
  process.env.SUBSCRIPTION_APP_ID,
  process.env.SUBSCRIPTION_APP_SECRET,
  process.env.AUTOBOT_FLOW_INTERACTIVE === '1'
    ? (url) =>
        new Promise((resolve, reject) => {
          const command =
            process.platform === 'win32'
              ? 'rundll32'
              : process.platform === 'darwin'
                ? 'open'
                : 'xdg-open';
          const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
          execFile(command, args, (error) => (error ? reject(error) : resolve()));
        })
    : undefined,
  {
    profile: 'autobot-subscription',
    home: process.env.AUTOBOT_USER_HOME,
    scopes: ['offline_access', 'wiki:node:read', 'docx:document:readonly'],
  },
);
await import('./subscription-process.mjs');
