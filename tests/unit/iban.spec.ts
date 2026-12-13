import { describe, expect, it } from 'vitest'
import { INVALID_IBAN, formatIban, isAcceptableIban, isValidIban, normalizeIban } from '~/shared/iban'
import { validateReimbursementBody } from '~/server/utils/reimbursements'
import type { CreateReimbursementBody } from '~/types/reimbursement'

const IRISH = 'IE29AIBK93115212345678'

describe('iban', () => {
  it.each([
    IRISH,
    'IE64IRCE92050112345678',
    'DE89370400440532013000',
    'AT611904300234573201',
    'NL91ABNA0417164300',
    'FR1420041010050500013M02606',
    'GB82WEST12345698765432',
    'NO9386011117947',
    'MT84MALT011000012345MTLCAST001S',
  ])('accepts %s', (iban) => {
    expect(isValidIban(iban)).toBe(true)
  })

  it.each([
    ['wrong check digits', 'IE28AIBK93115212345678'],
    ['mistyped digit', 'IE29AIBK93115212345679'],
    ['too short', 'IE29AIBK9311521234567'],
    ['too long', `${IRISH}0`],
    ['no country', '29AIBK93115212345678'],
    ['umlaut', 'DEÄ9370400440532013000'],
  ])('rejects %s', (_reason, iban) => {
    expect(isValidIban(iban)).toBe(false)
  })

  it('checks the length of the country even when the checksum fits', () => {
    // Passes mod 97, but a German IBAN has 22 characters.
    const digits = Array.from({ length: 97 }, (_, i) => `DE${String(i + 2).padStart(2, '0')}37040044053201300`)
    expect(digits.some(isValidIban)).toBe(false)
  })

  it('normalizes typed and pasted forms', () => {
    for (const value of ['ie29 aibk 9311 5212 3456 78', 'IBAN: IE29 AIBK 9311 5212 3456 78', 'IE29-AIBK-9311-5212-3456-78', '‎IE29 AIBK 93115212345678​']) {
      expect(normalizeIban(value)).toBe(IRISH)
    }
    expect(normalizeIban('  ')).toBeNull()
    expect(normalizeIban(null)).toBeNull()
    expect(formatIban(IRISH)).toBe('IE29 AIBK 9311 5212 3456 78')
    expect(formatIban(null)).toBe('')
  })

  it('lets an empty or unchanged stored IBAN through, but no new invalid one', () => {
    expect(isAcceptableIban('')).toBe(true)
    expect(isAcceptableIban('DE00 1234')).toBe(false)
    expect(isAcceptableIban('DE00 1234', 'DE001234')).toBe(true)
    expect(isAcceptableIban('DE00 1235', 'DE001234')).toBe(false)
  })

  it('is checked on bank reimbursements only', () => {
    const body = (changes: Partial<CreateReimbursementBody>) => ({
      paid_by: 1, submitted_at: '2026-03-01', cash: false, bankname: 'AIB', iban: IRISH, positions: [{ receipt_id: 1 }], ...changes,
    }) as CreateReimbursementBody
    expect(validateReimbursementBody(body({}))).toBeNull()
    expect(validateReimbursementBody(body({ iban: 'DE001234' }))).toBe(INVALID_IBAN)
    expect(validateReimbursementBody(body({ iban: 'DE001234' }), 'DE001234')).toBeNull()
    expect(validateReimbursementBody(body({ iban: 'IBAN' }))).toBe('iban is required when cash is false')
    expect(validateReimbursementBody(body({ iban: 'DE001234', cash: true }))).toBeNull()
  })
})
