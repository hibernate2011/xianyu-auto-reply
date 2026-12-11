import type { LucideIcon } from 'lucide-react'
import type { OverviewAccount } from './BusinessFilters'

export const overviewPanelStyle = 'min-w-0 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900 sm:p-5'

const iconStyles = {
  blue: 'bg-blue-50 text-blue-700 dark:!bg-blue-950 dark:!text-blue-300',
  teal: 'bg-teal-50 text-teal-700 dark:bg-teal-950 dark:text-teal-300',
  indigo: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
}

export function OverviewSectionTitle({ id, title, icon: Icon, tone }: {
  id: string
  title: string
  icon: LucideIcon
  tone: keyof typeof iconStyles
}) {
  return (
    <h2 id={id} className="flex items-center gap-2.5 text-base font-semibold tracking-tight">
      <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${iconStyles[tone]}`}>
        <Icon size={18} aria-hidden="true" />
      </span>
      {title}
    </h2>
  )
}

export function AccountBar({ account, value, maximum, label, compact = false }: {
  account: OverviewAccount
  value: number | null
  maximum: number
  label: string
  compact?: boolean
}) {
  const width = value !== null && maximum > 0 ? 100 * Math.max(0, value) / maximum : 0
  const tone = value === null ? 'text-slate-400' : 'text-slate-700 dark:text-slate-200'
  return (
    <span title={`${account.name} · ${label}`}
      className={`grid min-w-0 items-center gap-1.5 ${compact
        ? 'grid-cols-[minmax(0,4.25rem)_minmax(1.1rem,1fr)_minmax(1.2rem,auto)] text-[11px] leading-[14px]'
        : 'grid-cols-[minmax(0,1fr)_minmax(2rem,2fr)_auto] gap-x-3 text-xs'}`}>
      <span className="flex min-w-0 items-center gap-1.5 font-medium text-slate-600 dark:text-slate-300">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />
        <span className="truncate">{account.name}</span>
      </span>
      <span aria-hidden="true" className={`relative overflow-hidden rounded-full ${compact ? 'h-1.5' : 'h-2.5'} ${value === null
        ? 'border border-dashed border-slate-300 dark:border-slate-600'
        : 'bg-slate-100 dark:bg-slate-800'}`}>
        {width > 0 && <span className="block h-full min-w-[2px] rounded-full" style={{ width: `${width}%`, backgroundColor: account.color }} />}
      </span>
      <span className={`max-w-[6rem] truncate text-right font-semibold tabular-nums ${tone}`}>{label}</span>
    </span>
  )
}
