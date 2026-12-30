import pg from "pg";
import { randomUUID, randomBytes } from "node:crypto";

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
  const tokens = normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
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
    try { return await apiVector(text); }
    catch (error) {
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
  let dot = 0, leftNorm = 0, rightNorm = 0;
  for (let index = 0; index < left.length; index++) {
    dot += left[index] * (right[index] || 0);
    leftNorm += left[index] * left[index];
  }
  for (const value of right) rightNorm += value * value;
  if (!leftNorm || !rightNorm) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function rowToSpace(row) {
  const space = {
    id: row.id,
    name: row.name,
    icon: row.icon || "✦",
    color: row.color || "lilac",
    visibility: row.visibility || "private",
  };
  if (row.role) space.role = row.role;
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
  if (row.createdBy) item.createdBy = row.createdBy;
  if (row.createdByName) item.createdByName = row.createdByName;
  if (row.similarity !== undefined) item.similarity = Math.round(Number(row.similarity) * 100) / 100;
  return item;
}

const itemColumns = `id, space_id AS "spaceId", type, text, category,
  CASE WHEN due_date IS NULL THEN NULL ELSE to_char(due_date, 'YYYY-MM-DD') END AS "dueDate",
  recurrence, priority, done, completed_at AS "completedAt", series_id AS "seriesId",
  source_completion_id AS "sourceCompletionId", created_by AS "createdBy",
  (SELECT u.display_name FROM users u WHERE u.id = created_by) AS "createdByName", created_at AS "createdAt"`;

async function readStoreRows(client) {
  const query = (text, values) => (client || pool).query(text, values);
  const spaces = (await query(`SELECT id, name, icon, color, visibility, temporary, expires_at AS "expiresAt", created_at AS "createdAt" FROM spaces ORDER BY created_at, id`)).rows.map(rowToSpace);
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
      `INSERT INTO spaces (id, name, icon, color, visibility, temporary, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now()))
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, icon = EXCLUDED.icon, color = EXCLUDED.color,
         visibility = EXCLUDED.visibility, temporary = EXCLUDED.temporary, expires_at = EXCLUDED.expires_at`,
      [space.id, space.name, space.icon || "✦", space.color || "lilac", space.visibility || "public",
        Boolean(space.temporary), isoOrNull(space.expiresAt), isoOrNull(space.createdAt)],
    );
  }
  const spaceIds = (store.spaces || []).map((space) => space.id);
  await query("DELETE FROM spaces WHERE id <> ALL($1::text[])", [spaceIds]);
  const priorText = new Map((await query("SELECT id, text FROM items")).rows.map((row) => [row.id, row.text]));
  for (const item of store.items || []) {
    const vector = priorText.get(item.id) === item.text ? null : await embedText(item.text);
    await query(
      `INSERT INTO items (id, space_id, type, text, category, due_date, recurrence, priority, done,
         completed_at, series_id, source_completion_id, created_at, embedding, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12, COALESCE($13::timestamptz, now()), $14::vector, $15)
       ON CONFLICT (id) DO UPDATE SET space_id = EXCLUDED.space_id, type = EXCLUDED.type, text = EXCLUDED.text,
         category = EXCLUDED.category, due_date = EXCLUDED.due_date, recurrence = EXCLUDED.recurrence,
         priority = EXCLUDED.priority, done = EXCLUDED.done, completed_at = EXCLUDED.completed_at,
         series_id = EXCLUDED.series_id, source_completion_id = EXCLUDED.source_completion_id,
         created_at = EXCLUDED.created_at, embedding = COALESCE(EXCLUDED.embedding, items.embedding)`,
      [item.id, item.spaceId, item.type, item.text, item.category || null, item.dueDate || null, item.recurrence || "none",
        Number(item.priority || 4), Boolean(item.done), isoOrNull(item.completedAt), item.seriesId || null,
        item.sourceCompletionId || null, isoOrNull(item.createdAt), vector ? formatVector(vector) : null, item.createdBy || null],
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
    throw new Error(`The pgvector extension is unavailable. Install pgvector and run CREATE EXTENSION vector; (${error.message})`);
  }

  // Core tables
  await pool.query("CREATE TABLE IF NOT EXISTS app_settings (key text PRIMARY KEY, value text NOT NULL)");
  await pool.query(`CREATE TABLE IF NOT EXISTS spaces (
    id text PRIMARY KEY,
    name text NOT NULL,
    icon text,
    color text,
    visibility text NOT NULL DEFAULT 'public',
    owner_id text,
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

  // User & membership tables
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY,
    username text NOT NULL UNIQUE,
    display_name text NOT NULL,
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS space_members (
    space_id text NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role text NOT NULL DEFAULT 'member',
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (space_id, user_id))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS space_invites (
    id text PRIMARY KEY,
    space_id text NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    token text NOT NULL UNIQUE,
    created_by text NOT NULL REFERENCES users(id),
    expires_at timestamptz NOT NULL,
    used_by text REFERENCES users(id),
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now())`);

  // Indices
  await pool.query("CREATE INDEX IF NOT EXISTS items_space_idx ON items (space_id)");
  await pool.query("CREATE INDEX IF NOT EXISTS space_members_user_idx ON space_members (user_id)");

  // Alter spaces: add columns if missing (migration)
  await pool.query(`ALTER TABLE spaces ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public'`);
  await pool.query(`ALTER TABLE spaces ADD COLUMN IF NOT EXISTS owner_id text`);

  await pool.query("ALTER TABLE items ADD COLUMN IF NOT EXISTS created_by text REFERENCES users(id) ON DELETE SET NULL");

  // Seed from JSON store if DB is empty
  const counts = await pool.query("SELECT (SELECT count(*) FROM spaces) AS spaces, (SELECT count(*) FROM items) AS items");
  const empty = Number(counts.rows[0].spaces) === 0 && Number(counts.rows[0].items) === 0;
  if (empty && seedStore?.spaces?.length) {
    await withTransaction(async (client) => writeStore(seedStore, client));
    console.info("Imported existing Spaces lists into Postgres.");
  }

  // Embedding dimension probe
  const probe = await embedText("spaces search probe");
  if (probe) {
    await pool.query("INSERT INTO app_settings (key, value) VALUES ('embedding_dimensions', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [String(probe.length)]);
    await pool.query("UPDATE items SET embedding = NULL WHERE embedding IS NOT NULL AND vector_dims(embedding) <> $1", [probe.length]);
  }
  await backfillEmbeddings();
}

export async function readStore() { return readStoreRows(null); }

export async function updateStore(mutator) {
  return withTransaction(async (client) => {
    const store = await readStoreRows(client);
    const result = await mutator(store);
    await writeStore(store, client);
    return result;
  });
}

// spaceIds: only these spaces are searched (null: all of them)
export async function searchItems(queryText, spaceIds) {
  const vector = await embedText(queryText);
  if (!vector) return [];
  const { rows } = await pool.query(
    `SELECT ${itemColumns.replace('created_at AS "createdAt"', 'created_at AS "createdAt", i.embedding <=> $1::vector AS distance')}
       FROM items i
      WHERE i.embedding IS NOT NULL AND ($2::text[] IS NULL OR i.space_id = ANY($2))
      ORDER BY i.embedding <=> $1::vector
      LIMIT 20`,
    [formatVector(vector), spaceIds || null],
  );
  return rows.map((row) => rowToItem({ ...row, similarity: 1 - Number(row.distance) })).filter((item) => item.similarity >= minimumSimilarity);
}

export async function ping() { await pool.query("SELECT 1"); }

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

// ── User management ──────────────────────────────────────────────────────────

// A new account gets a private space of its own and joins every shared ("public") space.
export async function createUser(username, displayName, passwordHash) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO users (id, username, display_name, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, username, display_name AS "displayName"`,
      [randomUUID(), username.toLowerCase().trim(), displayName.trim(), passwordHash],
    );
    const user = rows[0];
    const spaceId = randomUUID();
    await client.query(
      "INSERT INTO spaces (id, name, icon, color, visibility, owner_id, temporary) VALUES ($1, 'My space', '✦', 'violet', 'private', $2, false)",
      [spaceId, user.id],
    );
    await client.query("INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'owner')", [spaceId, user.id]);
    await client.query(
      "INSERT INTO space_members (space_id, user_id, role) SELECT id, $1, 'member' FROM spaces WHERE visibility = 'public' ON CONFLICT DO NOTHING",
      [user.id],
    );
    return user;
  });
}

export async function findUserByUsername(username) {
  const { rows } = await pool.query(
    `SELECT id, username, display_name AS "displayName", password_hash AS "passwordHash"
     FROM users WHERE username = $1`,
    [username.toLowerCase().trim()],
  );
  return rows[0] || null;
}

export async function getUserById(id) {
  const { rows } = await pool.query(
    `SELECT id, username, display_name AS "displayName" FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] || null;
}

