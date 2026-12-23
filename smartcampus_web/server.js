const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

function klNowString() {
  return new Date().toLocaleString('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour12: false
  }).replace(',', '');
}

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      email TEXT NOT NULL,
      password TEXT NOT NULL,
      trust_score INT DEFAULT 100
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id SERIAL PRIMARY KEY,
      applicant TEXT,
      role TEXT,
      room TEXT,
      booking_date TEXT,
      start_time TEXT,
      end_time TEXT,
      status TEXT DEFAULT 'Pending',
      pax INT,
      purpose TEXT,
      email TEXT,
      source TEXT DEFAULT 'Manual',
      ended BOOLEAN DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS fault_tickets (
      id TEXT PRIMARY KEY,
      room TEXT,
      reporter TEXT,
      category TEXT,
      issue_type TEXT,
      details TEXT,
      urgency TEXT,
      status TEXT DEFAULT 'Open',
      admin_fix_note TEXT DEFAULT '',
      created_time TEXT,
      resolved BOOLEAN DEFAULT FALSE
    );

    CREATE TABLE IF NOT EXISTS chat_logs (
      id SERIAL PRIMARY KEY,
      timestamp TEXT,
      username TEXT,
      role TEXT,
      sender TEXT,
      message TEXT,
      is_user BOOLEAN
    );

    CREATE TABLE IF NOT EXISTS emails (
      id SERIAL PRIMARY KEY,
      sent_at TEXT,
      to_email TEXT,
      recipient_name TEXT,
      subject TEXT,
      body TEXT
    );

    CREATE TABLE IF NOT EXISTS system_state (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  const uCount = await pool.query('SELECT COUNT(*) FROM users');
  if (parseInt(uCount.rows[0].count, 10) === 0) {
    await pool.query(`
      INSERT INTO users (username, role, email, password, trust_score) VALUES
      ('Alice', 'Student', 'alice@gmail.com', '123456', 100),
      ('Bob', 'Lecturer', 'bob@gmail.com', '123456', 100)
      ON CONFLICT DO NOTHING;
    `);
  }

  await pool.query(`
    INSERT INTO system_state (key, value)
    VALUES ('broadcast', '📢 CAMPUS 2030 PRO: AI Recommendation, Feedback & Repair Records Loop, Timeline Grid & UAT Active.')
    ON CONFLICT (key) DO NOTHING;
  `);

  console.log('✅ Render PostgreSQL smartcampus_db ready!');
}

initDB().catch(err => console.error('DB Init Error:', err));

// ==================== 1. AUTH ====================
app.post('/api/register', async (req, res) => {
  const { username, role, email, password } = req.body;
  if (!username || !email || !password) return res.status(400).json({ error: 'All fields required' });
  if (username.toLowerCase() === 'admin') return res.status(400).json({ error: 'admin is reserved' });
  try {
    await pool.query(
      'INSERT INTO users (username, role, email, password, trust_score) VALUES ($1,$2,$3,$4,100)',
      [username.trim(), role || 'Student', email.trim(), password]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: 'Account already exists!' });
  }
});

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Enter ID and Password' });
  if (username.toLowerCase() === 'admin') {
    if (password === 'admin123') {
      return res.json({
        ok: true,
        user: { username: 'Administrator', role: 'Admin', email: 'admin@smartcampus.edu', trust_score: 100 }
      });
    }
    return res.status(401).json({ error: 'Invalid Admin Password!' });
  }
  const r = await pool.query(
    'SELECT username, role, email, trust_score FROM users WHERE LOWER(username)=LOWER($1) AND password=$2',
    [username.trim(), password]
  );
  if (r.rows.length === 0) return res.status(401).json({ error: 'Account not found or wrong password!' });
  res.json({ ok: true, user: r.rows[0] });
});

// ==================== 2. BOOKINGS ====================
app.get('/api/bookings', async (req, res) => {
  const r = await pool.query('SELECT * FROM bookings ORDER BY id DESC');
  res.json(r.rows);
});

app.post('/api/bookings', async (req, res) => {
  const { applicant, role, room, booking_date, start_time, end_time, pax, purpose, email, source } = req.body;
  if (!start_time || !end_time || start_time >= end_time) {
    return res.status(400).json({ error: 'Invalid time range (07:00 - 20:00)' });
  }
  const clash = await pool.query(
    `SELECT * FROM bookings
     WHERE room=$1 AND booking_date=$2 AND status!='Rejected' AND ended=FALSE
       AND start_time < $4 AND end_time > $3`,
    [room, booking_date, start_time, end_time]
  );
  if (clash.rows.length > 0) {
    return res.status(409).json({
      error: `Time slot conflicts with booking #${clash.rows[0].id} (${clash.rows[0].start_time}-${clash.rows[0].end_time})`
    });
  }
  const r = await pool.query(
    `INSERT INTO bookings (applicant, role, room, booking_date, start_time, end_time, pax, purpose, email, source, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Pending') RETURNING *`,
    [applicant, role, room, booking_date, start_time, end_time, parseInt(pax, 10) || 1, purpose, email || '', source || 'Manual']
  );
  res.json({ ok: true, booking: r.rows[0] });
});

