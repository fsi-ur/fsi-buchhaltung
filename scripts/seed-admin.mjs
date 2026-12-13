import mariadb from 'mariadb'
import bcrypt from 'bcrypt'

const {
  ADMIN_USERNAME,
  ADMIN_PASSWORD,
  DB_HOST = 'buchhaltung-db-local',
  DB_PORT = '3307',
  DB_USER = 'fsi',
  DB_PASSWORD = 'fsi_password',
  DB_NAME = 'fsi_buchhaltung',
  DB_CONN_LIMIT = '5'
} = process.env

if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
  console.log('seed-admin: skipped (ADMIN_USERNAME or ADMIN_PASSWORD not set)')
  process.exit(0)
}

const pool = mariadb.createPool({
  host: DB_HOST,
  port: Number(DB_PORT),
  user: DB_USER,
  password: DB_PASSWORD,
  database: DB_NAME,
  connectionLimit: Number(DB_CONN_LIMIT)
})

const ALL_PERMISSION_KEYS = [
  'cash_register.use',
  'cash_register.manage',
  'pages.home.view',
  'members.view',
  'members.edit',
  'members.editOwnData',
  'members.approveChanges',
  'members.configureSelfEditFields',
  'subjects.view',
  'subjects.edit',
  'positions.view',
  'positions.assign',
  'receipts.view',
  'receipts.edit',
  'invoices.view',
  'invoices.edit',
  'reimbursements.view',
  'reimbursements.edit',
  'reimbursements.unlock',
  'cash_counts.view',
  'cash_counts.edit',
  'cash_counts.unlock',
  'budgets.view',
  'budgets.edit',
  'events.access',
  'events.view',
  'events.shifts.signup',
  'events.edit',
  'events.publish',
  'companies.view',
  'companies.edit',
  'spheres.view',
  'cost_centres.view',
  'subdivisions.view',
  'subdivisions.leadership.view',
  'subdivisions.leadership.edit',
  'settings.access',
  'settings.association.manage',
  'settings.spheres.manage',
  'settings.cost_centres.manage',
  'settings.subdivisions.manage',
  'settings.positions.manage',
  'settings.viewAs',
  'settings.app.access',
  'settings.app.snapshots.manage',
  'settings.apiKeys.manage',
  'permissions.manage',
  'files.view',
  'users.view',
  'users.manage',
  'bank_statements.view',
  'bank_statements.edit',
  'bank_statements.unlock',
  'settlements.view',
  'settlements.edit',
  'settlements.unlock',
  'notifications.send',
  'notifications.view',
  'settings.notifications.manage',
  'documents.view',
  'settings.documents.manage',
  'wiki.view',
  'wiki.edit',
  'wiki.review',
  'wiki.manage',
  'audit.view',
  'audit.viewAll',
  'calendar.view',
  'calendar.create',
  'calendar.manage',
  'calendar.publish',
]

const DEFAULT_ROLE_PERMISSIONS = {
  admin: ALL_PERMISSION_KEYS,
  user: [
    'pages.home.view',
    'members.view',
    'members.editOwnData',
    'receipts.view',
    'invoices.view',
    'companies.view',
    'subjects.view',
    'positions.view',
    'spheres.view',
    'cost_centres.view',
    'settings.access',
    'wiki.view',
    'calendar.view',
  ],
}

async function ensureRole(conn, userId, code, permissions) {
  const existing = await conn.query(
    'SELECT id FROM roles WHERE code = ? LIMIT 1',
    [code]
  )

  let roleId = existing.length ? Number(existing[0].id) : null

  if (!roleId) {
    const result = await conn.query(
      `INSERT INTO roles (code, name, is_active, is_default, description)
       VALUES (?, ?, 1, ?, NULL)`,
      [code, code.toUpperCase(), code === 'user' ? 1 : 0]
    )
    roleId = Number(result.insertId)

    for (const permissionKey of permissions) {
      await conn.query(
        `INSERT IGNORE INTO role_permissions (role_id, permission_key)
         VALUES (?, ?)`,
        [roleId, permissionKey]
      )
    }
  }

  return roleId
}

async function main() {
  let conn

  try {
    conn = await pool.getConnection()

    const existing = await conn.query(
      'SELECT id FROM users WHERE username = ? LIMIT 1',
      [ADMIN_USERNAME]
    )

    let userId

    if (existing.length) {
      userId = Number(existing[0].id)
      console.log(`seed-admin: user "${ADMIN_USERNAME}" already exists`)
    } else {
      // The bootstrap password lives in .env — refuse obvious ones and force a change on first login (SEC-25).
      if (ADMIN_PASSWORD.length < 10 || ADMIN_PASSWORD === 'change_me_admin') {
        throw new Error('ADMIN_PASSWORD must be at least 10 characters and not the .env.example placeholder')
      }
      const hash = await bcrypt.hash(ADMIN_PASSWORD, 12)
      const result = await conn.query(
        'INSERT INTO users (username, password_hash, is_active, must_change_password) VALUES (?, ?, 1, 1)',
        [ADMIN_USERNAME, hash]
      )
      userId = Number(result.insertId)
      console.log(`seed-admin: created admin user "${ADMIN_USERNAME}"`)
    }

    const roleIds = []
    for (const [code, permissions] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      const roleId = await ensureRole(conn, userId, code, permissions)
      roleIds.push(roleId)
    }

    for (const roleId of roleIds) {
      await conn.query(
        'INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)',
        [userId, roleId]
      )
    }
  } finally {
    if (conn) conn.release()
    await pool.end()
  }
}

main().catch((err) => {
  console.error('seed-admin: failed', err)
  process.exit(1)
})
