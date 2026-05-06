/**
 * StudentHub — Backend API Server
 * Connects to NeonDB (PostgreSQL) via pg.
 */

require('dotenv').config();
const express  = require('express');
const cors     = require('cors');
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const { Pool } = require('pg');
const path     = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'studenthub_dev_secret_change_in_prod';

// ── DATABASE ─────────────────────────────────────────────────────────────────
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// ── MIDDLEWARE ────────────────────────────────────────────────────────────────
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || '*', credentials: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── DB INIT & SEEDING ─────────────────────────────────────────────────────────
async function initDB() {
  const client = await pool.connect();
  try {
    // 1. Create all necessary tables
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id            SERIAL PRIMARY KEY,
        name          TEXT        NOT NULL,
        phone         TEXT        NOT NULL UNIQUE,
        college       TEXT,
        password_hash TEXT        NOT NULL,
        role          TEXT        NOT NULL DEFAULT 'learner',
        role_label    TEXT        NOT NULL DEFAULT 'Learner account',
        summary       TEXT,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS listings (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER      REFERENCES users(id) ON DELETE CASCADE,
        cat        TEXT         NOT NULL CHECK (cat IN ('tutoring','fitness','merch')),
        name       TEXT         NOT NULL,
        by_name    TEXT         NOT NULL,
        meta       TEXT,
        rating     TEXT         DEFAULT 'New',
        phone      TEXT         NOT NULL,
        approved   BOOLEAN      NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS contact_logs (
        id           SERIAL PRIMARY KEY,
        listing_id   INTEGER  REFERENCES listings(id) ON DELETE CASCADE,
        requester_id INTEGER  REFERENCES users(id),
        created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS sell_enquiries (
        id         SERIAL PRIMARY KEY,
        name       TEXT NOT NULL,
        college    TEXT,
        phone      TEXT NOT NULL,
        product    TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS contact_requests (
        id SERIAL PRIMARY KEY,
        listing_id VARCHAR(50),
        user_name VARCHAR(100),
        user_phone VARCHAR(20),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 2. Check if listings exist. If 0, inject the seed data!
    const { rows } = await client.query('SELECT COUNT(*) FROM listings');
    if (parseInt(rows[0].count) === 0) {
      console.log('[DB] Database is empty. Seeding initial listings into Neon DB...');
      
      // Create a dummy Admin user to own these listings
      const userRes = await client.query(`
        INSERT INTO users (name, phone, password_hash, role, role_label)
        VALUES ('StudentHub Admin', '0000000000', 'dummyhash', 'provider', 'Admin')
        ON CONFLICT (phone) DO UPDATE SET phone=EXCLUDED.phone
        RETURNING id
      `);
      const adminId = userRes.rows[0].id;

      // Insert the 10 dummy listings
      await client.query(`
        INSERT INTO listings (id, user_id, cat, name, by_name, meta, rating, phone, approved) VALUES
        (1, $1, 'tutoring', 'JEE Physics Crash Course', 'Student Tutor', 'Concept revision and problem solving', '4.9', '919876543210', TRUE),
        (2, $1, 'tutoring', 'UPSC Prelims Mentoring', 'Senior Mentor', 'Study plan, polity, history, CSAT', '4.8', '919876543211', TRUE),
        (3, $1, 'tutoring', 'NEET Biology Prep', 'Medical Student', 'NCERT focus and weekly tests', '5.0', '919876543212', TRUE),
        (4, $1, 'tutoring', 'APSC GS Paper 1', 'APSC Qualified', 'Foundation and current affairs', '4.9', '919876543213', TRUE),
        (5, $1, 'fitness', 'Morning Yoga', 'Certified Coach', 'Beginner-friendly online batches', '4.9', '919876543218', TRUE),
        (6, $1, 'fitness', 'Zumba Fitness Group', 'Dance and Fitness', 'Weekend campus sessions', '5.0', '919876543219', TRUE),
        (7, $1, 'fitness', 'Strength and Conditioning', 'Sports Department Senior', 'No-equipment training plans', '4.7', '919876543220', TRUE),
        (8, $1, 'merch', 'Custom College Hoodies', 'PrintCampus Store', 'Batch pre-orders open', 'New', '919876543222', TRUE),
        (9, $1, 'merch', 'Graduation Mugs', 'MemoraBatch Co.', 'Custom names and departments', 'New', '919876543223', TRUE),
        (10, $1, 'merch', 'Farewell Batch Tees', 'College PrintSquad', 'Bulk design support included', 'New', '919876543224', TRUE)
        ON CONFLICT (id) DO NOTHING
      `, [adminId]);

      // Update the ID counter so new listings created by users start at ID #11
      await client.query(`SELECT setval('listings_id_seq', 10)`);
      console.log('[DB] Seed data successfully injected!');
    }

    console.log('[DB] Tables ready.');
  } finally {
    client.release();
  }
}

// ── AUTH MIDDLEWARE ───────────────────────────────────────────────────────────
function auth(req, res, next) {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer '))
    return res.status(401).json({ error: 'Not authenticated' });
  try {
    req.user = jwt.verify(h.slice(7), JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// ── HELPERS ───────────────────────────────────────────────────────────────────
const cleanPhone = (p) => String(p || '').replace(/\D/g, '');

// ── ROUTES ────────────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => res.json({ ok: true, ts: new Date() }));

// Contact Tracking Endpoint
app.post('/api/record-contact', async (req, res) => {
    const { listing_id, user_name, user_phone } = req.body;

    try {
        const query = `
            INSERT INTO contact_requests (listing_id, user_name, user_phone) 
            VALUES ($1, $2, $3)
        `;
        await pool.query(query, [listing_id, user_name, user_phone]);
        res.status(200).json({ message: 'Contact request recorded successfully' });
    } catch (error) {
        console.error('Neon DB Error:', error);
        res.status(500).json({ error: 'Failed to record contact request' });
    }
});

// ── AUTH ──────────────────────────────────────────────────────────────────────
app.post('/api/auth/signup', async (req, res) => {
  const { name, phone, college, password, role, roleLabel, summary } = req.body;
  if (!name || !phone || !password) return res.status(400).json({ error: 'name, phone and password are required.' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (name, phone, college, password_hash, role, role_label, summary)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING id, name, phone, college, role, role_label AS "roleLabel", summary`,
      [name.trim(), cleanPhone(phone), college || null, hash, role || 'learner', roleLabel || 'Learner account', summary || null]
    );
    const token = jwt.sign({ id: rows[0].id, role: rows[0].role }, JWT_SECRET, { expiresIn: '30d' });
    res.status(201).json({ user: rows[0], token });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A user with this phone number already exists.' });
    console.error('[signup]', err.message);
    res.status(500).json({ error: 'Server error during signup.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { name, phone, password } = req.body;
  if ((!name && !phone) || !password) return res.status(400).json({ error: 'Phone/name and password are required.' });

  try {
    const { rows } = phone
      ? await pool.query('SELECT * FROM users WHERE phone=$1', [cleanPhone(phone)])
      : await pool.query('SELECT * FROM users WHERE LOWER(name)=LOWER($1)', [name.trim()]);

    if (!rows.length) return res.status(401).json({ error: 'Account not found. Please sign up first.' });

    const ok = await bcrypt.compare(password, rows[0].password_hash);
    if (!ok) return res.status(401).json({ error: 'Incorrect password.' });

    const u = rows[0];
    const token = jwt.sign({ id: u.id, role: u.role }, JWT_SECRET, { expiresIn: '30d' });
    res.json({
      user: { id: u.id, name: u.name, phone: u.phone, college: u.college, role: u.role, roleLabel: u.role_label, summary: u.summary },
      token
    });
  } catch (err) {
    console.error('[login]', err.message);
    res.status(500).json({ error: 'Server error during login.' });
  }
});

app.get('/api/auth/me', auth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, phone, college, role, role_label AS "roleLabel", summary FROM users WHERE id=$1`,
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Server error.' });
  }
});

app.patch('/api/auth/me', auth, async (req, res) => {
  const { name, college, phone } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required.' });
  try {
    const { rows } = await pool.query(
      `UPDATE users SET name=$1, college=$2, phone=COALESCE(NULLIF($3,''), phone)
       WHERE id=$4
       RETURNING id, name, phone, college, role, role_label AS "roleLabel", summary`,
      [name.trim(), college || null, phone ? cleanPhone(phone) : '', req.user.id]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Server error.' });
  }
});

// ── LISTINGS ──────────────────────────────────────────────────────────────────
app.get('/api/listings', async (req, res) => {
  const { cat, q } = req.query;
  const conds = ['l.approved = TRUE'];
  const params = [];

  if (cat && ['tutoring','fitness','merch'].includes(cat)) {
    params.push(cat); conds.push(`l.cat=$${params.length}`);
  }
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    const n = params.length;
    conds.push(`(LOWER(l.name) LIKE $${n} OR LOWER(l.by_name) LIKE $${n} OR LOWER(l.meta) LIKE $${n})`);
  }

  try {
    const { rows } = await pool.query(
      `SELECT l.id, l.cat, l.name, l.by_name AS "by", l.meta, l.rating, l.phone
       FROM listings l WHERE ${conds.join(' AND ')} ORDER BY l.created_at DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to fetch listings.' });
  }
});

app.post('/api/listings', auth, async (req, res) => {
  const { cat, name, by: byName, meta, phone, rating } = req.body;
  if (!cat || !name || !byName || !phone) return res.status(400).json({ error: 'cat, name, by and phone are required.' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO listings (user_id, cat, name, by_name, meta, rating, phone, approved)
       VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE)
       RETURNING id, cat, name, by_name AS "by", meta, rating, phone, approved`,
      [req.user.id, cat, name.trim(), byName.trim(), meta || '', rating || 'New', cleanPhone(phone)]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to create listing.' });
  }
});

app.get('/api/listings/mine', auth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, cat, name, by_name AS "by", meta, rating, phone, approved
       FROM listings WHERE user_id=$1 ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to fetch your listings.' });
  }
});

app.delete('/api/listings/:id', auth, async (req, res) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM listings WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
    if (!rowCount) return res.status(404).json({ error: 'Listing not found or not yours.' });
    res.json({ ok: true });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to delete listing.' });
  }
});

// ── SELL ENQUIRY ──────────────────────────────────────────────────────────────
app.post('/api/sell-enquiry', async (req, res) => {
  const { name, college, phone, product } = req.body;
  if (!name || !phone || !product) return res.status(400).json({ error: 'name, phone and product are required.' });
  try {
    await pool.query(
      `INSERT INTO sell_enquiries (name, college, phone, product) VALUES ($1,$2,$3,$4)`,
      [name.trim(), college || null, cleanPhone(phone), product.trim()]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to save enquiry.' });
  }
});

// ── ADMIN CONFIG ──────────────────────────────────────────────────────────────
const ADMIN_EMAIL    = process.env.ADMIN_EMAIL    || 'duttahiman71@gmail.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Himan@2026';
const ADMIN_SECRET   = process.env.ADMIN_SECRET   || 'studenthub_admin_secret_2026';

// ── ADMIN AUTH MIDDLEWARE ─────────────────────────────────────────────────────
function adminAuth(req, res, next) {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer '))
    return res.status(401).json({ error: 'Admin not authenticated' });
  try {
    const payload = jwt.verify(h.slice(7), ADMIN_SECRET);
    if (payload.role !== 'superadmin') throw new Error('Not admin');
    req.admin = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired admin token' });
  }
}

// ── ADMIN LOGIN ───────────────────────────────────────────────────────────────
app.post('/api/admin/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
  if (email.trim().toLowerCase() !== ADMIN_EMAIL.toLowerCase() || password !== ADMIN_PASSWORD)
    return res.status(401).json({ error: 'Invalid admin credentials.' });
  const token = jwt.sign({ role: 'superadmin', email: ADMIN_EMAIL }, ADMIN_SECRET, { expiresIn: '8h' });
  res.json({ token, email: ADMIN_EMAIL });
});

// ── ADMIN — ALL USERS ─────────────────────────────────────────────────────────
app.get('/api/admin/users', adminAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, phone, college, role, role_label AS "roleLabel", summary, created_at
       FROM users ORDER BY created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to fetch users.' });
  }
});

app.delete('/api/admin/users/:id', adminAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM users WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to delete user.' });
  }
});

// ── ADMIN — ALL LISTINGS (including unapproved) ───────────────────────────────
app.get('/api/admin/listings', adminAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT l.id, l.cat, l.name, l.by_name AS "by", l.meta, l.rating, l.phone,
              l.approved, l.created_at, u.name AS owner_name
       FROM listings l LEFT JOIN users u ON l.user_id = u.id
       ORDER BY l.created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to fetch listings.' });
  }
});

