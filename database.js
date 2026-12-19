import pg from "pg";

const { Pool } = pg;

const localDimensions = 256;
const minimumSimilarity = Number(process.env.SEARCH_MIN_SIMILARITY || 0.1);
const embeddingProvider = process.env.EMBEDDINGS_API_KEY ? "api" : "local";
let pool = null;

function isoOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

function hash32(value) {
  let hash = 2166136261;
  for (const byte of Buffer.from(value, "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function localVector(text) {
  const normalized = String(text || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const tokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const compact = ` ${tokens.join(" ")} `;
  const vector = new Array(localDimensions).fill(0);
  const bump = (feature, weight) => {
    const hash = hash32(feature);
    vector[hash % localDimensions] += (hash & 1 ? 1 : -1) * weight;
  };
  for (const token of tokens) bump(`w:${token}`, 3);
  for (let index = 0; index + 1 < tokens.length; index++) bump(`b:${tokens[index]}|${tokens[index + 1]}`, 2);
  for (let index = 0; index + 3 <= compact.length; index++) bump(`g:${compact.slice(index, index + 3)}`, 1);
  let sum = 0;
  for (const value of vector) sum += value * value;
  if (!sum) return vector;
  const scale = 1 / Math.sqrt(sum);
  return vector.map((value) => value * scale);
}

async function apiVector(text) {
  const base = String(process.env.EMBEDDINGS_API_BASE || "https://api.openai.com/v1").replace(/\/+$/, "");
  const response = await fetch(`${base}/embeddings`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.EMBEDDINGS_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: process.env.EMBEDDINGS_MODEL || "text-embedding-3-small", input: String(text).slice(0, 8000) }),
  });
  if (!response.ok) throw new Error(`Embedding request failed (${response.status}).`);
  const payload = await response.json();
  const vector = payload?.data?.[0]?.embedding;
  if (!Array.isArray(vector) || !vector.length) throw new Error("The embeddings endpoint returned no vector.");
  return vector;
}

async function embedText(text) {
  if (embeddingProvider === "api") {
    try {
      return await apiVector(text);
    } catch (error) {
      console.warn("Embedding request failed; the item will be indexed on a later write:", error.message);
      return null;
    }
  }
  return localVector(text);
}

function formatVector(vector) {
  return `[${vector.join(",")}]`;
}

function cosineSimilarity(left, right) {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index++) {
    dot += left[index] * (right[index] || 0);
    leftNorm += left[index] * left[index];
  }
  for (const value of right) rightNorm += value * value;
  if (!leftNorm || !rightNorm) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function rowToSpace(row) {
  const space = { id: row.id, name: row.name, icon: row.icon || "✦", color: row.color || "lilac" };
  if (row.temporary) space.temporary = true;
  if (row.expiresAt) space.expiresAt = new Date(row.expiresAt).toISOString();
  if (row.createdAt) space.createdAt = new Date(row.createdAt).toISOString();
  return space;
}

