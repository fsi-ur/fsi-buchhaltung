import { query } from '~/server/utils/db'
import { eventBookedInPeriod, loadSettlementAdjustments, type SettlementAdjustmentPart } from '~/server/utils/eventSettlements'
import { loadEventCostCentreSplits } from '~/server/utils/financeAnalysis/eventSplits'
import { roundFinanceCurrency, type FinanceAnalysisFilters } from '~/server/utils/financeAnalysis/filters'
import type {
  FinanceAnalysisMissingSettlement,
  FinanceAnalysisSettlementAdjustment,
  FinanceAnalysisSettlementBreakdownItem,
} from '~/types/financeAnalysis'

/** The adjustments per cost centre and sphere, by month — as the closing and the overviews need them. */
export function buildSettlementBreakdown(parts: SettlementAdjustmentPart[]): FinanceAnalysisSettlementBreakdownItem[] {
  const groups = new Map<string, FinanceAnalysisSettlementBreakdownItem>()
  const add = (groupType: 'costCentre' | 'sphere', id: number | null, code: string, name: string, part: SettlementAdjustmentPart) => {
    const monthKey = part.date.slice(0, 7)
    const key = [groupType, id ?? '-', monthKey].join('|')
    const current = groups.get(key) ?? {
      group_type: groupType, group_id: id, group_code: code, group_name: name, month_key: monthKey, revenue_adjustment: 0, cost_adjustment: 0,
    }
    current.revenue_adjustment = roundFinanceCurrency(current.revenue_adjustment + part.revenue_adjustment)
    current.cost_adjustment = roundFinanceCurrency(current.cost_adjustment + part.cost_adjustment)
    groups.set(key, current)
  }
  for (const part of parts) {
    add('costCentre', part.split?.cost_centre_id ?? null, part.split?.code ?? '', part.split?.name ?? '', part)
    add('sphere', part.split?.sphere_id ?? null, part.split?.sphere_code ?? '', part.split?.sphere_name ?? '', part)
  }
  return [...groups.values()].sort((left, right) => (
    left.group_type.localeCompare(right.group_type)
    || left.group_code.localeCompare(right.group_code)
    || left.group_name.localeCompare(right.group_name)
    || left.month_key.localeCompare(right.month_key)
  ))
}

/**
 * Adjustments of the final partner settlements that fall into the period. With a cost-centre
 * filter an event counts when one of its splits is selected — like its cash counts and bank positions.
 */
export async function loadFinanceAnalysisSettlementAdjustments(context: {
  filters: FinanceAnalysisFilters
  costCentreIds: number[]
}): Promise<{ adjustments: FinanceAnalysisSettlementAdjustment[], breakdown: FinanceAnalysisSettlementBreakdownItem[] }> {
  const adjustments = await loadSettlementAdjustments(context.filters, context.costCentreIds)
  if (!adjustments.length) return { adjustments: [], breakdown: [] }
  const splitsByEventId = await loadEventCostCentreSplits(adjustments.map(item => item.event_id))
  const selected = new Set(context.costCentreIds)
  const visible = adjustments
    .map(item => ({ ...item, cost_centres: splitsByEventId.get(item.event_id) ?? [] }))
    .filter(item => !selected.size || item.cost_centres.some(split => selected.has(split.cost_centre_id)))
  return {
    adjustments: visible.map(({ parts: _parts, ...item }) => item),
    breakdown: buildSettlementBreakdown(visible.flatMap(item => item.parts)),
  }
}

/**
 * Joint events over by today that ended in the period or have revenue or costs booked in it, without
 * a final settlement: the result still contains the partners' part. With a cost-centre filter only events of the selection.
 */
export async function loadFinanceAnalysisMissingSettlements(context: {
  filters: FinanceAnalysisFilters
  costCentreIds: number[]
}, today: string): Promise<FinanceAnalysisMissingSettlement[]> {
  const { startDate, endDate } = context.filters
  const bookedInPeriod = eventBookedInPeriod(context.filters)
  const costCentreFilter = context.costCentreIds.length
    ? `AND EXISTS (SELECT 1 FROM event_cost_centre_splits eccs WHERE eccs.event_id = e.id AND eccs.cost_centre_id IN (${context.costCentreIds.map(() => '?').join(', ')}))`
    : ''
  const rows = await query<any[]>(
    `SELECT e.id, e.name, e.ends_at, es.status
     FROM events e
     LEFT JOIN event_settlements es ON es.event_id = e.id
     WHERE e.is_joint_event = 1
       AND DATE(e.ends_at) <= ?
       AND (DATE(e.ends_at) BETWEEN ? AND ? OR ${bookedInPeriod.sql})
       AND (es.id IS NULL OR es.status <> 'final')
       ${costCentreFilter}
     ORDER BY e.ends_at ASC, e.id ASC`,
    [today, startDate, endDate, ...bookedInPeriod.params, ...context.costCentreIds],
  )
  return rows.map(row => ({
    event_id: Number(row.id),
    event_name: String(row.name),
    ends_at: String(row.ends_at),
    status: row.status === 'draft' ? 'draft' : null,
  }))
}