app.patch('/api/admin/listings/:id', adminAuth, async (req, res) => {
  const { name, by: byName, meta, rating, phone, cat, approved } = req.body;
  try {
    const { rows } = await pool.query(
      `UPDATE listings SET
         name    = COALESCE($1, name),
         by_name = COALESCE($2, by_name),
         meta    = COALESCE($3, meta),
         rating  = COALESCE($4, rating),
         phone   = COALESCE($5, phone),
         cat     = COALESCE($6, cat),
         approved = COALESCE($7, approved)
       WHERE id=$8
       RETURNING id, cat, name, by_name AS "by", meta, rating, phone, approved`,
      [name||null, byName||null, meta||null, rating||null,
       phone ? String(phone).replace(/\D/g,'') : null,
       cat||null, approved != null ? approved : null, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Listing not found.' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to update listing.' });
  }
});

app.delete('/api/admin/listings/:id', adminAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM listings WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to delete listing.' });
  }
});

app.post('/api/admin/listings', adminAuth, async (req, res) => {
  const { cat, name, by: byName, meta, phone, rating } = req.body;
  if (!cat || !name || !byName || !phone) return res.status(400).json({ error: 'cat, name, by and phone are required.' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO listings (user_id, cat, name, by_name, meta, rating, phone, approved)
       VALUES (1,$1,$2,$3,$4,$5,$6,TRUE)
       RETURNING id, cat, name, by_name AS "by", meta, rating, phone, approved`,
      [cat, name.trim(), byName.trim(), meta||'', rating||'New', String(phone).replace(/\D/g,'')]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to create listing.' });
  }
});

// ── ADMIN — SELL ENQUIRIES ────────────────────────────────────────────────────
app.get('/api/admin/sell-enquiries', adminAuth, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM sell_enquiries ORDER BY created_at DESC');
    res.json(rows);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to fetch sell enquiries.' });
  }
});

app.delete('/api/admin/sell-enquiries/:id', adminAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM sell_enquiries WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete enquiry.' });
  }
});

// ── ADMIN — CONTACT REQUESTS ──────────────────────────────────────────────────
app.get('/api/admin/contact-requests', adminAuth, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT cr.*, l.name AS listing_name, l.cat AS listing_cat
      FROM contact_requests cr
      LEFT JOIN listings l ON l.id::text = cr.listing_id
      ORDER BY cr.created_at DESC
    `);
    res.json(rows);
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to fetch contact requests.' });
  }
});

