import fs from 'fs/promises'
import { query } from '~/server/utils/db'
import { receiptDocumentExportSource } from '~/server/utils/documentExport/sources/receipts'
import type { DocumentExportItem, DocumentExportScope, DocumentExportSource } from '~/server/utils/documentExport/types'
import { SETTLEMENT_COST_ENTITY, type SettlementEventInfo } from '~/server/utils/eventSettlements'
import { formatMoney } from '~/server/utils/invoicePdf'
import { resolveStoredFilePath } from '~/server/utils/storedFilePath'
import { MAX_DOCUMENT_EXPORT_BYTES } from '~/shared/documentExport'
import type { EventSettlement, EventSettlementOwnReceipt } from '~/types/eventSettlement'
import { settlementCostGroups, settlementCostNumber } from '~/utils/eventSettlement'

/** The appendix behaves like a receipt export (placeholder pages, page normalizing). */
export const SETTLEMENT_APPENDIX_SOURCE: DocumentExportSource = {
  ...receiptDocumentExportSource,
  title: 'Belege zur Abrechnung',
}

/**
 * The documents behind the costs, in the order of the settlement: our receipts (their share on the
 * event's cost centres; only when the caller may open receipt files), then every file attached to a
 * partner's cost line, or a placeholder page for a line whose receipt is still to come. Each carries
 * the number its cost has in the settlement.
 */
export async function loadSettlementAppendixItems(params: {
  event: SettlementEventInfo
  settlement: EventSettlement
  ownReceipts: EventSettlementOwnReceipt[]
  includeOwnReceipts: boolean
}): Promise<{ ok: true, items: DocumentExportItem[], scope: DocumentExportScope } | { ok: false, error: string }> {
  const { event, settlement } = params
  const scope: DocumentExportScope = event.cost_centres.length
    ? {
        costCentre: {
          ids: event.cost_centres.map(cc => cc.cost_centre_id),
          label: event.cost_centres.map(cc => `${cc.code} – ${cc.name}`).join(', '),
        },
      }
    : { costCentre: null }

  const items: DocumentExportItem[] = []
  const groups = settlementCostGroups(settlement.partners)

  if (params.includeOwnReceipts && params.ownReceipts.length) {
    const loaded = await receiptDocumentExportSource.load(params.ownReceipts.map(r => r.receipt_id), scope)
    if (!loaded.ok) return loaded
    const self = groups.find(group => group.partner.is_self)
    const byId = new Map(loaded.items.map(item => [item.id, item]))
    // The export source loads by date; here the settlement's order counts.
    for (const [index, receipt] of params.ownReceipts.entries()) {
      const item = byId.get(receipt.receipt_id)
      if (!item) continue
      items.push({ ...item, number: settlementCostNumber(self?.number ?? 1, index), label: `${self?.partner.label ?? 'Wir'}: ${item.label}` })
    }
  }

  const lines = groups
    .filter(({ partner }) => !partner.is_self)
    .flatMap(({ partner, number }) => partner.cost_lines.map((line, index) => ({ partner, line, number: settlementCostNumber(number, index) })))
  const lineIds = lines.map(entry => entry.line.id).filter((id): id is number => id !== null)
  const fileRows = lineIds.length
    ? await query<Array<{ entity_id: number, file_id: number, file_path: string, original_name: string, mime_type: string, file_size: number }>>(
        `SELECT fa.entity_id, f.id AS file_id, f.file_path, f.original_name, f.mime_type, f.file_size
         FROM file_attachments fa
         JOIN files f ON f.id = fa.file_id
         WHERE fa.entity_type = ? AND fa.detached_at IS NULL AND fa.entity_id IN (${lineIds.map(() => '?').join(',')})
         ORDER BY fa.entity_id ASC, fa.id ASC`,
        [SETTLEMENT_COST_ENTITY, ...lineIds],
      )
    : []
  const totalBytes = fileRows.reduce((sum, row) => sum + Number(row.file_size || 0), 0)
  if (totalBytes > MAX_DOCUMENT_EXPORT_BYTES) {
    return { ok: false, error: 'Die Belege der Partner sind zusammen zu groß für ein PDF.' }
  }

  for (const { partner, line, number } of lines) {
    const details = [
      { label: 'Partner', value: partner.label },
      { label: 'Ausgabe', value: line.description },
      { label: 'Betrag', value: formatMoney(line.amount) },
    ]
    const files = fileRows.filter(row => Number(row.entity_id) === line.id)
    if (!files.length) {
      // A line without a document gets a page only when the receipt was announced as coming later.
      if (line.document_missing) {
        items.push({
          id: line.id ?? 0,
          values: {},
          number,
          label: `${partner.label}: ${line.description} – Beleg wird nachgereicht`,
          fileNameParts: [],
          file: null,
          fileMissing: false,
          details,
        })
      }
      continue
    }
    for (const row of files) {
      let data: Buffer | null = null
      try {
        const absolutePath = resolveStoredFilePath(row.file_path)
        if (absolutePath) data = await fs.readFile(absolutePath)
      } catch (err) {
        console.error(`settlement appendix: file ${row.file_id} could not be read`, err)
      }
      items.push({
        id: Number(row.file_id),
        values: {},
        number,
        label: `${partner.label}: ${line.description}`,
        fileNameParts: [],
        file: data ? { original_name: row.original_name, mime_type: row.mime_type, data } : null,
        fileMissing: !data,
        details,
      })
    }
  }

  return { ok: true, items, scope }
}
