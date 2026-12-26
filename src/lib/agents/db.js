// ایجنت‌هایِ دلخواه و تاریخچه‌ی گفتگو (pool کوچکِ مستقل، مثلِ ideas/db.js)
import pg from "pg";
import { BUILTIN_AGENTS } from "./catalog.js";

const { Pool } = pg;
let pool;
let ready = false;

async function db() {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 2 });
  }
  if (!ready) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS agents (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        instructions TEXT NOT NULL,
        access TEXT[] NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS agent_messages (
        id SERIAL PRIMARY KEY,
        agent_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS agent_messages_agent_idx ON agent_messages(agent_id, id);
    `);
    ready = true;
  }
  return pool;
}

const toCustom = (r) => ({ id: `c${r.id}`, name: r.name, icon: "🤖", instructions: r.instructions, access: r.access, custom: true });

export async function listAgents() {
  const { rows } = await (await db()).query(`SELECT * FROM agents ORDER BY id LIMIT 30`);
  return [...BUILTIN_AGENTS, ...rows.map(toCustom)];
}

export async function getAgent(id) {
  return (await listAgents()).find((a) => a.id === id) || null;
}

export async function createAgent({ name, instructions, access }) {
  const { rows } = await (await db()).query(
    `INSERT INTO agents (name, instructions, access) VALUES ($1, $2, $3) RETURNING *`,
    [name, instructions, access]
  );
  return toCustom(rows[0]);
}

export async function deleteAgent(id) {
  const n = /^c(\d+)$/.exec(id)?.[1];
  if (!n) return false;
  await (await db()).query(`DELETE FROM agents WHERE id = $1`, [n]);
  await clearMessages(id);
  return true;
}

export async function listMessages(agentId, limit = 60) {
  const { rows } = await (await db()).query(
    `SELECT role, content FROM agent_messages WHERE agent_id = $1 ORDER BY id DESC LIMIT $2`,
    [agentId, limit]
  );
  return rows.reverse();
}

export async function addMessage(agentId, role, content) {
  await (await db()).query(`INSERT INTO agent_messages (agent_id, role, content) VALUES ($1, $2, $3)`, [agentId, role, content]);
}

export async function addExchange(agentId, userText, reply) {
  await (await db()).query(
    `INSERT INTO agent_messages (agent_id, role, content) VALUES ($1, 'user', $2), ($1, 'assistant', $3)`,
    [agentId, userText, reply]
  );
}

export async function clearMessages(agentId) {
  await (await db()).query(`DELETE FROM agent_messages WHERE agent_id = $1`, [agentId]);
}
