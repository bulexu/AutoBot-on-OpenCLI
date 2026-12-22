# ixspy 网页图表 Flow

入口定义为 `../ixspy-monthly-sales.json`，客户端只执行通用 `script.run`。

- 运行需要已连接的 OpenCLI 浏览器及可访问 ixspy 的登录态。启动时使用配置中的 `authenticationProbeId` 请求 `/goods-chart`，验证返回结构后才读取竞品库和启动批量任务；失败提示重新登录。
- Cookie 仅由浏览器同源 `fetch(credentials: 'include')` 使用，不读取、导出或保存 Cookie 值。
- POST 表单为 `id=<商品ID>&time=365`。按月份过滤 `data.order.inc`，直接累加非负值，不再从累计销量二次求差。
- 价格仍取该月最后一个增量样本对应的 `data.price.total`，销额仍为销量 × 价格 × 原汇率。缺少价格或目标月数据时跳过并报告。
- 参数继续使用 `month`、`requestIntervalMs`；凭证保留 `lark-app-id`、`lark-app-secret`，不再需要 ixspy API Key。
- 内层配置保留原竞品过滤、商品去重、分组、明细及汇总业务键。预览只产生拟写入结果，真实写入仅在正式执行时调用原通用写入器。
- 返回窗口为接口实际提供的最近 365 天；窗口外月份不补零。跨缺失日期不会从累计值猜测日销量。

打包：

```sh
node scripts/pack-flow.mjs examples/ixspy-monthly-sales.json /tmp/ixspy-web.flow
```

已验证浏览器只读接口及单商品完整预览；未执行真实多维表写入，未验证 Windows 浏览器连接。
