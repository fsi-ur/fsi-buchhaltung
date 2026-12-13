import { beforeEach, describe, expect, it } from 'vitest'
import { query } from '~/server/utils/db'
import createCompany from '~/server/api/companies/create.post'
import updateCompany from '~/server/api/companies/[id].put'
import updateReimbursement from '~/server/api/reimbursements/[id].put'
import { INVALID_IBAN } from '~/shared/iban'
import { resetDatabase } from '../helpers/db'
import { createMember, resetFixtureCounter } from '../helpers/fixtures'
import { signIn } from '../helpers/auth'
import { callHandler, multipartBody } from '../helpers/handler'

const company = (iban: string | null) => ({
  name: 'Lieferant', street: null, street_number: null, postal_code: null, city: null, country: null,
  iban, bic: null, bankname: null, vat_id: null, email: null, phone: null, notes: null,
})

describe('IBAN check on save', () => {
  beforeEach(async () => {
    await resetDatabase()
    resetFixtureCounter()
  })

  it('companies: stores a valid IBAN normalized, rejects an invalid one', async () => {
    const { token } = await signIn({ permissions: ['companies.edit'] })
    expect((await callHandler(createCompany, { token, body: company('IE29 AIBK 9311 5212 3456 79') })).result).toEqual({ ok: false, error: INVALID_IBAN })

    const { result } = await callHandler(createCompany, { token, body: company('ie29 aibk 9311 5212 3456 78') })
    expect(result.ok).toBe(true)
    const stored = async () => (await query<any[]>('SELECT iban FROM companies WHERE id = ?', [result.id]))[0].iban
    expect(await stored()).toBe('IE29AIBK93115212345678')

    const put = async (iban: string | null) => (await callHandler(updateCompany, { token, method: 'PUT', params: { id: result.id }, body: company(iban) })).result
    expect(await put('DE001234')).toEqual({ ok: false, error: INVALID_IBAN })
    expect(await stored()).toBe('IE29AIBK93115212345678')

    // A company saved before the check existed stays editable.
    await query('UPDATE companies SET iban = ? WHERE id = ?', ['DE00 1234', result.id])
    expect(await put('DE00 1234')).toEqual({ ok: true })
    expect(await put(null)).toEqual({ ok: true })
  })

  it('reimbursements: an old invalid IBAN may only stay once it was paid', async () => {
    const member = await createMember()
    const { token } = await signIn({ permissions: ['reimbursements.edit', 'reimbursements.unlock'] })
    const { insertId } = await query<any>(
      `INSERT INTO reimbursements (paid_by, cash, bankname, iban, submitted_at) VALUES (?, 0, 'Bank', 'DE00 1234', '2026-03-01')`,
      [member],
    )
    const put = async (iban: string) => (await callHandler(updateReimbursement, {
      token, method: 'PUT', params: { id: Number(insertId) },
      ...multipartBody({
        unlock: 'true',
        reimbursement: JSON.stringify({ paid_by: member, submitted_at: '2026-03-01', cash: false, bankname: 'Bank', iban, positions: [{ receipt_id: 999999 }] }),
      }),
    })).result.error

    expect(await put('DE00 1234')).toBe(INVALID_IBAN)
    await query('UPDATE reimbursements SET disbursed_at = ?, disbursed_by = ? WHERE id = ?', ['2026-03-02', member, Number(insertId)])
    expect(await put('DE00 1234')).not.toBe(INVALID_IBAN)
    expect(await put('DE00 1235')).toBe(INVALID_IBAN)
  })
})
