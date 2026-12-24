import type { Manifest, Workflow } from '../src/flow/workflow.ts';

export const todayFxRateEndpoint: Manifest['endpoints'][number] = {
  method: 'POST',
  origin: 'https://meta.magene.cn',
  path: '/mcp',
};

// Compose existing read and transform operators for site lists that use 国家 as their key.
export function todaySiteFxRateSteps(currencyExpression: string): Workflow['steps'] {
  return [
    {
      id: 'fxRequests',
      op: 'records.transform',
      sources: ['siteRates'],
      expression: `(
  $sites := sources.siteRates;
  $rows := $sites.(
    $site := $;
    $country := 国家;
    $coin := ${currencyExpression};
    $type($country) = "string" and $trim($country) != "" and
      $count($sites[国家 = $country]) = 1 and $contains($coin, /^[A-Z]{3}$/)
      ? {"site": $site, "coin": $coin}
      : {"warning": ($country ?? "未命名站点") & "：站点名称重复、缺失或币种无效，已跳过"}
  );
  $currencies := $distinct($rows.coin);
  {"records": [$map($currencies, function($coin) {{
    "coin": $coin,
    "sites": [$rows[coin = $coin].site],
    "params": {"name": "today_fxrate", "arguments": {"fromcoin": $coin, "tocoin": "CNY"}}
  }})], "warnings": [$rows.warning]}
)`,
    },
    {
      id: 'fxCall',
      op: 'http.read',
      url: 'https://meta.magene.cn/mcp',
      method: 'POST',
      readOnly: true,
      mcpSession: true,
      from: 'fxRequests',
      recordsPath: '$',
      responseMode: 'exchange',
      previewInputLimit: 'source',
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call' },
      bind: { body: { params: 'params' } },
    },
    {
      id: 'rates',
      op: 'records.transform',
      sources: ['fxCall'],
      expression: String.raw`(
  $rows := sources.fxCall.(
    $r := response.result;
    $coin := input.coin;
    $text := $r.content[0].text;
    $d := $r.structuredContent ?? ($type($text) = "string" ? $parseJSON($text));
    $money := $d.data.money;
    $rate := $type($money) = "number" or ($type($money) = "string" and
      $contains($trim($money), /^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/)) ? $number($money);
    ($r.isError ?? false) = false and $d.code = 0 and $d.data.fromcoin = $coin and
      $d.data.tocoin = "CNY" and $rate > 0
      ? input.sites.$merge([$, {"汇率": $rate}])
      : {"warning": $coin & "/CNY：当天汇率查询失败或结果无效，已跳过相关站点"}
  );
  {"records": [$rows[$not($exists(warning))]], "warnings": [$rows.warning]}
)`,
    },
  ];
}
