import { defineEventHandler } from 'h3'
import { requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam } from '~/server/utils/api/request'
import { internalError } from '~/server/utils/api/errors'
import { withAuditTransaction } from '~/server/utils/db'
import { fetchCashRegisterEventOverview, isCashRegisterConnected } from '~/server/utils/cashRegisterApi'
import { importRegisterIntoSettlement, loadSelfLabel, loadSettlementEvent, type RegisterImportSummary } from '~/server/utils/eventSettlements'
import { appTodayLocalDate } from '~/server/utils/time'

export type ImportRegisterResponse = { ok: true, summary: RegisterImportSummary } | { ok: false, error: string }

/** Takes the till's figures over into the settlement (first import or re-import, see mergeRegisterImport). */
export default defineEventHandler(async (event): Promise<ImportRegisterResponse> => {
  const current = await requirePermission(event, ['cash_register.manage', 'settlements.edit'], { requireAll: true })
  if (!current.ok) return current

  const eventId = getNumericRouteParam(event)
  if (!eventId) return { ok: false, error: 'Invalid event id' }
  if (!isCashRegisterConnected()) return { ok: false, error: 'Das Kassensystem ist nicht angebunden.' }

  const info = await loadSettlementEvent(eventId)
  if (!info) return { ok: false, error: 'Event not found' }

  const result = await fetchCashRegisterEventOverview(eventId, { locale: 'de', filters: {} })
  if (!result.ok) {
    return { ok: false, error: result.error === 'notConfigured' ? 'Die Verbindung zum Kassensystem ist nicht eingerichtet.' : 'Das Kassensystem ist nicht erreichbar oder hat ungültige Daten geliefert.' }
  }
  if (!result.linked) return { ok: false, error: 'Die Veranstaltung ist im Kassensystem nicht verknüpft.' }
  const source = result.view.settlementSource
  if (!source) return { ok: false, error: 'Das Kassensystem liefert noch keine Abrechnungsdaten. Bitte aktualisiere das Kassensystem.' }

  try {
    return await withAuditTransaction(current.user, async (conn) => {
      const selfLabel = await loadSelfLabel(conn)
      return importRegisterIntoSettlement(eventId, source, {
        selfLabel,
        settlementDate: await appTodayLocalDate(conn),
      }, Number(current.user.id), conn)
    })
  } catch (err) {
    return internalError('Failed to import register figures', err)
  }
})
