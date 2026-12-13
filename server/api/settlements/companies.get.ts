import { defineEventHandler } from 'h3'
import { requirePermission } from '~/server/utils/api/guards'
import { internalError } from '~/server/utils/api/errors'
import { query } from '~/server/utils/db'
import type { EventSettlementCompany } from '~/types/eventSettlement'

export type GetSettlementCompaniesResponse =
  | { ok: true, companies: EventSettlementCompany[] }
  | { ok: false, error: string }

/**
 * The companies a settlement partner can be linked to. Only id and name, so whoever edits a
 * settlement can pick the partner without `companies.view` (which would expose addresses and IBANs).
 */
export default defineEventHandler(async (event): Promise<GetSettlementCompaniesResponse> => {
  const current = await requirePermission(event, 'settlements.edit')
  if (!current.ok) return current

  try {
    const rows = await query(`SELECT id, name FROM companies ORDER BY name ASC`) as EventSettlementCompany[]
    return { ok: true, companies: rows.map(row => ({ id: Number(row.id), name: row.name })) }
  } catch (err) {
    return internalError('Failed to load companies', err)
  }
})
