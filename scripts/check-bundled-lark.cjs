const { existsSync } = require('node:fs');
const { join } = require('node:path');

module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  const resources =
    electronPlatformName === 'darwin'
      ? join(appOutDir, packager.appInfo.productFilename + '.app', 'Contents', 'Resources')
      : join(appOutDir, 'resources');
  const binary = electronPlatformName === 'win32' ? 'lark-cli.exe' : 'lark-cli';
  if (!existsSync(join(resources, 'app', 'node_modules', '@larksuite', 'cli', 'bin', binary))) {
    throw new Error('安装包缺少目标平台的 lark-cli。请在目标平台运行 npm ci 后重新打包。');
  }
};