export async function getUserCount() {
  const { rows } = await pool.query("SELECT count(*) AS cnt FROM users");
  return Number(rows[0].cnt);
}

// ── Space membership ─────────────────────────────────────────────────────────

export async function getUserSpaces(userId) {
  const { rows } = await pool.query(
    `SELECT s.id, s.name, s.icon, s.color, s.visibility, s.temporary,
       s.expires_at AS "expiresAt", s.created_at AS "createdAt", sm.role,
       (s.id <> 'home' AND (s.owner_id = $1 OR (s.owner_id IS NULL AND s.visibility = 'public'))) AS "canDelete",
       ARRAY(SELECT u.display_name FROM space_members m JOIN users u ON u.id = m.user_id
             WHERE m.space_id = s.id ORDER BY m.joined_at, u.id) AS members
     FROM spaces s
     JOIN space_members sm ON sm.space_id = s.id AND sm.user_id = $1
     ORDER BY s.created_at, s.id`,
    [userId],
  );
  return rows.map((row) => ({ ...rowToSpace(row), canDelete: row.canDelete, members: row.members }));
}

// The spaces of one account and what is in them, in one go (the app asks for this every few seconds)
export async function getUserStore(userId) {
  const spaces = await getUserSpaces(userId);
  const { rows } = await pool.query(
    `SELECT ${itemColumns} FROM items WHERE space_id = ANY($1::text[]) ORDER BY created_at, id`,
    [spaces.map((space) => space.id)],
  );
  return { spaces, items: rows.map(rowToItem) };
}

