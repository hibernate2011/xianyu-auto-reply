import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, RefreshCw } from 'lucide-react'
import type { BusinessSeller } from '@/api/data_analysis'
import { AccountLabels, DEFAULT_DATES, OverviewDatePicker, useAccountSelection, type OverviewAccount } from './BusinessFilters'
import { metricValue, SELLER_METRIC_GROUPS, SELLER_METRICS, trendKey } from './sellerMetrics'
import { getBusinessOverviewCache, sellerDateKey } from './businessOverviewCache'
import { OverviewSectionTitle, overviewPanelStyle } from './BusinessChartUI'
import { SellerMetricCard, SellerTrendChart, type MetricLayout, type TrendDay } from './BusinessSellerCharts'

const BATCH_SIZE = 6

function chartDate(value: string) {
  return /^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : value
}

export function BusinessSellerPanel({ accounts }: { accounts: OverviewAccount[] }) {
  const cache = getBusinessOverviewCache()
  const [dates, setDates] = useState(DEFAULT_DATES)
  const [metricName, setMetricName] = useState(SELLER_METRICS[0].name)
  const [metricLayout, setMetricLayout] = useState<MetricLayout>()
  const [refresh, setRefresh] = useState(0)
  const handledRefresh = useRef(0)
  const [refreshing, setRefreshing] = useState(false)
  const [data, setData] = useState<{ key: string; summaries: Record<number, BusinessSeller['summary']> }>()
  const metric = SELLER_METRICS.find((item) => item.name === metricName) ?? SELLER_METRICS[0]
  const group = SELLER_METRIC_GROUPS.find((item) => item.metrics.includes(metricName)) ?? SELLER_METRIC_GROUPS[0]
  const groupMetrics = useMemo(() => SELLER_METRICS.filter((item) => group.metrics.includes(item.name)), [group])
  const { type, start, end } = dates
  const filter = useMemo(() => ({
    date_type: type,
    date_range: type === 'customDate' ? `${start.replace(/-/g, '')}|${end.replace(/-/g, '')}` : '',
  }), [type, start, end])
  const dateKey = sellerDateKey(filter)
  const accountKey = accounts.map(({ id }) => id).join(',')
  const accountIds = useMemo(() => accountKey.split(',').filter(Boolean).map(Number), [accountKey])
  const queryKey = `${dateKey}:${accountKey}`
  const cached = useMemo(() => {
    const snapshot: Record<number, BusinessSeller['summary']> = {}
    for (const id of accountIds) {
      const value = cache.readSeller(dateKey, id)
      if (value !== undefined) snapshot[id] = value
    }
    return snapshot
  }, [accountIds, cache, dateKey])
  const summaries = data?.key === queryKey ? data.summaries : cached
  const unavailable = useMemo(() => accounts.filter(({ id }) => summaries[id] === null), [accounts, summaries])
  const disabledIds = useMemo(() => new Set(unavailable.map(({ id }) => id)), [unavailable])
  const selection = useAccountSelection(accounts, disabledIds)
  const { selected, selectableCount } = selection
  const chartAccounts = useMemo(() => selected.filter(({ id }) => summaries[id] != null), [selected, summaries])
  const pending = selected.length - chartAccounts.length
  const layout = metricLayout ?? (selectableCount >= 6 ? 'stacked' : 'bars')

  useEffect(() => {
    let active = true
    const force = refresh !== handledRefresh.current
    handledRefresh.current = refresh
    const targets = force ? accountIds : accountIds.filter((id) => cache.readSeller(dateKey, id) === undefined)
    const cachedNow = Object.fromEntries(accountIds.flatMap((id) => {
      const value = cache.readSeller(dateKey, id)
      return value === undefined ? [] : [[id, value]]
    }))
    setData((previous) => (force && previous?.key === queryKey ? previous : { key: queryKey, summaries: cachedNow }))
    setRefreshing(force)
    const load = async () => {
      for (let offset = 0; offset < targets.length && active; offset += BATCH_SIZE) {
        const ids = targets.slice(offset, offset + BATCH_SIZE)
        const results = await cache.loadSellers(ids, filter, dateKey, force)
        if (!active) return
        setData((previous) => ({
          key: queryKey,
          summaries: {
            ...previous?.summaries,
            ...Object.fromEntries(results.map(({ account_pk, summary }) => [account_pk, summary])),
          },
        }))
      }
      if (active) setRefreshing(false)
    }
    void load()
    return () => { active = false }
  }, [accountIds, cache, dateKey, filter, queryKey, refresh])

  const metricStats = useMemo(() => {
    const byAccount = chartAccounts.map(({ id }) => {
      const values = new Map<string, number | null>()
      for (const item of summaries[id]?.bannerDataList ?? []) {
        if (!values.has(item.name)) values.set(item.name, metricValue(item.data))
      }
      return values
    })
    return SELLER_METRICS.map((item) => {
      const values = byAccount.map((metrics) => metrics.get(item.name) ?? null)
      let count = 0
      let sum = 0
      let maximum = 0
      for (const value of values) {
        if (value === null) continue
        count += 1
        sum += value
        maximum = Math.max(maximum, value)
      }
      return { values, count, total: count ? sum : null, maximum }
    })
  }, [chartAccounts, summaries])
  const { series, graphWithGaps } = useMemo(() => {
    const days = new Map<string, TrendDay>()
    const series = chartAccounts.filter(({ id }) => {
      const key = trendKey(id, metricName)
      let hasValues = false
      for (const point of summaries[id]?.graphDataList ?? []) {
        if (typeof point.ds !== 'string') continue
        const date = chartDate(point.ds)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
        const row = days.get(date) ?? { date }
        const value = metricValue(point[metricName])
        row[key] = value
        hasValues ||= value !== null
        days.set(date, row)
      }
      return hasValues
    })
    const graph = Array.from(days.values()).sort((left, right) => left.date.localeCompare(right.date))
    const graphWithGaps = graph.flatMap((row, index) => {
      const next = graph[index + 1]
      const day = Date.parse(row.date)
      if (!next || !Number.isFinite(day) || Date.parse(next.date) - day <= 86_400_000) return [row]
      return [row, { date: new Date(day + 86_400_000).toISOString().slice(0, 10) }]
    })
    return { series, graphWithGaps }
  }, [chartAccounts, metricName, summaries])

  const emptyMessage = !selectableCount ? '当前暂无可获取经营数据的账号' :
    pending > 0 ? '正在获取经营数据…' : '请选择要查看的账号'

  return (
    <section aria-labelledby="seller-overview-heading" className={overviewPanelStyle}>
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <OverviewSectionTitle id="seller-overview-heading" title="经营数据" icon={Activity} tone="blue" />
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">只有开通鱼小铺的账号才能获取经营数据。</p>
        </div>
        <div className="flex items-start gap-2">
          <OverviewDatePicker label="经营数据日期" value={dates} onChange={setDates} />
          <button type="button" aria-label="刷新经营数据" title="刷新经营数据" onClick={() => setRefresh((n) => n + 1)} disabled={refreshing} data-overview-export-ignore
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-50 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
            <RefreshCw size={15} aria-hidden="true" className={refreshing || pending > 0 ? 'motion-safe:animate-spin' : ''} />
          </button>
        </div>
      </header>
      <AccountLabels accounts={accounts} selection={selection} />
      {(pending > 0 || unavailable.length > 0) && (
        <p role="status" className="mb-3 break-words rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
          {pending > 0 && `已获取 ${chartAccounts.length}/${selected.length} 个已选账号 · ${pending} 个加载中`}
          {unavailable.length > 0 && (
            <span className="text-amber-700 dark:text-amber-300">
              {pending > 0 && ' · '}{unavailable.length} 个账号经营数据暂不可用（{unavailable.map(({ name }) => name).join('、')}）
            </span>
          )}
        </p>
      )}
      {!chartAccounts.length ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 py-16 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/35 dark:text-slate-400">{emptyMessage}</p>
      ) : (
        <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section aria-labelledby="business-seller-distribution-heading"
            className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/60 dark:border-slate-700 dark:bg-slate-800/35">
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200/80 px-4 py-3.5 dark:border-slate-700">
              <h3 id="business-seller-distribution-heading" className="text-sm font-semibold">各账号指标分布</h3>
              <div role="group" aria-label="指标分布样式" className="flex gap-1 text-xs">
                <button type="button" aria-pressed={layout === 'bars'} onClick={() => setMetricLayout('bars')}
                  className={`rounded-md px-2 py-1 ${layout === 'bars' ? 'bg-slate-200/70 font-semibold dark:bg-slate-700' : 'text-slate-500 dark:text-slate-400'}`}>逐账号横条</button>
                <button type="button" aria-pressed={layout === 'stacked'} onClick={() => setMetricLayout('stacked')}
                  className={`rounded-md px-2 py-1 ${layout === 'stacked' ? 'bg-slate-200/70 font-semibold dark:bg-slate-700' : 'text-slate-500 dark:text-slate-400'}`}>堆叠占比</button>
              </div>
            </header>
            <div className="grid grid-cols-2 gap-2 p-2.5">
              {SELLER_METRICS.map((item, index) => (
                <SellerMetricCard key={item.name} metric={item} stats={metricStats[index]} accounts={chartAccounts}
                  layout={layout} active={metricName === item.name} onSelect={setMetricName} />
              ))}
            </div>
          </section>
          <SellerTrendChart group={group} metrics={groupMetrics} metric={metric} series={series}
            data={graphWithGaps} pending={pending > 0} onMetricChange={setMetricName} />
        </div>
      )}
    </section>
  )
}
