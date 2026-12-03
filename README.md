# AutoBot-on-OpenCLI

Autobot 是一个本地桌面工作流工具。用本地 AI 工具或编辑器设计 Flow，在 Autobot 中导入、绑定凭证、预览、执行和查看记录。当前支持 HTTP 数据采集、飞书多维表读写，以及通过 OpenCLI 打开浏览器页面并读取标题。

- [人类使用手册](#人类使用手册) · 启动客户端、设计、导入和执行流程。
- [AI 协作手册](#ai-协作手册) · 获取需求、编写声明式流程、验证和交付。
- [开发手册](#开发手册) · 本地开发、项目结构和 Windows 打包。

## 人类使用手册

### 启动客户端

已有安装包时直接打开 Autobot。从源码运行需要 Node.js 24 或更新版本，在项目根目录执行：

```sh
npm ci
npm run desktop
```

客户端使用随项目提供的 OpenCLI。API 流程需要内置 OpenCLI 可用。浏览器流程还需要 Chrome 或 Chromium 中的 OpenCLI Browser Bridge 扩展已连接。在「系统设置 → 运行环境」点击「重新检查」，查看守护进程版本、扩展兼容性和连通性。 [OpenCLI 浏览器扩展说明](https://github.com/jackwener/OpenCLI#2-install-the-browser-bridge-extension)

### 设计流程

1. 把 [autobot-flow-designer](skills/autobot-flow-designer/) 整个目录复制到支持 Agent Skills 的本地 AI 工具中。Codex 可放在项目的 `.agents/skills/` 下。重新加载工具，并让它访问此 Autobot 源码目录和已安装的项目依赖。
2. 在 Codex 中调用 `$autobot-flow-designer`。说明数据从哪里来、如何处理、写到哪里，并提供脱敏 cURL、响应样例、目标表字段和用于匹配旧记录的业务键。凭证在 Autobot 里填写。
3. AI 交付可编辑的 JSON 定义和可导入的 `.flow`。手工设计时也使用同一份 JSON 格式和打包命令，见下文。当前技能面向 API 场景。试用浏览器流程时，可从 RPA 样例的 JSON 开始。

### 导入和执行

1. 在「工作流管理」导入 `.flow`。可先选下面的样例。
2. 在「凭证」填写流程所需的本机凭证。若流程要求绑定目标表，再填写 Base 和表 ID。凭证加密存放在本机。
3. 在「概览」填写并保存动态参数。点击眼睛图标执行「只读预览」，核对拟写入记录、告警或页面读取结果。
4. 点击「正式执行」。在「执行看板」或「执行历史」打开详情，查看步骤和异常。设置 Cron 后，定时任务使用本机时区和已保存的参数，执行时需保持客户端运行。

| 样例 | 流程包 | 设计资料 |
| --- | --- | --- |
| Amazon 竞品月销量 | [导入包](examples/competitor-sales-declarative.flow) | [流程说明](docs/competitor-sales-flow.md) |
| Shopee 竞品月销量 | [导入包](examples/shopee-monthly-sales.flow) | [流程说明](docs/shopee-sales-flow.md) · [JSON 定义](examples/shopee-monthly-sales.json) |
| RPA 打开网页并读取标题 | [导入包](examples/browser-page-title.flow) | [JSON 定义](examples/browser-page-title.json)。预期标题为 `Example Domain`。 |
| 飞书订阅号图文草稿 | [导入包](examples/subscription-draft.flow) | [JSON 定义](examples/subscription-draft.json)。使用本地投稿缓存和封面保存图文草稿。 |
| 飞书投稿审核并保存草稿 | [导入包](examples/subscription-process.flow) | [JSON 定义](examples/subscription-process.json)。读取投稿和违禁词表，通过初审后保存草稿。 |

如果新包导入时出现 `Unsupported operator`，完全退出旧客户端，从当前源码重新运行 `npm run desktop` 后再导入。

## AI 协作手册

1. 读取 [设计技能](skills/autobot-flow-designer/SKILL.md)，根据现有资料确认输入、读取范围、业务规则、输出字段和验收样例。接口分页、缺数处理和写入键以响应样例及用户口径为依据。凭证使用 `{{secret.凭证名}}` 引用。
2. 输出顶层为 `{ "manifest": { ... }, "workflow": { "steps": [...] } }` 的 JSON。Manifest 声明 `id`、`version`、`schemaVersion`、`endpoints` 和可选的 `inputs`。流程升级沿用 ID 并更新版本。步骤按声明顺序运行，引用前序输出。
3. 业务规则写在 Flow 内。HTTP 使用 `http.read`，按实际接口配置游标、页码或偏移量。飞书使用 `bitable.read` 和 `bitable.upsert`，通过业务键匹配已有记录，再按飞书返回的 `record_id` 更新。转换使用 `records.map` 或 `records.transform`，复杂计算使用 JSONata。浏览器当前可用 `browser.open` 和 `browser.title`，在 manifest 声明对应的 HTTPS 端点。字段定义和允许值以 [流程校验器](src/flow/workflow.ts) 与 [输入定义](src/flow/inputs.ts) 为准。
4. 在项目根目录运行下列命令。输出路径须为尚不存在的 `.flow` 文件，打包器会重新导入成品校验。用样例核对业务结果，条件具备时在客户端做只读预览。交付 JSON、流程包和验证结果。

```sh
node scripts/pack-flow.mjs path/to/definition.json path/to/output.flow
```

## 订阅号投稿审核

在 Autobot 中导入 [投稿审核并保存草稿 Flow](examples/subscription-process.flow)，订阅号后台地址默认指向 demo，草稿默认使用当前 Flow 包内嵌的占位封面。可填写自定义封面文件的绝对路径。草稿作者自动使用投稿表「创建人」的姓名。可填写投稿记录 ID 限定本次处理范围，留空则扫描投稿视图中的待审记录。只读预览显示拟审核结果。正式执行时，先完成本批次所有待审投稿的违禁词审核，再统一为通过项保存草稿，最后回写审核结果。命中违禁词的投稿写为「AI初审未通过」，确认草稿已保存的投稿写为「待人工复核」。草稿失败时保留原状态。重试时会复用本机已确认的草稿，遇到结果不明的上次保存会提示先人工核对。

Flow v1.4.0 的作者栏格式为「投稿人：姓名」，正文末尾插入固定署名与投稿邀请。封面用标题和「意向栏目」生成。在凭证页保存 `image_url`、`image_model` 和 `image_ak`。接口支持 HTTP(S) 和 OpenAI 兼容的图片生成协议，须返回 `data[0].b64_json` 中的 PNG 或 JPG。上传前裁剪为 1280 × 720，生图失败的投稿保留待审。

Autobot 内置 `lark-cli`。导入流程后在「凭证」页保存 `SUBSCRIPTION_APP` 的飞书 App ID 和 App Secret。客户端用 `tenant_access_token` 读写多维表并下载附件。飞书文档正文通过 `autobot-subscription` 配置的 `user_access_token` 读取。首次处理文档链接时，需用内置 CLI 绑定该配置并执行 `--profile autobot-subscription auth login --scope "offline_access wiki:node:read docx:document:readonly"`。请为应用开通所需 API 权限，并让应用可访问投稿知识库、多维表格。授权用户须能读取投稿文档。 客户端运行前会验证用户凭证，内置 CLI 会在续期凭证有效时自动续期。初次授权或凭证失效时，手动运行会打开浏览器完成授权。投稿表需要可编辑，附件需要可下载。Chrome 仍需登录有订阅号管理权限的账号并连接 OpenCLI Browser Bridge。

投稿表和视图、字段映射、投稿方式、状态、评语、封面来源与控件以及执行顺序由 Flow 定义中的 `workflow.steps[0].config` 声明。打包时，`config.cover.assetFile` 指向的 PNG 会嵌入包里。在支持这套配置的客户端上，更改这些定义后重新打包并导入即可。客户端提供飞书应用凭证、正文解析、违禁词匹配、浏览器草稿保存和回写能力。流程校验会确保整批审核先于保存和回写。

在项目根目录运行以下命令时，脚本从 `.env` 读取 `SUBSCRIPTION_APP_ID` 和 `SUBSCRIPTION_APP_SECRET`，同样以应用身份调用飞书 API。

```sh
npm run subscription:review -- --inspect
npm run subscription:review -- --markdown
npm run subscription:review -- --apply
```

- `--inspect` 查看投稿表和违禁词表的字段与审核选项。若实际名称不同，可以用脚本中的 `SUBSCRIPTION_*_FIELD`、`SUBSCRIPTION_PASS_STATUS`、`SUBSCRIPTION_REJECT_STATUS` 和 `SUBSCRIPTION_PENDING_STATUS` 配置。待审核状态以逗号分隔，空状态也会进入审核。
- 默认运行只读预览，`--markdown` 在 JSON 结果中附带正文。追加 `--record <记录ID>` 可限定记录，可重复指定。正式运行时，`--apply` 只更新审核状态和反馈评语。
- 待 AI 初审的投稿通过后进入「待人工复核」，命中违禁词时进入「不录用」。审核对标题和解析后的正文做 Unicode 归一化及忽略大小写的子串匹配，保留 Markdown 链接的显示文字并跳过 HTTP(S) 地址。无法读取正文的记录会报告错误并保留原审核状态。DOCX、Markdown 和 UTF-8 文本附件由客户端依赖解析。旧版 DOC 的纯文本提取依赖 macOS 的 `textutil`，PDF 纯文本提取依赖 `pdftotext`。
- 应用须有权读取投稿表、违禁词表和投稿文档，能够下载附件并编辑投稿审核字段。
- `npm run subscription:review -- --auth-check` 检查应用凭证能否访问投稿多维表格。

### 保存订阅号图文草稿

Chrome 需登录飞书并连接 OpenCLI Browser Bridge。传入订阅号「新建内容」后台地址、含 `title` 和 `markdown` 的投稿缓存、作者和封面文件。飞书文档投稿优先用缓存的原文链接逐屏加载、复制并核对正文，原文访问、加载或完整性校验失败时使用 Markdown 富文本渲染。重新缓存 Word（DOCX）投稿会提取格式与内嵌图片，保存时通过编辑器逐张上传。飞书要求新草稿的封面为 10 MB 以内的 PNG 或 JPG。

在当前源码启动的 Autobot 客户端中导入 [订阅号图文草稿 Flow](examples/subscription-draft.flow)。参数页填写投稿缓存 JSON 和封面的本机绝对路径，以及作者。后台地址默认指向 demo 订阅号，可改为其他订阅号的「新建内容」地址。只读预览检查输入并返回标题和作者。正式执行会在后台创建图文草稿。

```sh
npm run subscription:draft -- \
  --url 'https://oa.feishu.cn/subscriptions/admin/account-admin/7710139273966865666/article-card' \
  --article .autobot-subscription/reczz28cwbZIpmey.json \
  --author '自动化测试' \
  --cover .autobot-subscription/test-cover.png
```

脚本点击「保存」，重新打开草稿核对正文、格式结构与图片地址，并在内容管理中确认草稿状态。传入 `--draft-id <草稿ID>` 可更新同名草稿的正文并复用封面。若保存结果未确认，先核对「未发送」列表再重试。

## 开发手册

```sh
npm ci
npm run desktop
npm run check
```

`npm run check` 执行格式检查、Lint、TypeScript 检查、渲染端构建和测试。可单独运行 `npm test`。改动主进程、预加载脚本或流程执行器后，完全退出客户端再启动，确保加载新代码。

| 路径 | 职责 |
| --- | --- |
| [src/desktop/](src/desktop/) | Electron 主进程、IPC 和 Vue 界面 |
| [src/flow/](src/flow/) | 流程声明校验、参数解析、JSONata 和流程包编解码 |
| [src/runtime/](src/runtime/) | 步骤执行、分页、OpenCLI 调用和服务绑定 |
| [src/integrations/](src/integrations/) | HTTP、飞书多维表和 OpenCLI 对接 |
| [src/storage/](src/storage/) | SQLite 运行记录和步骤结果 |
| [examples/](examples/) · [test/](test/) | 可导入样例及自动化验证 |

扩展运行时算子时，同步核对定义校验、执行、凭证绑定及结果展示。可用既有 API 样例验证只读预览和重复写入，用浏览器标题样例验证 RPA。架构与阶段计划见 [项目设计](docs/base.md)。

在仓库根目录运行 [build.sh](build.sh) 构建安装包。需要 Node.js 24 或更新版本，构建时会安装依赖并校验目标平台的内置 `lark-cli`。

- Windows x64 在 Git Bash 中执行 `./build.sh windows`，生成 NSIS 安装包。
- macOS 执行 `./build.sh mac`，生成与当前 Node.js 架构一致的 DMG 安装包。

省略参数会自动选择当前平台。产物位于 `dist/`。