app.patch('/api/bookings/:id', async (req, res) => {
  const { status } = req.body;
  const r = await pool.query('UPDATE bookings SET status=$1 WHERE id=$2 RETURNING *', [status, req.params.id]);
  if (r.rows[0]) {
    await pool.query(
      'INSERT INTO emails (sent_at, to_email, recipient_name, subject, body) VALUES ($1,$2,$3,$4,$5)',
      [klNowString(), r.rows[0].email || 'user@smartcampus.edu', r.rows[0].applicant,
       `Booking #${r.rows[0].id} ${status}`,
       `Your booking for ${r.rows[0].room} (${r.rows[0].booking_date} ${r.rows[0].start_time}-${r.rows[0].end_time}) is now ${status}.`]
    );
  }
  res.json({ ok: true });
});

app.delete('/api/bookings/:id', async (req, res) => {
  await pool.query('DELETE FROM bookings WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// ==================== 3. FEEDBACK & REPAIR TICKETS ====================
app.get('/api/tickets', async (req, res) => {
  const r = await pool.query('SELECT * FROM fault_tickets ORDER BY id DESC');
  res.json(r.rows);
});

app.post('/api/tickets', async (req, res) => {
  const { room, reporter, category, issue_type, details, urgency } = req.body;
  const cnt = await pool.query('SELECT COUNT(*) FROM fault_tickets');
  const id = 'FB-' + (parseInt(cnt.rows[0].count, 10) + 101);
  await pool.query(
    `INSERT INTO fault_tickets (id, room, reporter, category, issue_type, details, urgency, status, admin_fix_note, created_time, resolved)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'Open','',$8,FALSE)`,
    [id, room, reporter, category || 'Fault / Feedback', issue_type, details || '', urgency || 'Normal', klNowString()]
  );
  res.json({ ok: true, id });
});

app.patch('/api/tickets/:id', async (req, res) => {
  const { status, admin_fix_note } = req.body;
  const resolved = status === 'Resolved / Fixed';
  await pool.query(
    'UPDATE fault_tickets SET status=$1, admin_fix_note=$2, resolved=$3 WHERE id=$4',
    [status, admin_fix_note || '', resolved, req.params.id]
  );
  res.json({ ok: true });
});

// ==================== 4. AI CHAT LOGS ====================
app.get('/api/chats', async (req, res) => {
  const r = await pool.query('SELECT * FROM chat_logs ORDER BY id ASC');
  res.json(r.rows);
});

app.post('/api/chats', async (req, res) => {
  const { username, role, message } = req.body;
  const ts = klNowString();
  await pool.query(
    'INSERT INTO chat_logs (timestamp, username, role, sender, message, is_user) VALUES ($1,$2,$3,$4,$5,TRUE)',
    [ts, username, role, username, message]
  );
  let reply = '你可以直接告诉我人数和时间（例如：明天 10:00 20人），或者前往左侧 Booking 页面提交预订。';
  if (message.includes('电脑') || message.toLowerCase().includes('lab')) {
    reply = '推荐 **Computer Lab**（40人，6.5 kW/h，双投影+10Gbps LAN），适合编程和实验课。';
  } else if (message.includes('讨论') || message.toLowerCase().includes('discuss')) {
    reply = '推荐 **Discussion Room**（10人，1.8 kW/h，75寸 4K 电视+玻璃白板），最节能。';
  } else if (message.includes('大') || message.includes('礼堂') || message.toLowerCase().includes('hall')) {
    reply = '推荐 **Multipurpose Hall**（100人，12.0 kW/h，舞台+线阵音响），适合讲座和大型活动。';
  }
  await pool.query(
    'INSERT INTO chat_logs (timestamp, username, role, sender, message, is_user) VALUES ($1,$2,$3,$4,$5,FALSE)',
    [ts, username, role, 'AI Booking Concierge', reply]
  );
  res.json({ ok: true, reply });
});

// ==================== 5. BROADCAST & EMAILS ====================
app.get('/api/state', async (req, res) => {
  const b = await pool.query("SELECT value FROM system_state WHERE key='broadcast'");
  const e = await pool.query('SELECT * FROM emails ORDER BY id DESC LIMIT 50');
  res.json({
    broadcast: b.rows[0] ? b.rows[0].value : '',
    emails: e.rows
  });
});

app.post('/api/broadcast', async (req, res) => {
  const { message } = req.body;
  await pool.query(
    "INSERT INTO system_state (key, value) VALUES ('broadcast', $1) ON CONFLICT (key) DO UPDATE SET value=$1",
    [message]
  );
  res.json({ ok: true });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Smart Campus 2030 Pro running on port ${PORT}`));
