import { useMemo, useState } from 'react'
import { Check, Search } from 'lucide-react'
import type { BusinessAccount, SellerDateFilter } from '@/api/data_analysis'
import { SELLER_DATE_TYPES } from './sellerMetrics'

export interface OverviewAccount extends BusinessAccount {
  color: string
}

export function useAccountSelection(accounts: OverviewAccount[]) {
  const [hiddenIds, setHiddenIds] = useState<Set<number>>(() => new Set())
  const selected = useMemo(() => accounts.filter((account) => !hiddenIds.has(account.id)), [accounts, hiddenIds])
  const toggle = (id: number) => setHiddenIds((previous) => {
    const next = new Set(previous)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  return { selected, hiddenIds, toggle, selectAll: () => setHiddenIds(new Set()) }
}

export function AccountLabels({ accounts, selection }: {
  accounts: OverviewAccount[]
  selection: ReturnType<typeof useAccountSelection>
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matches = accounts.filter((account) =>
    account.name.toLowerCase().includes(query) || account.account_id.toLowerCase().includes(query),
  )

  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200/80 bg-slate-50/60 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/50">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        <span className="font-semibold">账号</span>
        <span className="tabular-nums text-slate-500 dark:text-slate-400">已选 {selection.selected.length}/{accounts.length}</span>
        {selection.selected.length !== accounts.length && (
          <button type="button" onClick={selection.selectAll} className="font-medium text-blue-600 hover:underline dark:text-blue-400">全选</button>
        )}
        {accounts.length > 8 && (
          <label className="ml-auto flex items-center gap-1.5 text-slate-500">
            <Search size={13} />
            <input aria-label="搜索账号" placeholder="搜索账号" value={search} onChange={(event) => setSearch(event.target.value)}
              className="w-28 rounded-md border border-slate-200 bg-white px-2 py-1 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200" />
          </label>
        )}
      </div>
      <div data-overview-export-expand className="flex max-h-24 min-w-0 flex-wrap items-start gap-1.5 overflow-y-auto">
        {matches.map((account) => {
          const active = !selection.hiddenIds.has(account.id)
          return (
            <button type="button" key={account.id} aria-pressed={active} title={account.account_id} onClick={() => selection.toggle(account.id)}
              className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-blue-500 ${active
                ? 'border-slate-200 bg-white text-slate-700 shadow-sm hover:border-blue-300 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:border-blue-600'
                : 'border-dashed border-slate-200 text-slate-500 hover:border-slate-400 dark:border-slate-700 dark:text-slate-400'}`}>
              <span className="inline-grid size-3.5 shrink-0 place-items-center rounded-full" style={{ backgroundColor: active ? account.color : 'transparent', border: `1px solid ${account.color}` }}>
                {active && <Check size={10} strokeWidth={3} className="text-white" />}
              </span>
              <span className="truncate">{account.name}</span>
            </button>
          )
        })}
        {!matches.length && <span className="text-xs text-slate-500">未找到匹配的账号</span>}
      </div>
    </div>
  )
}

export type DateChoice = { type: SellerDateFilter['date_type']; start: string; end: string }
export const DEFAULT_DATES: DateChoice = { type: 'recent7d', start: '', end: '' }

export function OverviewDatePicker({ label, value, onChange }: {
  label: string
  value: DateChoice
  onChange: (value: DateChoice) => void
}) {
  const [mode, setMode] = useState(value.type)
  const [start, setStart] = useState(value.start)
  const [end, setEnd] = useState(value.end)
  return (
    <div role="group" aria-label={label} className="space-y-2">
      <div className="inline-flex flex-wrap gap-0.5 rounded-lg border border-slate-200/80 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
        {SELLER_DATE_TYPES.map(({ value: type, label: caption }) => (
          <button key={type} type="button" aria-pressed={type === mode}
            className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${type === mode
              ? 'bg-white text-blue-700 shadow-sm ring-1 ring-slate-200/70 dark:bg-slate-700 dark:text-blue-200 dark:ring-slate-600'
              : 'text-slate-600 hover:text-blue-600 dark:text-slate-300'}`}
            onClick={() => {
              setMode(type)
              if (type !== 'customDate') onChange({ type, start: '', end: '' })
            }}>{caption}</button>
        ))}
      </div>
      {mode === 'customDate' && (
        <form className="flex flex-wrap items-center gap-1.5" onSubmit={(event) => {
          event.preventDefault()
          if (start && end && start <= end) onChange({ type: mode, start, end })
        }}>
          <input aria-label="开始日期" type="date" value={start} max={end || undefined} onChange={(event) => setStart(event.target.value)} required className="input min-w-0 text-xs" />
          <span className="text-xs text-slate-500">至</span>
          <input aria-label="结束日期" type="date" value={end} min={start || undefined} onChange={(event) => setEnd(event.target.value)} required className="input min-w-0 text-xs" />
          <button type="submit" className="rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-700">应用</button>
        </form>
      )}
    </div>
  )
}
