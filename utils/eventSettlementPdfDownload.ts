export function eventSettlementPdfFileName(eventName: string) {
  const safe = eventName.replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'Veranstaltung'
  return `Abrechnung_${safe}.pdf`
}

/** Downloads the settlement document of a joint event (with the receipts appendix). */
export async function downloadEventSettlementPdf(
  eventId: number,
  eventName: string,
): Promise<{ ok: true } | { ok: false, error?: string }> {
  const blob = await apiFetch<Blob>(`/api/events/${eventId}/settlement/pdf`, { responseType: 'blob' })

  if (!blob.type.includes('application/pdf')) {
    try {
      const parsed = JSON.parse(await blob.text())
      return { ok: false, error: typeof parsed?.error === 'string' ? parsed.error : undefined }
    } catch {
      return { ok: false }
    }
  }

  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = eventSettlementPdfFileName(eventName)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0)

  return { ok: true }
}
