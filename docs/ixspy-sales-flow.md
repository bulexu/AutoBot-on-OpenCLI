# ixspy 速卖通竞品月销量

导入 examples/ixspy-monthly-sales.flow。凭证 ixspy-authorization 填写完整的 Bearer API_KEY，另绑定飞书 App ID 和 App Secret。月份留空时按运行时本机当前月份取值，明确保存月份后使用保存值。

流程读取竞品库视图 vew5FToYu9，仅处理监控中记录，拆分多个产品 ID。读取目标月前一天到月末的趋势。当前月份截止当天。月销量取最后有效累计销量减上月末累计销量，单价取最后有效 USD 价格，销额估算为月销量乘该单价。流程 1.1.0 每次运行通过 https://meta.magene.cn/mcp 的 today_fxrate 获取 USD/CNY 当日汇率。明细单价保持 USD，汇率写入「汇率」，明细销额、汇总销额和汇总客单价换算为 CNY。历史月份也使用运行当天汇率。目标表沿用现有「国内线上」字段名。

累计值为近一年销量，因此差额属于估算。累计值下降、接口业务失败和缺少上月末基准时跳过记录。月末数据尚未更新时，明细使用最新数据并告警，受影响的产品组跳过汇总。明细按月份、平台、产品 ID 匹配，汇总按月份、产品名、产品线、公司匹配，实际更新使用已有记录的 record_id。

已验证飞书表字段和模拟数据计算。已用真实 ixspy 和 MCP 汇率完成只读预览，未执行飞书正式写入。

官方接口文档 https://open.ixspy.com/#/aliexpress/product-trends
