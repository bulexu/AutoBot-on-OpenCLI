# 声明式 API Flow

可用通用算子以 src/flow/workflow.ts 为准：http.read、bitable.read、bitable.upsert、records.map、records.transform；浏览器声明式仅 browser.open/browser.title。禁止为新业务引入 competitor.monthly 等专用算子。复杂行为改用 script.run，详见脚本协议。

- 步骤 ID 唯一，只引用前序输出。manifest.endpoints 按 GET/POST、origin、path 明确声明。POST 读取需确认只读语义并设 readOnly:true。
- 请求头引用 `{{secret.name}}`，不要填真实值。inputs 由 manifest 声明，数字限流参数配置合法 min/max。
- http.read 的 parameters 绑定全局输入，bind 绑定 from 指定的前序记录。responseMode:"exchange" 保留 input/response 或 error 的关联；不能把响应封装记录数当作有效商品数。
- 分页按真实响应配置 cursor/page/offset，各自起点、字段、请求位置及结束条件不能套固定模板。exchange 分页必须有 maxPages。检查空页、重复页、total 不一致、上限耗尽、业务失败和限流。
- mcpSession:true 用于需要初始化会话的 MCP HTTP 调用；不要假定所有 MCP 都同一响应结构。先核对接口版本和返回样例。
- records.transform 用 JSONata 返回 {records:[...],warnings?:[...]}。注意单元素数组退化、字符串数字、缺值与零值区别、日期/时区、货币换算口径。不要把年累计销量差当准确月销量、把父体销量复制到多个子体。
- bitable.read 使用真实 baseToken/table/view。Upsert 明确业务键或 keyExpression；已有行实际按 record_id 更新，不新造 record_id。先核对字段类型、可写性、链接格式、单选项和关联字段。
- 缺数和异常按项处理，保留可用结果并明确部分完成；汇总是否允许不完整组由业务确认。写入支持幂等，不能靠每次清表避免重复。
- 单次请求超时与整条流程运行时长是不同限制。当前桌面任务串行排队，无流程总超时。外部服务限流由 Flow 处理，避免无限重试。

查看当前例子的字段名与真实接口文档，不从业务样例推导通用 API 参数。接口未确定前只交付明确标记的草案。
