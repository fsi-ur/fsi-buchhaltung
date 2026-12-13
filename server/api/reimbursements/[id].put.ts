import { isDuplicateReceiptError, REIMBURSEMENT_RECEIPT_TAKEN, releaseRemovedReimbursementReceipts, resolveReimbursementAccount, validateReimbursableReceipts } from '~/server/utils/reimbursements'
import { parseJsonField } from '~/server/utils/api/request'
import { isCashCountLocked, isReimbursementLocked, isUnlockRequested, lockError } from '~/server/utils/recordLocks'
import { defineEventHandler } from 'h3'
import { query, withAuditTransaction } from '~/server/utils/db'
import { requirePermission } from '~/server/utils/api/guards'
import { getNumericRouteParam, readMultipart, toDbBoolean } from '~/server/utils/api/request'
import {
  detachFileAttachment,
  getActiveFileAttachment,
  getEntityIdsWithActiveFiles,
  storeAndAttachUploadedFile,
  validateUploadedFile,
} from '~/server/utils/files'
import type { ReimbursementPositionRow, ReimbursementRow } from '~/types/reimbursement'
import { statusFromReimbursement, validateConfirmedReimbursementChange, validateReimbursementBody } from '~/server/utils/reimbursements'
import { internalError } from '~/server/utils/api/errors'
import { normalizeIban } from '~/shared/iban'

interface UpdateReimbursementSuccess {
  ok: true
}

interface UpdateReimbursementError {
  ok: false
  error: string
}

type UpdateReimbursementResponse = UpdateReimbursementSuccess | UpdateReimbursementError

