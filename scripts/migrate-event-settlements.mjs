import mariadb from 'mariadb'

/**
 * Partner settlement of joint events (docs/event-settlement-plan.md).
 *
 * - `events.is_joint_event` marks a Gemeinschaftsveranstaltung (shows the "Abrechnung" tab).
 * - `event_settlements` with partners, revenue lines, partner cost lines and transfers.
 * - Bank statement positions of type `settlement` pay a transfer (`settlement_transfer_id`).
 *
 * Idempotent: each step checks the current schema.
 */

const {
  DB_HOST = 'buchhaltung-db-local',
  DB_PORT = '3307',
  DB_USER = 'fsi',
  DB_PASSWORD = 'fsi_password',
  DB_NAME = 'fsi_buchhaltung',
  DB_AUDIT_SETUP_USER,
  DB_AUDIT_SETUP_PASSWORD,
  DB_CONN_LIMIT = '2',
} = process.env

const LOG = 'migrate-event-settlements'

// seed-admin.mjs grants every key to the admin role only when it creates that role, so an
// already-seeded install needs the new keys here.
const ADMIN_PERMISSIONS = ['settlements.view', 'settlements.edit', 'settlements.unlock']

const TABLES = [
  `CREATE TABLE IF NOT EXISTS event_settlements (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    event_id BIGINT UNSIGNED NOT NULL,
    status ENUM('draft','final') NOT NULL DEFAULT 'draft',
    issued_by_partner_id BIGINT UNSIGNED NULL,
    settlement_date DATE NOT NULL,
    register_imported_at TIMESTAMP NULL,
    register_snapshot JSON NULL,
    notes TEXT NULL,
    finalized_at TIMESTAMP NULL,
    finalized_by BIGINT UNSIGNED NULL,
    finalized_own_costs DECIMAL(10,2) NULL,
    UNIQUE KEY uq_event_settlement_event (event_id),
    FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
    FOREIGN KEY (finalized_by) REFERENCES users(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE IF NOT EXISTS event_settlement_partners (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    settlement_id BIGINT UNSIGNED NOT NULL,
    is_self TINYINT(1) NOT NULL DEFAULT 0,
    company_id BIGINT UNSIGNED NULL,
    label VARCHAR(127) NOT NULL,
    profit_share_pct DECIMAL(5,2) NOT NULL DEFAULT 0,
    holds_card DECIMAL(10,2) NOT NULL DEFAULT 0,
    holds_cash DECIMAL(10,2) NOT NULL DEFAULT 0,
    retained_stock DECIMAL(10,2) NOT NULL DEFAULT 0,
    sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    FOREIGN KEY (settlement_id) REFERENCES event_settlements(id) ON DELETE CASCADE,
    FOREIGN KEY (company_id) REFERENCES companies(id)
  )`,
  `CREATE TABLE IF NOT EXISTS event_settlement_revenue_lines (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    settlement_id BIGINT UNSIGNED NOT NULL,
    kind ENUM('item','donation','deposit','other') NOT NULL DEFAULT 'item',
    source ENUM('register','manual') NOT NULL DEFAULT 'manual',
    source_key VARCHAR(127) NULL,
    name VARCHAR(255) NOT NULL,
    quantity DECIMAL(10,2) NULL,
    unit_price DECIMAL(10,2) NULL,
    amount DECIMAL(10,2) NOT NULL,
    imported_amount DECIMAL(10,2) NULL,
    payment ENUM('cash','card','mixed') NULL,
    register_conflict TINYINT(1) NOT NULL DEFAULT 0,
    register_missing TINYINT(1) NOT NULL DEFAULT 0,
    sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    FOREIGN KEY (settlement_id) REFERENCES event_settlements(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS event_settlement_cost_lines (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    partner_id BIGINT UNSIGNED NOT NULL,
    description VARCHAR(255) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    document_missing TINYINT(1) NOT NULL DEFAULT 0,
    sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    FOREIGN KEY (partner_id) REFERENCES event_settlement_partners(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS event_settlement_transfers (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    settlement_id BIGINT UNSIGNED NOT NULL,
    from_partner_id BIGINT UNSIGNED NOT NULL,
    to_partner_id BIGINT UNSIGNED NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    method ENUM('bank','cash','any') NOT NULL,
    cash_booking ENUM('handover','register') NULL,
    register_number SMALLINT UNSIGNED NULL,
    settled_on DATE NULL,
    settled_by BIGINT UNSIGNED NULL,
    is_suggested TINYINT(1) NOT NULL DEFAULT 0,
    sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    FOREIGN KEY (settlement_id) REFERENCES event_settlements(id) ON DELETE CASCADE,
    FOREIGN KEY (from_partner_id) REFERENCES event_settlement_partners(id) ON DELETE CASCADE,
    FOREIGN KEY (to_partner_id) REFERENCES event_settlement_partners(id) ON DELETE CASCADE,
    FOREIGN KEY (settled_by) REFERENCES members(id)
  )`,
]

