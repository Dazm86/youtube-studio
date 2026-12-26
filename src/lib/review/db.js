import pg from "pg";

const { Pool } = pg;
let pool;
let ready = false;

async function db() {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2 });
  }
  if (!ready) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS video_reviews (
        video_id TEXT PRIMARY KEY,
        title TEXT,
        status TEXT NOT NULL,
        report JSONB,
        intended_privacy TEXT,
        publish_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        decided_at TIMESTAMPTZ
      );
    `);
    ready = true;
  }
  return pool;
}

// status: pending (منتظرِ تأیید) | passed | approved | rejected
export async function saveReview({ videoId, title, status, report, intendedPrivacy, publishAt }) {
  await (await db()).query(
    `INSERT INTO video_reviews (video_id, title, status, report, intended_privacy, publish_at)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (video_id) DO NOTHING`,
    [videoId, title || null, status, JSON.stringify(report || {}), intendedPrivacy || null, publishAt || null]
  );
}

export async function listReviews(limit = 30) {
  const { rows } = await (await db()).query(
    `SELECT * FROM video_reviews ORDER BY (status = 'pending') DESC, created_at DESC LIMIT $1`,
    [limit]
  );
  return rows;
}

export async function getReview(videoId) {
  const { rows } = await (await db()).query(`SELECT * FROM video_reviews WHERE video_id = $1`, [videoId]);
  return rows[0] || null;
}

export async function decideReview(videoId, status) {
  await (await db()).query(
    `UPDATE video_reviews SET status = $2, decided_at = now() WHERE video_id = $1 AND status = 'pending'`,
    [videoId, status]
  );
}