export async function deleteSpace(spaceId) {
  await pool.query("DELETE FROM spaces WHERE id = $1 AND id <> 'home'", [spaceId]);
}

export async function userCanAccessSpace(userId, spaceId) {
  const { rows } = await pool.query(
    "SELECT 1 FROM space_members WHERE space_id = $1 AND user_id = $2",
    [spaceId, userId],
  );
  return rows.length > 0;
}

export async function addSpaceMember(spaceId, userId, role = "member") {
  await pool.query(
    `INSERT INTO space_members (space_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (space_id, user_id) DO NOTHING`,
    [spaceId, userId, role],
  );
}

export async function removeSpaceMember(spaceId, userId) {
  await pool.query("DELETE FROM space_members WHERE space_id = $1 AND user_id = $2", [spaceId, userId]);
}

export async function getSpaceMembers(spaceId) {
  const { rows } = await pool.query(
    `SELECT u.id, u.username, u.display_name AS "displayName", sm.role, sm.joined_at AS "joinedAt"
     FROM space_members sm
     JOIN users u ON u.id = sm.user_id
     WHERE sm.space_id = $1
     ORDER BY sm.joined_at`,
    [spaceId],
  );
  return rows;
}

// A shared ("public") space is for the whole household: everyone who is in Home.
export async function createSpaceWithOwner(name, icon, color, visibility, ownerId, expiresAt) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO spaces (id, name, icon, color, visibility, owner_id, temporary, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz) RETURNING id`,
      [randomUUID(), name, icon || "✦", color || "lilac", visibility || "private", ownerId, Boolean(expiresAt), expiresAt || null],
    );
    const id = rows[0].id;
    await client.query("INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'owner')", [id, ownerId]);
    if (visibility === "public") {
      await client.query(
        "INSERT INTO space_members (space_id, user_id, role) SELECT $1, user_id, 'member' FROM space_members WHERE space_id = 'home' ON CONFLICT DO NOTHING",
        [id],
      );
    }
    return id;
  });
}

// ── Invites ───────────────────────────────────────────────────────────────────

export async function createSpaceInvite(spaceId, createdBy) {
  const id = randomUUID();
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const { rows } = await pool.query(
    `INSERT INTO space_invites (id, space_id, token, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, token, expires_at AS "expiresAt"`,
    [id, spaceId, token, createdBy, expiresAt],
  );
  return rows[0];
}

export async function acceptSpaceInvite(token, userId) {
  const { rows } = await pool.query(
    `SELECT si.id, si.space_id AS "spaceId", si.expires_at AS "expiresAt", si.used_by AS "usedBy"
     FROM space_invites si WHERE si.token = $1`,
    [token],
  );
  if (!rows.length) throw Object.assign(new Error("Invite link not found."), { status: 404 });
  const invite = rows[0];
  if (invite.usedBy) throw Object.assign(new Error("This invite has already been used."), { status: 409 });
  if (new Date(invite.expiresAt) < new Date()) throw Object.assign(new Error("This invite has expired."), { status: 410 });
  await pool.query("UPDATE space_invites SET used_by = $1, used_at = now() WHERE id = $2", [userId, invite.id]);
  await addSpaceMember(invite.spaceId, userId, "member");
  const { rows: spaceRows } = await pool.query(
    `SELECT id, name, icon, color, visibility, temporary, expires_at AS "expiresAt", created_at AS "createdAt"
     FROM spaces WHERE id = $1`,
    [invite.spaceId],
  );
  return { ...rowToSpace(spaceRows[0]), role: "member" };
}

// ── Seed initial users on first boot ─────────────────────────────────────────

export async function seedInitialUsers(users) {
  const count = await getUserCount();
  if (count > 0) return false;
  for (const user of users) {
    await createUser(user.username, user.displayName, user.passwordHash);
  }
  // Make all existing spaces members of the first user (owner)
  if (users.length > 0) {
    const firstUser = await findUserByUsername(users[0].username);
    if (firstUser) {
      const { rows } = await pool.query("SELECT id FROM spaces");
      for (const row of rows) {
        await pool.query(
          "INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING",
          [row.id, firstUser.id],
        );
        await pool.query("UPDATE spaces SET owner_id = $1 WHERE id = $2 AND owner_id IS NULL", [firstUser.id, row.id]);
      }
      // Second user gets member access to all spaces
      if (users.length > 1) {
        const secondUser = await findUserByUsername(users[1].username);
        if (secondUser) {
          for (const row of rows) {
            await pool.query(
              "INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING",
              [row.id, secondUser.id],
            );
          }
        }
      }
    }
  }
  return true;
}