async function columnInfo(conn, table, column) {
  const rows = await conn.query(
    `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column],
  )
  return rows[0] ?? null
}

async function indexExists(conn, table, indexName) {
  const rows = await conn.query(
    `SELECT INDEX_NAME FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [table, indexName],
  )
  return rows.length > 0
}

async function foreignKeyExists(conn, table, column) {
  const rows = await conn.query(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
    [table, column],
  )
  return rows.length > 0
}

async function migrateEventSettlements() {
  const migrationUser = DB_AUDIT_SETUP_USER || DB_USER
  const migrationPassword = DB_AUDIT_SETUP_USER
    ? (DB_AUDIT_SETUP_PASSWORD ?? '')
    : DB_PASSWORD

  const pool = mariadb.createPool({
    host: DB_HOST,
    port: Number(DB_PORT),
    user: migrationUser,
    password: migrationPassword,
    database: DB_NAME,
    connectionLimit: Number(DB_CONN_LIMIT),
  })

  let conn

  try {
    conn = await pool.getConnection()

    if (!await columnInfo(conn, 'events', 'is_joint_event')) {
      await conn.query(`ALTER TABLE events ADD COLUMN is_joint_event TINYINT(1) NOT NULL DEFAULT 0`)
      console.log(`${LOG}: added events.is_joint_event`)
    }

    for (const ddl of TABLES) await conn.query(ddl)
    console.log(`${LOG}: ensured settlement tables`)

    const transferMethod = await columnInfo(conn, 'event_settlement_transfers', 'method')
    if (transferMethod && !String(transferMethod.COLUMN_TYPE).includes("'any'")) {
      await conn.query(`ALTER TABLE event_settlement_transfers MODIFY COLUMN method ENUM('bank','cash','any') NOT NULL`)
      console.log(`${LOG}: added transfer method 'any'`)
    }

    const positionType = await columnInfo(conn, 'bank_statement_positions', 'position_type')
    if (positionType && !String(positionType.COLUMN_TYPE).includes("'settlement'")) {
      await conn.query(
        `ALTER TABLE bank_statement_positions
         MODIFY COLUMN position_type ENUM('receipt','invoice','event','transfer','reimbursement','settlement') NOT NULL`,
      )
      console.log(`${LOG}: added position type 'settlement'`)
    }

    if (!await columnInfo(conn, 'bank_statement_positions', 'settlement_transfer_id')) {
      await conn.query(`ALTER TABLE bank_statement_positions ADD COLUMN settlement_transfer_id BIGINT UNSIGNED NULL AFTER reimbursement_id`)
      console.log(`${LOG}: added bank_statement_positions.settlement_transfer_id`)
    }
    if (!await indexExists(conn, 'bank_statement_positions', 'uq_bsp_settlement_transfer')) {
      await conn.query(`ALTER TABLE bank_statement_positions ADD UNIQUE KEY uq_bsp_settlement_transfer (settlement_transfer_id)`)
    }
    if (!await foreignKeyExists(conn, 'bank_statement_positions', 'settlement_transfer_id')) {
      await conn.query(
        `ALTER TABLE bank_statement_positions
         ADD FOREIGN KEY (settlement_transfer_id) REFERENCES event_settlement_transfers(id)`,
      )
      console.log(`${LOG}: linked bank_statement_positions.settlement_transfer_id`)
    }

    const adminRows = await conn.query(`SELECT id FROM roles WHERE code = 'admin' LIMIT 1`)
    const adminRoleId = adminRows.length > 0 ? Number(adminRows[0].id) : null
    if (adminRoleId) {
      for (const permissionKey of ADMIN_PERMISSIONS) {
        await conn.query(
          `INSERT IGNORE INTO role_permissions (role_id, permission_key) VALUES (?, ?)`,
          [adminRoleId, permissionKey],
        )
      }
      console.log(`${LOG}: granted ${ADMIN_PERMISSIONS.join(', ')} to admin role ${adminRoleId}`)
    } else {
      console.log(`${LOG}: no admin role found, skipping permission grant`)
    }
  }
  finally {
    if (conn) conn.release()
    await pool.end()
  }
}

migrateEventSettlements().catch((error) => {
  const errorCode = error?.code || error?.cause?.code
  if (errorCode === 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR' || errorCode === 'ER_ACCESS_DENIED_ERROR') {
    const attemptedUser = DB_AUDIT_SETUP_USER || DB_USER
    const attemptedPasswordVar = DB_AUDIT_SETUP_USER ? 'DB_AUDIT_SETUP_PASSWORD' : 'DB_PASSWORD'
    console.error(
      `${LOG}: database authentication failed for user "${attemptedUser}". ` +
      `Check DB_HOST/DB_PORT/DB_NAME and the ${attemptedPasswordVar} value in .env.`,
    )
  }
  console.error(`${LOG}: failed`, error)
  process.exit(1)
})