app.delete('/api/admin/contact-requests/:id', adminAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM contact_requests WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete contact request.' });
  }
});

// ── ADMIN — STATS ─────────────────────────────────────────────────────────────
app.get('/api/admin/stats', adminAuth, async (req, res) => {
  try {
    const [users, listings, enquiries, contacts] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM users'),
      pool.query('SELECT COUNT(*) FROM listings WHERE approved=TRUE'),
      pool.query('SELECT COUNT(*) FROM sell_enquiries'),
      pool.query('SELECT COUNT(*) FROM contact_requests'),
    ]);
    res.json({
      users:     parseInt(users.rows[0].count),
      listings:  parseInt(listings.rows[0].count),
      enquiries: parseInt(enquiries.rows[0].count),
      contacts:  parseInt(contacts.rows[0].count),
    });
  } catch (err) {
    console.error(err); res.status(500).json({ error: 'Failed to fetch stats.' });
  }
});

// ── ADMIN PORTAL ──────────────────────────────────────────────────────────────
app.get('/admin', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// ── SPA FALLBACK ──────────────────────────────────────────────────────────────
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── BOOT ──────────────────────────────────────────────────────────────────────
initDB().then(() => {
  app.listen(PORT, () => console.log(`🚀  StudentHub running on http://localhost:${PORT}`));
}).catch((err) => {
  console.error('[FATAL] DB init failed:', err.message);
  process.exit(1);
});