function rowToItem(row) {
  const item = {
    id: row.id,
    spaceId: row.spaceId,
    type: row.type,
    text: row.text,
    category: row.category || "Other",
    dueDate: row.dueDate || null,
    recurrence: row.recurrence || "none",
    priority: Number(row.priority ?? 4),
    done: Boolean(row.done),
    seriesId: row.seriesId ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
  if (row.completedAt) item.completedAt = new Date(row.completedAt).toISOString();
  if (row.sourceCompletionId) item.sourceCompletionId = row.sourceCompletionId;
  if (row.similarity !== undefined) item.similarity = Math.round(Number(row.similarity) * 100) / 100;
  return item;
}

const itemColumns = `id, space_id AS "spaceId", type, text, category,
  CASE WHEN due_date IS NULL THEN NULL ELSE to_char(due_date, 'YYYY-MM-DD') END AS "dueDate",
  recurrence, priority, done, completed_at AS "completedAt", series_id AS "seriesId",
  source_completion_id AS "sourceCompletionId", created_at AS "createdAt"`;

async function readStoreRows(client) {
  const query = (text, values) => (client || pool).query(text, values);
  const spaces = (await query(`SELECT id, name, icon, color, temporary, expires_at AS "expiresAt", created_at AS "createdAt" FROM spaces ORDER BY created_at, id`)).rows.map(rowToSpace);
  const items = (await query(`SELECT ${itemColumns} FROM items ORDER BY created_at, id`)).rows.map(rowToItem);
  const processedMessageIds = (await query("SELECT message_id FROM processed_messages ORDER BY seen_at DESC LIMIT 1000")).rows.map((row) => row.message_id);
  return { spaces, items, processedMessageIds };
}

async function backfillEmbeddings(client) {
  const query = (text, values) => (client || pool).query(text, values);
  const pending = (await query("SELECT id, text FROM items WHERE embedding IS NULL")).rows;
  for (const row of pending) {
    const vector = await embedText(row.text);
    if (!vector) continue;
    await query("UPDATE items SET embedding = $1::vector WHERE id = $2", [formatVector(vector), row.id]);
  }
}

async function writeStore(store, client) {
  const query = (text, values) => (client || pool).query(text, values);
  for (const space of store.spaces || []) {
    await query(
      `INSERT INTO spaces (id, name, icon, color, temporary, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()))
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, icon = EXCLUDED.icon, color = EXCLUDED.color,
         temporary = EXCLUDED.temporary, expires_at = EXCLUDED.expires_at`,
      [space.id, space.name, space.icon || "✦", space.color || "lilac", Boolean(space.temporary), isoOrNull(space.expiresAt), isoOrNull(space.createdAt)],
    );
  }
  const spaceIds = (store.spaces || []).map((space) => space.id);
  await query("DELETE FROM spaces WHERE id <> ALL($1::text[])", [spaceIds]);
  const priorText = new Map((await query("SELECT id, text FROM items")).rows.map((row) => [row.id, row.text]));
  for (const item of store.items || []) {
    const vector = priorText.get(item.id) === item.text ? null : await embedText(item.text);
    await query(
      `INSERT INTO items (id, space_id, type, text, category, due_date, recurrence, priority, done,
         completed_at, series_id, source_completion_id, created_at, embedding)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12, COALESCE($13::timestamptz, now()), $14::vector)
       ON CONFLICT (id) DO UPDATE SET space_id = EXCLUDED.space_id, type = EXCLUDED.type, text = EXCLUDED.text,
         category = EXCLUDED.category, due_date = EXCLUDED.due_date, recurrence = EXCLUDED.recurrence,
         priority = EXCLUDED.priority, done = EXCLUDED.done, completed_at = EXCLUDED.completed_at,
         series_id = EXCLUDED.series_id, source_completion_id = EXCLUDED.source_completion_id,
         created_at = EXCLUDED.created_at, embedding = COALESCE(EXCLUDED.embedding, items.embedding)`,
      [item.id, item.spaceId, item.type, item.text, item.category || null, item.dueDate || null, item.recurrence || "none",
        Number(item.priority || 4), Boolean(item.done), isoOrNull(item.completedAt), item.seriesId || null,
        item.sourceCompletionId || null, isoOrNull(item.createdAt), vector ? formatVector(vector) : null],
    );
  }
  const itemIds = (store.items || []).map((item) => item.id);
  await query("DELETE FROM items WHERE id <> ALL($1::text[])", [itemIds]);
  for (const messageId of store.processedMessageIds || []) {
    await query("INSERT INTO processed_messages (message_id) VALUES ($1) ON CONFLICT (message_id) DO NOTHING", [messageId]);
  }
  await query("DELETE FROM processed_messages WHERE message_id NOT IN (SELECT message_id FROM processed_messages ORDER BY seen_at DESC LIMIT 1000)");
  await backfillEmbeddings(client);
}

async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function initDatabase(seedStore) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
    ssl: process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : undefined,
  });
  await pool.query("SELECT 1");
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
  } catch (error) {
    throw new Error(`The pgvector extension is unavailable on this database. Install pgvector and run CREATE EXTENSION vector; (${error.message})`);
  }
  await pool.query("CREATE TABLE IF NOT EXISTS app_settings (key text PRIMARY KEY, value text NOT NULL)");
  await pool.query(`CREATE TABLE IF NOT EXISTS spaces (
    id text PRIMARY KEY,
    name text NOT NULL,
    icon text,
    color text,
    temporary boolean,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS items (
    id text PRIMARY KEY,
    space_id text NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    type text NOT NULL,
    text text NOT NULL,
    category text,
    due_date date,
    recurrence text,
    priority integer,
    done boolean,
    completed_at timestamptz,
    series_id text,
    source_completion_id text,
    created_at timestamptz NOT NULL,
    embedding vector)`);
  await pool.query("CREATE TABLE IF NOT EXISTS processed_messages (message_id text PRIMARY KEY, seen_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("CREATE INDEX IF NOT EXISTS items_space_idx ON items (space_id)");
  const counts = await pool.query("SELECT (SELECT count(*) FROM spaces) AS spaces, (SELECT count(*) FROM items) AS items");
  const empty = Number(counts.rows[0].spaces) === 0 && Number(counts.rows[0].items) === 0;
  if (empty && seedStore?.spaces?.length) {
    await withTransaction(async (client) => writeStore(seedStore, client));
    console.info("Imported the existing Spaces lists into Postgres.");
  }
  const probe = await embedText("spaces search probe");
  if (probe) {
    await pool.query("INSERT INTO app_settings (key, value) VALUES ('embedding_dimensions', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [String(probe.length)]);
    await pool.query("UPDATE items SET embedding = NULL WHERE embedding IS NOT NULL AND vector_dims(embedding) <> $1", [probe.length]);
  }
  await backfillEmbeddings();
}

export async function readStore() {
  return readStoreRows(null);
}

export async function updateStore(mutator) {
  return withTransaction(async (client) => {
    const store = await readStoreRows(client);
    const result = await mutator(store);
    await writeStore(store, client);
    return result;
  });
}

export async function searchItems(queryText, spaceId) {
  const vector = await embedText(queryText);
  if (!vector) return [];
  const { rows } = await pool.query(
    `SELECT ${itemColumns.replace("created_at AS \"createdAt\"", "created_at AS \"createdAt\", i.embedding <=> $1::vector AS distance")}
       FROM items i
      WHERE i.embedding IS NOT NULL AND ($2::text IS NULL OR i.space_id = $2)
      ORDER BY i.embedding <=> $1::vector
      LIMIT 20`,
    [formatVector(vector), spaceId || null],
  );
  return rows.map((row) => rowToItem({ ...row, similarity: 1 - Number(row.distance) })).filter((item) => item.similarity >= minimumSimilarity);
}

export async function searchInMemory(store, queryText, spaceId) {
  const queryVector = localVector(queryText);
  const scored = [];
  for (const item of store.items) {
    if (spaceId && item.spaceId !== spaceId) continue;
    const similarity = cosineSimilarity(localVector(item.text), queryVector);
    if (similarity >= minimumSimilarity) scored.push({ ...item, similarity: Math.round(similarity * 100) / 100 });
  }
  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, 20);
}