export default defineEventHandler(async (event): Promise<UpdateReimbursementResponse> => {
  const current = await requirePermission(event, 'reimbursements.edit')
  if (!current.ok) return current

  const reimbursementId = getNumericRouteParam(event)
  if (!reimbursementId) return { ok: false, error: 'Invalid reimbursement id' }

  const multipart = await readMultipart(event)
  if (!multipart) return { ok: false, error: 'Missing form data' }
  const unlockRequested = isUnlockRequested(multipart.getField('unlock'))

  // Locked records answer "locked" before any payload validation (re-checked in the transaction).
  const [lockRow] = await query<Array<{ disbursed_at: string | null, cash: number, iban: string | null }>>(`SELECT disbursed_at, cash, iban FROM reimbursements WHERE id = ? LIMIT 1`, [reimbursementId])
  const earlyLock = lockRow ? lockError(isReimbursementLocked(lockRow), current.user.permissions, 'reimbursements.unlock', unlockRequested) : null
  if (earlyLock) return { ok: false, error: earlyLock }

  const reimbursementJson = multipart.getField('reimbursement')
  const removeExistingFile = multipart.getField('removeExistingFile') === 'true'

  if (!reimbursementJson) return { ok: false, error: 'Missing reimbursement data' }
  const parsedJson = parseJsonField(reimbursementJson)
  if (!parsedJson.ok) return parsedJson
  const updated = parsedJson.value

  const paidIban = lockRow?.disbursed_at && !Number(lockRow.cash) ? lockRow.iban : null
  const validationError = validateReimbursementBody(updated, paidIban)
  if (validationError) return { ok: false, error: validationError }

  try {
    return await withAuditTransaction(current.user, async (conn) => {
      const existingRows: ReimbursementRow[] = await query(
        `SELECT * FROM reimbursements WHERE id = ? LIMIT 1`,
        [reimbursementId],
        conn
      )

      if (!existingRows.length) return { ok: false, error: 'Reimbursement not found' }
      const locked = lockError(isReimbursementLocked(existingRows[0]!), current.user.permissions, 'reimbursements.unlock', unlockRequested)
      if (locked) return { ok: false, error: locked }
      const incomingReceiptIds = updated.positions
        .map((position: any) => Number(position.receipt_id))
        .filter((receiptId: number): receiptId is number => Boolean(receiptId))

      const uniqueIncomingReceiptIds = Array.from(new Set<number>(incomingReceiptIds))
      if (uniqueIncomingReceiptIds.length !== incomingReceiptIds.length) {
        return { ok: false, error: 'A receipt can only be added once per reimbursement' }
      }

      if (!uniqueIncomingReceiptIds.length) {
        return { ok: false, error: 'At least one receipt is required' }
      }

      const conflicts: { receipt_id: number }[] = await query(
        `SELECT receipt_id
         FROM reimbursement_positions
         WHERE reimbursement_id <> ?
           AND receipt_id IN (${uniqueIncomingReceiptIds.map(() => '?').join(',')})`,
        [reimbursementId, ...uniqueIncomingReceiptIds],
        conn
      )

      if (conflicts.length) {
        return { ok: false, error: 'At least one selected receipt is already part of another reimbursement' }
      }

      const bsConflicts: { receipt_id: number }[] = await query(
        `SELECT receipt_id
         FROM bank_statement_positions
         WHERE receipt_id IN (${uniqueIncomingReceiptIds.map(() => '?').join(',')})`,
        uniqueIncomingReceiptIds,
        conn
      )
      if (bsConflicts.length) {
        return { ok: false, error: 'At least one selected receipt is already part of a bank statement' }
      }

      const receiptIdsWithFiles = await getEntityIdsWithActiveFiles('receipt', uniqueIncomingReceiptIds, conn)
      if (receiptIdsWithFiles.size !== uniqueIncomingReceiptIds.length) {
        return { ok: false, error: 'Each receipt in a reimbursement must have a file attached' }
      }

      const existingAttachment = await getActiveFileAttachment('reimbursement', reimbursementId, conn)
      const hasExistingFile = Boolean(existingAttachment)
      const hasFileAfterSave = Boolean(multipart.file) || (hasExistingFile && !removeExistingFile)
      if (!hasFileAfterSave) {
        return { ok: false, error: 'A file is required for reimbursements' }
      }

      const fileError = validateUploadedFile(multipart.file)
      if (fileError && multipart.file) return { ok: false, error: fileError }

      const account = await resolveReimbursementAccount(updated, conn, existingRows[0]!)
      if (!account.ok) return account
      const confirmedError = await validateConfirmedReimbursementChange(reimbursementId, updated, account.accountId, conn)
      if (confirmedError) return { ok: false, error: confirmedError }

      const normalizedUpdated = {
        ...updated,
        cash: toDbBoolean(updated.cash),
        advance: updated.advance || 0,
        submitted_at: updated.submitted_at,
        checked_at: updated.checked_at || null,
        checked_by: updated.checked_by || null,
        disbursed_at: updated.disbursed_at || null,
        disbursed_by: updated.disbursed_by || null,
      }

      await query(
        `UPDATE reimbursements SET
          paid_by = ?,
          bankname = ?,
          account_holder = ?,
          iban = ?,
          bic = ?,
          advance = ?,
          cash = ?,
          submitted_at = ?,
          checked_at = ?,
          checked_by = ?,
          disbursed_at = ?,
          disbursed_by = ?,
          paid_from_account_id = ?
        WHERE id = ?`,
        [
          normalizedUpdated.paid_by,
          normalizedUpdated.bankname || null,
          normalizedUpdated.account_holder || null,
          normalizeIban(normalizedUpdated.iban),
          normalizedUpdated.bic || null,
          normalizedUpdated.advance,
          normalizedUpdated.cash,
          normalizedUpdated.submitted_at,
          normalizedUpdated.checked_at,
          normalizedUpdated.checked_by,
          normalizedUpdated.disbursed_at,
          normalizedUpdated.disbursed_by,
          account.accountId,
          reimbursementId,
        ],
        conn
      )

      const cancelledError = await validateReimbursableReceipts(uniqueIncomingReceiptIds, conn)
      if (cancelledError) return { ok: false, error: cancelledError }

      const existingPositions: ReimbursementPositionRow[] = await query(
        `SELECT * FROM reimbursement_positions WHERE reimbursement_id = ?`,
        [reimbursementId],
        conn
      )

      const remainingIncomingReceiptIds = [...uniqueIncomingReceiptIds]
      const removedReceiptIds: number[] = []

      for (const position of existingPositions) {
        const matchIndex = remainingIncomingReceiptIds.indexOf(Number(position.receipt_id))
        if (matchIndex !== -1) {
          remainingIncomingReceiptIds.splice(matchIndex, 1)
          continue
        }

        await query(
          `DELETE FROM reimbursement_positions WHERE id = ?`,
          [position.id],
          conn
        )
        removedReceiptIds.push(Number(position.receipt_id))
      }

      for (const receiptId of remainingIncomingReceiptIds) {
        await query(
          `INSERT INTO reimbursement_positions
            (reimbursement_id, receipt_id)
           VALUES (?, ?)`,
          [
            reimbursementId,
            receiptId,
          ],
          conn
        )

      }

      if (removeExistingFile && existingAttachment) {
        await detachFileAttachment(existingAttachment.id, current.user.id, conn)
      }

      if (multipart.file) {
        await storeAndAttachUploadedFile(
          multipart.file,
          'reimbursements',
          'reimbursement',
          reimbursementId,
          current.user.id,
          conn,
        )
      }

      await releaseRemovedReimbursementReceipts(reimbursementId, removedReceiptIds, conn)

      const targetStatus = statusFromReimbursement(updated)

      await query(
        `UPDATE receipts
         SET status = ?
         WHERE id IN (${uniqueIncomingReceiptIds.map(() => '?').join(',')})`,
        [targetStatus, ...uniqueIncomingReceiptIds],
        conn
      )

      return { ok: true }
    })
  } catch (err: any) {
    if (isDuplicateReceiptError(err)) return { ok: false, error: REIMBURSEMENT_RECEIPT_TAKEN }
    return internalError('Failed to update reimbursement', err)
  }
})
