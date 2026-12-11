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
  const selection = useAccountSelection(accounts)
  const { selected } = selection
  const [dates, setDates] = useState(DEFAULT_DATES)
  const [metricName, setMetricName] = useState(SELLER_METRICS[0].name)
  const [metricLayout, setMetricLayout] = useState<MetricLayout>()
  const [refresh, setRefresh] = useState(0)
  const handledRefresh = useRef(0)
  const [refreshing, setRefreshing] = useState(false)
  const [data, setData] = useState<{ key: string; summaries: Record<number, BusinessSeller['summary']> }>()
  const layout = metricLayout ?? (accounts.length >= 6 ? 'stacked' : 'bars')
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

  const successful = selected.filter(({ id }) => summaries[id] != null).length
  const pending = selected.filter(({ id }) => summaries[id] === undefined).length
  const unavailable = selected.filter(({ id }) => summaries[id] === null)
  const metricStats = useMemo(() => {
    const byAccount = selected.map(({ id }) => {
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
  }, [selected, summaries])
  const { series, graphWithGaps } = useMemo(() => {
    const days = new Map<string, TrendDay>()
    const series = selected.filter(({ id }) => {
      let hasValues = false
      for (const point of summaries[id]?.graphDataList ?? []) {
        if (typeof point.ds !== 'string') continue
        const date = chartDate(point.ds)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
        const row = days.get(date) ?? { date }
        for (const name of group.metrics) {
          const value = metricValue(point[name])
          row[trendKey(id, name)] = value
          hasValues ||= value !== null
        }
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
  }, [group, selected, summaries])

  return (
    <section aria-labelledby="seller-overview-heading" className={overviewPanelStyle}>
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <OverviewSectionTitle id="seller-overview-heading" title="经营数据" icon={Activity} tone="blue" />
        <div className="flex items-start gap-2">
          <OverviewDatePicker label="经营数据日期" value={dates} onChange={setDates} />
          <button type="button" aria-label="刷新经营数据" title="刷新经营数据" onClick={() => setRefresh((n) => n + 1)} disabled={refreshing} data-overview-export-ignore
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-50 hover:text-blue-600 disabled:opacity-60 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
            <RefreshCw size={15} aria-hidden="true" className={refreshing || pending > 0 ? 'motion-safe:animate-spin' : ''} />
          </button>
        </div>
      </header>
      <AccountLabels accounts={accounts} selection={selection} />
      {selected.length > 0 && successful < selected.length && (
        <p role="status" className="mb-3 break-words rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
          已获取 {successful}/{selected.length} 个账号
          {pending > 0 && ` · ${pending} 个加载中`}
          {unavailable.length > 0 && (
            <span title={unavailable.map(({ name }) => name).join('、')} className="text-amber-700 dark:text-amber-300">
              { ` · ${unavailable.length} 个暂不可用：${unavailable.map(({ name }) => name).join('、')}` }
            </span>
          )}
        </p>
      )}
      {!selected.length ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 py-16 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800/35 dark:text-slate-400">请选择要查看的账号</p>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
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
            <div data-overview-export-expand data-overview-export-metrics
              className="grid snap-x snap-mandatory auto-cols-[minmax(12rem,74%)] grid-flow-col grid-rows-2 gap-2 overflow-x-auto p-2.5 [scrollbar-width:thin] sm:snap-none sm:grid-flow-row sm:grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] sm:grid-rows-none lg:max-h-[42rem] lg:overflow-y-auto">
              {SELLER_METRICS.map((item, index) => (
                <div key={item.name} className="min-w-0 snap-start [scroll-margin-inline:0.625rem]">
                  <SellerMetricCard metric={item} stats={metricStats[index]} accounts={selected}
                    layout={layout} active={metricName === item.name} onSelect={setMetricName} />
                </div>
              ))}
            </div>
          </section>
          <SellerTrendChart group={group} metrics={groupMetrics} metric={metricName} series={series}
            data={graphWithGaps} pending={pending > 0} onMetricChange={setMetricName} />
        </div>
      )}
    </section>
  )
}
