export function chartDaily(response, month) {
  if (!response || (response.error && Number(response.error.code) !== 0))
    throw new Error('ixspy 网页接口返回错误或登录已失效');
  const chart = response.data;
  const increments = chart?.order?.inc;
  const prices = chart?.price?.total;
  if (!increments || typeof increments !== 'object' || Array.isArray(increments))
    throw new Error('ixspy 响应缺少 order.inc');
  return Object.entries(increments)
    .filter(([date]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(month + '-'))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, inc]) => {
      if (inc === null || inc === '' || !Number.isFinite(Number(inc)))
        throw new Error('ixspy 日增量无效：' + date);
      return { date, inc: Number(inc), price: prices?.[date] };
    });
}
