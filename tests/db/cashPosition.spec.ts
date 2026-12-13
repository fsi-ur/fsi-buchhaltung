import { beforeEach, describe, expect, it } from 'vitest'
import { buildCashLedger, computeTotalMoney } from '~/server/utils/cashPosition'
import { query } from '~/server/utils/db'
import { resetDatabase } from '../helpers/db'
import { createCostCentre, createMember, createReceipt, createSphere, resetFixtureCounter } from '../helpers/fixtures'

const END = '2026-12-31'

/** Cash payments only have a day, counts a time: on the day of a count the counted amounts decide the order. */
describe('cash paid on the day of a count', () => {
  let memberId: number
  let sphere: number
  let costCentre: number

  beforeEach(async () => {
    await resetDatabase()
    resetFixtureCounter()
    memberId = await createMember()
    sphere = await createSphere()
    costCentre = await createCostCentre()
  })

  async function count(countedAt: string, before: number, after = before, register = 1) {
    const result: any = await query(
      `INSERT INTO cash_counts (event_id, counted_by_first, counted_by_second, checked_by, counted_before_at, counted_after_at)
       VALUES (NULL, ?, ?, ?, NULL, ?)`,
      [memberId, memberId, memberId, countedAt],
    )
    await query(
      `INSERT INTO cash_count_positions (cash_count_id, register_number, amount_before, amount_after) VALUES (?, ?, ?, ?)`,
      [Number(result.insertId), register, before, after],
    )
  }

  function pay(date: string, amount: number) {
    return createReceipt({ status: 'paid', receiptDate: date, positions: [{ sphere, costCentre, amount }] })
  }

  async function expectCash(total: number, differences: number[] = []) {
    const ledger = await buildCashLedger(END)
    expect(ledger.discrepancies.map(d => d.amount)).toEqual(differences)
    expect(ledger.finalCash).toBe(total)
    expect((await computeTotalMoney(END)).cashTotal).toBe(total)
  }

  it('lowers the balance after the only count', async () => {
    await count('2026-10-30 04:00:00', 0, 1000)
    await pay('2026-10-30', 450)
    await expectCash(550)
  })

  it('comes after a first count that the next count confirms', async () => {
    await count('2026-10-30 04:00:00', 0, 1000)
    await pay('2026-10-30', 450)
    await count('2026-11-20 10:00:00', 550)
    await expectCash(550)
  })

  it('comes after a later count that matched the books without it', async () => {
    await count('2026-10-01 10:00:00', 200)
    await count('2026-10-30 04:00:00', 200, 1200)
    await pay('2026-10-30', 450)
    await expectCash(750)
    await count('2026-11-20 10:00:00', 750)
    await expectCash(750)
  })

  it('comes before a count that already lacks the money', async () => {
    await count('2026-10-01 10:00:00', 1000)
    await pay('2026-11-20', 450)
    await count('2026-11-20 10:00:00', 550)
    await expectCash(550)
    await count('2026-12-01 10:00:00', 550)
    await expectCash(550)
  })

  it('fits between two counts of the same day, whichever was entered first', async () => {
    await count('2026-10-30 22:00:00', 550)
    await count('2026-10-30 10:00:00', 1000)
    await pay('2026-10-30', 450)
    await expectCash(550)
  })

  it('splits several payments of one day around the count', async () => {
    await count('2026-10-01 10:00:00', 1000)
    await pay('2026-10-30', 100)
    await pay('2026-10-30', 450)
    await count('2026-10-30 18:00:00', 900)
    await count('2026-11-20 10:00:00', 450)
    await expectCash(450)
  })

  it('picks the register whose next count lacks the money', async () => {
    await count('2026-10-01 10:00:00', 300, 300, 1)
    await count('2026-10-01 10:00:00', 1000, 1000, 2)
    await count('2026-10-30 04:00:00', 300, 300, 1)
    await count('2026-10-30 04:00:00', 1000, 1000, 2)
    await pay('2026-10-30', 450)
    await count('2026-11-20 10:00:00', 300, 300, 1)
    await count('2026-11-20 10:00:00', 550, 550, 2)
    await expectCash(850)
  })

  it('still reports money that is really missing', async () => {
    await count('2026-10-01 10:00:00', 1000)
    await pay('2026-10-30', 450)
    await count('2026-10-30 18:00:00', 1000)
    await count('2026-11-20 10:00:00', 530)
    await expectCash(530, [-20])
  })
})
