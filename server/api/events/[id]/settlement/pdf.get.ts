import { defineEventHandler, setHeader } from 'h3'
import { PDFDocument } from 'pdf-lib'
import { hasPermission, requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam } from '~/server/utils/api/request'
import { acquireExportSlot } from '~/server/utils/documentExport/concurrency'
import { buildMergedDocumentExportPdf } from '~/server/utils/documentExport/pdf'
import type { DocumentExportContext } from '~/server/utils/documentExport/types'
import { loadSettlementAppendixItems, SETTLEMENT_APPENDIX_SOURCE } from '~/server/utils/eventSettlementAppendix'
import { buildEventSettlementPdf } from '~/server/utils/eventSettlementPdf'
import { loadSettlementEvent, loadSettlementWithContext } from '~/server/utils/eventSettlements'
import { getAssociationLogoForInvoice, getAssociationProfileForInvoice } from '~/server/utils/invoices'
import { appTodayLocalDate } from '~/server/utils/time'
import { DEFAULT_APP_NAME } from '~/shared/appName'

/**
 * The settlement document of a joint event, followed by the receipts behind the costs (ours only
 * when the caller may open receipt files; the partners' uploads always, as settlement files).
 */
export default defineEventHandler(async (event) => {
  const current = await requirePermission(event, 'settlements.view')
  if (!current.ok) return current

  const eventId = getNumericRouteParam(event)
  if (!eventId) return { ok: false as const, error: 'Invalid event id' }

  const info = await loadSettlementEvent(eventId)
  if (!info) return { ok: false as const, error: 'Event not found' }

  const slot = acquireExportSlot(Number(current.user.id))
  if (!slot.ok) return { ok: false as const, error: slot.error }

  try {
    const { settlement, context, calculation } = await loadSettlementWithContext(info, { canImportRegister: false })
    if (!settlement || !calculation) return { ok: false as const, error: 'Für diese Veranstaltung gibt es noch keine Abrechnung.' }

    const appendix = await loadSettlementAppendixItems({
      event: info,
      settlement,
      ownReceipts: context.own_receipts,
      includeOwnReceipts: hasPermission(current.user, ['files.view', 'receipts.view']),
    })
    if (!appendix.ok) return appendix

    let logo: DocumentExportContext['logo'] = null
    try {
      const attachedLogo = await getAssociationLogoForInvoice()
      if (attachedLogo) logo = { mimeType: attachedLogo.file.mime_type, data: attachedLogo.data }
    } catch {
      logo = null
    }
    const association = await getAssociationProfileForInvoice()
    const createdOn = await appTodayLocalDate()

    const main = buildEventSettlementPdf({
      event: info,
      settlement,
      calculation,
      ownReceipts: context.own_receipts,
      ownCosts: context.own_costs,
      association,
      logo,
      createdOn,
      appendixCount: appendix.items.length,
    })

    let pdf: Buffer = Buffer.from(main)
    if (appendix.items.length) {
      const appendixPdf = await buildMergedDocumentExportPdf({
        source: SETTLEMENT_APPENDIX_SOURCE,
        items: appendix.items,
        includeCover: false,
        context: { createdOn, association, logo, scope: appendix.scope },
      })
      const merged = await PDFDocument.load(main)
      const extra = await PDFDocument.load(appendixPdf)
      for (const page of await merged.copyPages(extra, extra.getPageIndices())) merged.addPage(page)
      merged.setTitle(`Abrechnung ${info.name}`)
      merged.setCreator(DEFAULT_APP_NAME)
      pdf = Buffer.from(await merged.save())
    }

    const fileName = `Abrechnung_${info.name.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'Veranstaltung'}.pdf`
    setHeader(event, 'Content-Type', 'application/pdf')
    setHeader(event, 'Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    return pdf
  } catch (err) {
    console.error('event settlement pdf failed', err)
    return { ok: false as const, error: 'Das PDF konnte nicht erstellt werden.' }
  } finally {
    slot.release()
  }
})
