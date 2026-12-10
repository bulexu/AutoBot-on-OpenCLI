# 通用脚本 Flow 协议

以仓库 `src/runtime/script-worker.ts`、`src/runtime/opencli-runner.ts`、`src/flow/workflow.ts` 为准。

## 定义与打包

script.run 当前必须是 workflow 中唯一一步；多阶段业务在脚本中编排。字段：

- id、op:"script.run"、entry（如 scripts/worker.mjs）。
- files：包内相对路径 → UTF-8 源码字符串。入口必须存在；禁止路径穿越、绝对路径及覆盖 src、node_modules、package.json。单个 manifest/workflow JSON 上限各1 MiB，整个 ZIP 有大小限制，勿嵌入大文件。
- sourceDirectory：仅为打包器的源目录选项，不是运行时字段。相对 definition.json 解析，打包时只收集目录第一层 `.mjs`，放入 scripts/；不递归、不收集任意资源。需要其他文本资源可直接放进 files；二进制应按明确方式内嵌配置并注意大小，不能假设 ZIP 支持任意附件。
- argv：CLI flag → manifest.inputs.key。空值不传；其他值转字符串。布尔 false 仍传为 --flag=false，脚本应自行正确解析，不能按字符串真假判断。
- credentials：数组，每项 name、label、origin；桌面按该声明展示并加密保存。
- env：变量名 → {credential:"已声明凭证名"} 或 {value:"固定非机密值"}，二选一。不要覆盖执行器上下文变量。
- config：随包 JSON，通过 stdin 发送；不是命令行参数，脚本自行读取、解析与校验。

所有凭证只映射必要项。运行时未必预先验证非空，脚本须在发请求前验证。凭证名和顺序改变可能影响旧配置，升级时核对凭证绑定兼容性。

## 进程协议

运行在单独的 Node/Electron Node 进程、独立临时工作目录。stdout 只能输出一次最终 JSON，日志用 stderr：

```json
{"ok":true,"data":{"report":[{"recordId":"业务ID","title":"可定位的名称","status":"业务结果"}],"warnings":[]}}
```

失败使用 `{ok:false,error:{code:"UPPER_SNAKE_CASE",message:"脱敏诊断"}}` 并设置非零退出码。不得输出凭证或完整请求头。JSON 以外的 stdout 会破坏解析。

report 行可含 error；行失败必须暴露给用户，不能吞错后报告全成功。可输出 stages 数组，每项 id、rows、failed、durationMs；id 唯一且稳定。通用结果没有 report 时将整个 data 当一行。outsideView 非空会生成告警。

环境变量：AUTOBOT_FLOW_MODE=preview/replay；preview 另追加 --preview。AUTOBOT_FLOW_INTERACTIVE 标识是否手动执行。AUTOBOT_FLOW_STATE 为可持久化目录，业务状态应放入自己的命名空间，不能覆盖其他 Flow。AUTOBOT_USER_HOME 是真实用户目录，进程 HOME 可能是隔离 profile。AUTOBOT_OPENCLI_ENTRY/PREFIX 提供打包版 OpenCLI 路径和启动前缀，不要假定系统已安装 opencli。

临时模块目录运行后删除；不要把回执放在源码目录。草稿/外部写入用明确业务键及已确认回执避免重复，成功确认后才能更新成功状态。结果不明时停止该项并明确诊断。

## 公共 SDK 和依赖

客户端提供共享 src/ 与已安装 node_modules。只用当前 package.json 中存在且打包后可用的依赖，不在运行时 npm install。源码工作目录采用 `../../src/...`，打包器会将该形式改写为包内 `../src/...`。在加入调用前查看真实函数签名，例如：

- src/integrations/llm-chat.mjs：completeChat({endpoint,model,apiKey,messages})，返回文本。
- src/integrations/image-generation.mjs：generateImage({endpoint,model,apiKey,prompt,size,quality})，返回 {bytes,mime}，解析 b64_json。
- src/integrations/feishu-fields.ts：tenantToken 等公共身份能力。
- src/integrations/lark-user-auth.ts：ensureLarkDocumentAuthorization，profile/scopes/home 由 Flow 传入；需要授权时的交互由 Flow 实现，定时任务不得静默发起人工授权。
- src/runtime/call-stats.mjs：公共调用统计；按现有代码查看如何复用。

SDK 是已实现的模块，不存在统一 `sdk.*` 虚拟对象。不要硬编码作者机器绝对路径。业务内容、授权流程选择、OpenCLI 页面选择器和回执策略不应回迁客户端。

## API / AI / RPA 行为

模型提示词和响应格式约定在 Flow 中；返回必须校验，字数、JSON结构等不合格可以有界重试。完整服务错误可按授权保存诊断，用户日志应脱敏。不要通过改写请求绕过服务限制；明确报错并按业务约定处理。

RPA 先用本机已安装 OpenCLI 帮助核对命令，检查浏览器连接和实际后台权限。UAT 授权与 Chrome 后台登录权限是两个身份，不能互相代替。绑定并验证目标页面，避免按不确定坐标操作或盲目重复点击保存。失败不要擅自删除回执。

脚本有本机代码执行权限，不是沙箱。preview 不会自动阻止写入，必须由源码显式分支保证；只读时不得写表、建草稿、发布、改变业务回执或状态。端点声明不是脚本网络防火墙，不可夸大其隔离效果。
