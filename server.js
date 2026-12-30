import { createHmac, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

try {
  const envFile = readFileSync(new URL("./.env", import.meta.url), "utf8");
  for (const line of envFile.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([\w.]+)\s*=\s*(.*)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
} catch {}

const db = process.env.DATABASE_URL ? await import("./database.js") : null;

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const dataDir = path.resolve(root, process.env.DATA_DIR || "./data");
const dataFile = path.join(dataDir, "lists.json");
const maxBodyBytes = 1024 * 1024;

const seededSpaces = [
  { id: "home", name: "Home", icon: "⌂", color: "mint" },
  { id: "weekend", name: "Weekend trip", icon: "✦", color: "peach" },
  { id: "work", name: "Work", icon: "▤", color: "lilac" },
];

const seededItems = [
  { id: "demo-task-1", spaceId: "home", type: "todo", text: "Plan dinners for the week", category: "Personal", dueDate: null, recurrence: "none", priority: 2, done: false, createdAt: "2026-11-30T08:15:00.000Z" },
  { id: "demo-task-2", spaceId: "home", type: "todo", text: "Water the plants", category: "Home", dueDate: null, recurrence: "none", priority: 4, done: false, createdAt: "2026-11-30T08:30:00.000Z" },
  { id: "demo-task-3", spaceId: "home", type: "todo", text: "Book a table for Friday", category: "Personal", dueDate: null, recurrence: "none", priority: 4, done: true, createdAt: "2026-11-29T12:00:00.000Z" },
  { id: "demo-shop-1", spaceId: "home", type: "shopping", text: "Cherry tomatoes", category: "Produce", dueDate: null, recurrence: "none", priority: 3, done: false, createdAt: "2026-11-30T08:10:00.000Z" },
  { id: "demo-shop-2", spaceId: "home", type: "shopping", text: "Oat milk", category: "Dairy & alternatives", dueDate: null, recurrence: "none", priority: 4, done: false, createdAt: "2026-11-30T08:20:00.000Z" },
  { id: "demo-shop-3", spaceId: "home", type: "shopping", text: "Dish soap", category: "Household", dueDate: null, recurrence: "none", priority: 4, done: false, createdAt: "2026-11-30T08:25:00.000Z" },
  { id: "demo-shop-4", spaceId: "weekend", type: "shopping", text: "Trail mix", category: "Snacks", dueDate: null, recurrence: "none", priority: 4, done: false, createdAt: "2026-11-29T16:10:00.000Z" },
];

const sharedMode = Boolean(process.env.APP_ACCESS_CODE && process.env.SESSION_SECRET);
const misconfigured = Boolean(process.env.APP_ACCESS_CODE) !== Boolean(process.env.SESSION_SECRET);
// USER_ACCOUNTS=off: only the shared access code signs in (no sign-up, no usernames, no invites).
const accountsEnabled = Boolean(process.env.DATABASE_URL) && !/^(off|0|false|no)$/i.test(process.env.USER_ACCOUNTS || "");
const startedAt = Date.now();
const scryptAsync = promisify(scrypt);
let writeQueue = Promise.resolve();

// ── Password helpers ──────────────────────────────────────────────────────────
async function hashPassword(password) {
  const salt = randomUUID().replace(/-/g, "");
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString("hex")}`;
}

async function verifyPassword(password, stored) {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  const derived = await scryptAsync(password, salt, 64);
  const expected = Buffer.from(hex, "hex");
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

function json(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function htmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

async function readRawBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function initialStore() {
  return { spaces: structuredClone(seededSpaces), items: structuredClone(seededItems), processedMessageIds: [] };
}

async function readJsonStore() {
  try {
    return JSON.parse(await readFile(dataFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await mkdir(dataDir, { recursive: true });
    const fresh = initialStore();
    await writeFile(dataFile, JSON.stringify(fresh, null, 2), "utf8");
    return fresh;
  }
}

async function readStore() {
  if (db) return db.readStore();
  return readJsonStore();
}

function updateStore(mutator) {
  const operation = writeQueue.then(async () => {
    if (db) return db.updateStore(mutator);
    const store = await readJsonStore();
    const result = await mutator(store);
    await mkdir(dataDir, { recursive: true });
    const tempFile = `${dataFile}.${process.pid}.tmp`;
    await writeFile(tempFile, JSON.stringify(store, null, 2), "utf8");
    await rename(tempFile, dataFile);
    return result;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

// Writes that go straight to the database wait their turn too: updateStore deletes what its snapshot didn't have.
function inWriteQueue(work) {
  const operation = writeQueue.then(work);
  writeQueue = operation.catch(() => {});
  return operation;
}

function sessionSignature(payload) {
  return createHmac("sha256", process.env.SESSION_SECRET || "").update(payload).digest("base64url");
}

function hasValidSession(req) {
  if (!sharedMode) return false;
  const cookie = req.headers.cookie || "";
  const token = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("space_session="))?.slice("space_session=".length);
  if (!token) return false;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return false;
  const expected = sessionSignature(payload);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    // With accounts on, a session belongs to a person: one from the access code alone would see everybody's lists.
    if (Boolean(data.userId) !== accountsEnabled) return false;
    return data.expiresAt > Date.now() ? data : false;
  } catch {
    return false;
  }
}

function getSessionUser(req) {
  const data = hasValidSession(req);
  return data ? (data.userId || null) : null;
}

// Wrong codes and passwords, per visitor: after 10 in 15 minutes the visitor waits.
const failedSignIns = new Map();
const signInWindowMs = 15 * 60 * 1000;
const maxFailedSignIns = 10;

function visitor(req) {
  const local = /^(::1|::ffff:127\.|127\.)/.test(req.socket.remoteAddress || "");
  // Cloudflare's header counts only when the request came through the tunnel on this machine
  return String((local && req.headers["cf-connecting-ip"]) || req.socket.remoteAddress || "");
}

function signInBlocked(req, res) {
  const entry = failedSignIns.get(visitor(req));
  if (!entry || entry.until <= Date.now() || entry.count < maxFailedSignIns) return false;
  json(res, 429, { error: "Too many tries. Wait 15 minutes and try again." }, { "retry-after": "900" });
  return true;
}

function noteFailedSignIn(req) {
  const now = Date.now();
  for (const [key, entry] of failedSignIns) if (entry.until <= now) failedSignIns.delete(key);
  const entry = failedSignIns.get(visitor(req)) || { count: 0, until: 0 };
  failedSignIns.set(visitor(req), { count: entry.count + 1, until: now + signInWindowMs });
}

function setSessionCookie(res, userId = null, shouldClear = false) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  if (shouldClear) {
    res.setHeader("Set-Cookie", `space_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
    return;
  }
  const payload = Buffer.from(JSON.stringify({ expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000, userId })).toString("base64url");
  const signature = sessionSignature(payload);
  res.setHeader("Set-Cookie", `space_session=${payload}.${signature}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`);
}

function ensureSharedMode(res) {
  if (misconfigured) {
    json(res, 503, { error: "Set both APP_ACCESS_CODE and SESSION_SECRET to enable shared mode." });
    return false;
  }
  if (!sharedMode) {
    json(res, 404, { error: "Shared mode is not enabled." });
    return false;
  }
  return true;
}

function ensureAuthenticated(req, res) {
  if (!ensureSharedMode(res)) return false;
  if (!hasValidSession(req)) {
    json(res, 401, { error: "Sign in to continue." });
    return false;
  }
  return true;
}

function ensureAuthenticatedUser(req, res) {
  if (!ensureSharedMode(res)) return null;
  const userId = getSessionUser(req);
  if (!userId) {
    json(res, 401, { error: "Sign in to continue." });
    return null;
  }
  return userId;
}

function verifyMetaSignature(rawBody, signatureHeader) {
  if (!process.env.WHATSAPP_APP_SECRET || !signatureHeader?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", process.env.WHATSAPP_APP_SECRET).update(rawBody).digest();
  const providedHex = signatureHeader.slice("sha256=".length);
  if (!/^[a-f\d]{64}$/i.test(providedHex)) return false;
  const provided = Buffer.from(providedHex, "hex");
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function normalizePhone(phone) {
  return String(phone || "").replace(/\D/g, "");
}

function validDateOnly(value) {
  if (value === null || value === undefined || value === "") return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function nextDueDate(dateValue, recurrence) {
  const date = new Date(`${dateValue || new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  if (recurrence === "daily") date.setUTCDate(date.getUTCDate() + 1);
  if (recurrence === "weekdays") {
    do { date.setUTCDate(date.getUTCDate() + 1); } while ([0, 6].includes(date.getUTCDay()));
  }
  if (recurrence === "weekly") date.setUTCDate(date.getUTCDate() + 7);
  if (recurrence === "monthly") {
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 1);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));
  }
  return date.toISOString().slice(0, 10);
}

function isAccessCode(candidate) {
  const expected = Buffer.from(process.env.APP_ACCESS_CODE || "");
  const actual = Buffer.from(String(candidate || ""));
  return expected.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sameSecret(candidate, expected) {
  if (!candidate || !expected || String(expected).length < 32) return false;
  const left = Buffer.from(String(candidate));
  const right = Buffer.from(String(expected));
  return left.length === right.length && timingSafeEqual(left, right);
}

function escapeIcs(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function foldIcsLine(line) {
  const chunks = [];
  let current = "";
  for (const character of line) {
    if (Buffer.byteLength(current + character, "utf8") > 73) {
      chunks.push(current);
      current = ` ${character}`;
    } else current += character;
  }
  chunks.push(current);
  return chunks.join("\r\n");
}

function calendarContents(store) {
  const spaces = new Map(store.spaces.map((space) => [space.id, space.name]));
  const now = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const events = store.items.filter((item) => !item.done && item.dueDate).map((item) => {
    const description = `${spaces.get(item.spaceId) || "Space"} · ${item.type === "shopping" ? "Groceries" : "To-do"} · Priority ${item.priority || 4}`;
    const start = item.dueDate.replace(/-/g, "");
    const endDate = new Date(`${item.dueDate}T00:00:00.000Z`);
    endDate.setUTCDate(endDate.getUTCDate() + 1);
    const end = endDate.toISOString().slice(0, 10).replace(/-/g, "");
    const lines = [
      "BEGIN:VEVENT",
      `UID:${escapeIcs(item.id)}@spaces-list`,
      `DTSTAMP:${now}`,
      `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${escapeIcs(item.text)}`,
      `DESCRIPTION:${escapeIcs(description)}`,
      `CATEGORIES:${item.type === "shopping" ? "Groceries" : "To-do"}`,
    ];
    if (item.recurrence === "daily") lines.push("RRULE:FREQ=DAILY");
    if (item.recurrence === "weekdays") lines.push("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
    if (item.recurrence === "weekly") lines.push("RRULE:FREQ=WEEKLY");
    if (item.recurrence === "monthly") lines.push("RRULE:FREQ=MONTHLY");
    lines.push("END:VEVENT");
    return lines;
  });
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Spaced Out//Shared Lists//EN", "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH", "X-WR-CALNAME:Spaced Out", ...events.flat(), "END:VCALENDAR", "",
  ].map(foldIcsLine).join("\r\n");
}

function allowedPhoneNumbers() {
  return new Set((process.env.WHATSAPP_ALLOWED_NUMBERS || "").split(",").map(normalizePhone).filter(Boolean));
}

function spaceForPhone(phone) {
  const mapping = new Map((process.env.WHATSAPP_SPACE_BY_PHONE || "").split(",").map((pair) => {
    const [number, spaceId] = pair.split(":");
    return [normalizePhone(number), spaceId?.trim()];
  }).filter(([number, spaceId]) => number && spaceId));
  return mapping.get(normalizePhone(phone)) || process.env.WHATSAPP_DEFAULT_SPACE_ID || "home";
}

function telegramSpacesByChat() {
  return new Map((process.env.TELEGRAM_SPACE_BY_CHAT || "").split(",").map((pair) => {
    const [chatId, spaceId] = pair.split(":");
    return [String(chatId || "").trim(), spaceId?.trim()];
  }).filter(([chatId, spaceId]) => chatId && spaceId));
}

async function sendTelegramMessage(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 4000) }),
  });
  if (!response.ok) throw new Error(`Telegram send failed (${response.status}): ${(await response.text()).slice(0, 500)}`);
}

function notifyTelegramSpace(spaceId, text) {
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  for (const [chatId, mappedSpace] of telegramSpacesByChat()) {
    if (mappedSpace === spaceId) sendTelegramMessage(chatId, text).catch((error) => console.error("Telegram notification failed:", error.message));
  }
}

function runTelegramCommand(store, chatId, text) {
  const spaceId = telegramSpacesByChat().get(String(chatId));
  if (!spaceId) return "This chat is not connected yet. Ask the list owner to add your chat ID to TELEGRAM_SPACE_BY_CHAT.";
  const space = store.spaces.find((candidate) => candidate.id === spaceId);
  if (!space || (space.expiresAt && Date.parse(space.expiresAt) <= Date.now())) return "That space is no longer active. Ask the list owner to update TELEGRAM_SPACE_BY_CHAT.";
  const incomingCommand = String(text || "").trim();
  const command = /^\/start(?:@\w+)?$/i.test(incomingCommand) ? "help" : incomingCommand.replace(/^\/[a-z_]+(?:@\w+)?\s*/i, "");
  const lower = command.toLowerCase();
  const help = "Commands: todo · shop · add <task> · shop add <item> · done <number> · shop done <number> · help";
  if (["help", "/start", "hi", "hello"].includes(lower)) return `Spaced Out · ${space.name}\n${help}`;
  if (["todo", "todos", "list", "list todo"].includes(lower)) return listReply(store, spaceId, "todo");
  if (["shop", "grocery", "groceries", "list shop"].includes(lower)) return listReply(store, spaceId, "shopping");
  const type = /^(shop|shopping|grocery|groceries)\b/i.test(command) || /^buy\s/i.test(command) ? "shopping" : "todo";
  const addMatch = command.match(/^(?:(?:todo|shop|shopping|grocery|groceries)\s+)?add\s+(.+)$/i) || command.match(/^buy\s+(.+)$/i);
  if (addMatch) {
    const itemText = addMatch[1].trim().slice(0, 180);
    const item = { id: randomUUID(), spaceId, type, text: itemText, category: type === "shopping" ? "Other" : "From Telegram", dueDate: null, recurrence: "none", priority: 4, done: false, createdAt: new Date().toISOString() };
    store.items.push(item);
    return `Added to ${type === "shopping" ? "groceries" : "to-dos"}: ${itemText}`;
  }
  const doneMatch = command.match(/^(?:(?:todo|shop|shopping|grocery|groceries)\s+)?(?:done|check|complete)\s+#?(\d+)$/i);
  if (doneMatch) {
    const index = Number(doneMatch[1]) - 1;
    const selected = openItems(store, spaceId, type)[index];
    if (!selected) return `I couldn't find open item ${index + 1}. Send “todo” or “shop” to see the current numbers.`;
    selected.done = true;
    selected.completedAt = new Date().toISOString();
    return `Done: ${selected.text} ✓`;
  }
  return `I didn't recognize that command. ${help}`;
}

async function handleTelegramWebhook(req, res) {
  if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); res.end("Method not allowed"); return; }
  if (!sharedMode || misconfigured) { json(res, 503, { error: "Configure shared mode before enabling the Telegram bot." }); return; }
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!expected || !sameSecret(req.headers["x-telegram-bot-api-secret-token"], expected)) { res.writeHead(401); res.end("Invalid webhook secret"); return; }
  const payload = await readJsonBody(req);
  const message = payload.message;
  const chatId = message?.chat?.id;
  const text = message?.text;
  if (!chatId || !text) { json(res, 200, { ok: true, ignored: true }); return; }
  const response = await updateStore((store) => runTelegramCommand(store, chatId, text));
  json(res, 200, { ok: true });
  try { await sendTelegramMessage(chatId, response); } catch (error) { console.error("Telegram reply failed:", error.message); }
}

function openItems(store, spaceId, type) {
  return store.items.filter((item) => item.spaceId === spaceId && item.type === type && !item.done)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function listReply(store, spaceId, type) {
  const items = openItems(store, spaceId, type);
  const label = type === "shopping" ? "Groceries" : "To-dos";
  if (!items.length) return `${label}: all clear ✨`;
  return `${label}\n${items.slice(0, 20).map((item, index) => `${index + 1}. ${item.text}`).join("\n")}${items.length > 20 ? "\n…and more in the app" : ""}`;
}

function runWhatsAppCommand(store, phone, text) {
  if (!sharedMode) return "The shared list server is not configured yet. Ask the list owner to finish setup.";
  const spaceId = spaceForPhone(phone);
  const command = String(text || "").trim();
  const lower = command.toLowerCase();
  const help = "Try: todo · shop · add <task> · shop add <item> · done <number> · shop done <number> · help";
  const targetSpace = store.spaces.find((space) => space.id === spaceId);
  if (!targetSpace || (targetSpace.expiresAt && Date.parse(targetSpace.expiresAt) <= Date.now())) return `I couldn't find an active space for this number. Check WHATSAPP_SPACE_BY_PHONE.`;

  if (lower === "help" || lower === "hi" || lower === "hello") return help;
  if (lower === "todo" || lower === "todos" || lower === "list" || lower === "list todo") return listReply(store, spaceId, "todo");
  if (lower === "shop" || lower === "grocery" || lower === "groceries" || lower === "list shop") return listReply(store, spaceId, "shopping");

  const type = /^(shop|shopping|grocery|groceries)\b/i.test(command) || /^buy\s/i.test(command) ? "shopping" : "todo";
  const addMatch = command.match(/^(?:(?:todo|shop|shopping|grocery|groceries)\s+)?add\s+(.+)$/i)
    || command.match(/^buy\s+(.+)$/i);
  if (addMatch) {
    const itemText = addMatch[1].trim();
    if (!itemText) return "Tell me what to add. Example: shop add oat milk";
    store.items.push({ id: randomUUID(), spaceId, type, text: itemText.slice(0, 180), category: type === "shopping" ? "Other" : "From WhatsApp", done: false, createdAt: new Date().toISOString() });
    return `Added to ${type === "shopping" ? "groceries" : "to-dos"}: ${itemText}`;
  }

  const doneMatch = command.match(/^(?:(?:todo|shop|shopping|grocery|groceries)\s+)?(?:done|check|complete)\s+#?(\d+)$/i);
  if (doneMatch) {
    const index = Number(doneMatch[1]) - 1;
    const items = openItems(store, spaceId, type);
    const selected = items[index];
    if (!selected) return `I couldn't find open item ${index + 1}. Send “todo” or “shop” to see the current numbers.`;
    selected.done = true;
    selected.completedAt = new Date().toISOString();
    return `Done: ${selected.text} ✓`;
  }

  const removeMatch = command.match(/^(?:(?:todo|shop|shopping|grocery|groceries)\s+)?remove\s+#?(\d+)$/i);
  if (removeMatch) {
    const index = Number(removeMatch[1]) - 1;
    const items = openItems(store, spaceId, type);
    const selected = items[index];
    if (!selected) return `I couldn't find open item ${index + 1}. Send “todo” or “shop” to see the current numbers.`;
    store.items = store.items.filter((item) => item.id !== selected.id);
    return `Removed: ${selected.text}`;
  }

  return `I didn't recognize that command. ${help}`;
}

async function sendWhatsAppMessage(to, body) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    console.info("WhatsApp reply skipped: set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID.");
    return;
  }
  const version = process.env.WHATSAPP_API_VERSION || "v27.0";
  const response = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body } }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`WhatsApp send failed (${response.status}): ${detail.slice(0, 500)}`);
  }
}

async function handleWhatsAppWebhook(req, res, url) {
  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode === "subscribe" && token && token === process.env.WHATSAPP_VERIFY_TOKEN && challenge) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(challenge);
      return;
    }
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { allow: "GET, POST" });
    res.end("Method not allowed");
    return;
  }
  const rawBody = await readRawBody(req);
  if (!verifyMetaSignature(rawBody, req.headers["x-hub-signature-256"])) {
    res.writeHead(401);
    res.end("Invalid webhook signature");
    return;
  }
  let payload;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    res.writeHead(400);
    res.end("Invalid JSON");
    return;
  }
  const incoming = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      for (const message of change.value?.messages || []) {
        const phone = normalizePhone(message.from);
        const text = message.type === "text" ? message.text?.body : "";
        if (phone && text) incoming.push({ id: message.id || "", phone, text });
      }
    }
  }

  // Acknowledge promptly; Meta retries failed deliveries, so message IDs are deduplicated.
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ received: incoming.length }));

  for (const message of incoming) {
    if (!allowedPhoneNumbers().has(message.phone)) {
      console.info(`Ignored WhatsApp message from a number outside the allowlist (${message.phone.slice(-4)}).`);
      continue;
    }
    try {
      const result = await updateStore((store) => {
        if (message.id && store.processedMessageIds.includes(message.id)) return { duplicate: true };
        const reply = runWhatsAppCommand(store, message.phone, message.text);
        if (message.id) {
          store.processedMessageIds.push(message.id);
          store.processedMessageIds = store.processedMessageIds.slice(-1000);
        }
        return { reply };
      });
      if (result.duplicate) continue;
      await sendWhatsAppMessage(message.phone, result.reply);
    } catch (error) {
      console.error("WhatsApp message processing failed:", error.message);
    }
  }
}

async function apiRoute(req, res, url) {
  const pathname = url.pathname;

  // ── Health check (step 3) ──────────────────────────────────────────────────
  if (pathname === "/api/health" && req.method === "GET") {
    const dbOk = db ? await db.ping().then(() => true).catch(() => false) : null;
    const status = dbOk === false ? 503 : 200;
    json(res, status, {
      ok: status === 200,
      mode: misconfigured ? "misconfigured" : sharedMode ? "shared" : "demo",
      db: dbOk === null ? "json-file" : dbOk ? "ok" : "error",
      uptime: Math.floor((Date.now() - startedAt) / 1000),
    });
    return;
  }

  if (pathname === "/api/config" && req.method === "GET") {
    const userId = getSessionUser(req);
    json(res, 200, {
      mode: misconfigured ? "misconfigured" : sharedMode ? "shared" : "demo",
      whatsappConfigured: Boolean(process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_APP_SECRET && process.env.WHATSAPP_ALLOWED_NUMBERS),
      telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_WEBHOOK_SECRET && process.env.TELEGRAM_SPACE_BY_CHAT),
      semanticSearch: Boolean(db),
      calendarFeedEnabled: Boolean(sharedMode && !accountsEnabled && process.env.CALENDAR_FEED_TOKEN && process.env.CALENDAR_FEED_TOKEN.length >= 32),
      userAuth: accountsEnabled,
      userId: userId || null,
    });
    return;
  }

  // ── User auth (step 4) ────────────────────────────────────────────────────
  if (pathname === "/api/users/register" && req.method === "POST") {
    if (!db) return json(res, 501, { error: "User accounts require a database connection." });
    if (!accountsEnabled) return json(res, 403, { error: "Sign-up is off." });
    if (!ensureSharedMode(res) || signInBlocked(req, res)) return;
    const body = await readJsonBody(req);
    if (!isAccessCode(body.code)) {   // signing up takes the shared access code: nobody else's account gets in
      noteFailedSignIn(req);
      return json(res, 403, { error: "The access code is needed to sign up." });
    }
    const username = String(body.username || "").trim().slice(0, 40);
    const displayName = String(body.displayName || body.username || "").trim().slice(0, 60);
    const password = String(body.password || "");
    if (!username || !password) return json(res, 400, { error: "username and password are required." });
    if (password.length < 8) return json(res, 400, { error: "Password must be at least 8 characters." });
    try {
      const passwordHash = await hashPassword(password);
      const user = await inWriteQueue(() => db.createUser(username, displayName || username, passwordHash));
      setSessionCookie(res, user.id);
      json(res, 201, { user: { id: user.id, username: user.username, displayName: user.displayName } });
    } catch (error) {
      if (error.code === "23505") return json(res, 409, { error: "That username is already taken." });
      throw error;
    }
    return;
  }

  if (pathname === "/api/session" && req.method === "GET") {
    const userId = getSessionUser(req);
    let user = null;
    if (userId && db) user = await db.getUserById(userId);
    const signedIn = accountsEnabled ? Boolean(user) : Boolean(hasValidSession(req));
    if (sharedMode && signedIn) setSessionCookie(res, userId);   // opening the app keeps you signed in for another week
    json(res, 200, {
      mode: misconfigured ? "misconfigured" : sharedMode ? "shared" : "demo",
      authenticated: !sharedMode || signedIn,
      user: user ? { id: user.id, username: user.username, displayName: user.displayName } : null,
    });
    return;
  }
  if (pathname === "/api/session" && req.method === "POST") {
    if (!ensureSharedMode(res) || signInBlocked(req, res)) return;
    const body = await readJsonBody(req);

    // Per-user login (when db is available)
    if (accountsEnabled && body.username) {
      const username = String(body.username || "").trim();
      const password = String(body.password || "");
      if (!username || !password) return json(res, 400, { error: "username and password are required." });
      const user = await db.findUserByUsername(username);
      if (!user || !(await verifyPassword(password, user.passwordHash))) {
        noteFailedSignIn(req);
        json(res, 401, { error: "Incorrect username or password." });
        return;
      }
      setSessionCookie(res, user.id);
      json(res, 200, { authenticated: true, user: { id: user.id, username: user.username, displayName: user.displayName } });
      return;
    }

    if (accountsEnabled) return json(res, 403, { error: "Sign in with your name and password." });

    // Shared-code sign-in (only without accounts)
    if (!isAccessCode(body.code)) { noteFailedSignIn(req); json(res, 401, { error: "That access code didn't match." }); return; }
    setSessionCookie(res, null);
    json(res, 200, { authenticated: true, user: null });
    return;
  }
  if (pathname === "/api/session" && req.method === "DELETE") {
    setSessionCookie(res, null, true);
    json(res, 200, { authenticated: false });
    return;
  }

  // ── Space invites ─────────────────────────────────────────────────────────
  if (pathname.match(/^\/api\/spaces\/([\w-]+)\/invite$/) && req.method === "POST") {
    if (!db) return json(res, 501, { error: "Invites require a database connection." });
    const userId = ensureAuthenticatedUser(req, res);
    if (!userId) return;
    const spaceId = pathname.match(/^\/api\/spaces\/([\w-]+)\/invite$/)[1];
    if (!(await db.userCanAccessSpace(userId, spaceId))) return json(res, 403, { error: "You are not a member of this space." });
    const invite = await db.createSpaceInvite(spaceId, userId);
    const baseUrl = String(process.env.PUBLIC_APP_URL || `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host || "localhost"}`).replace(/\/$/, "");
    json(res, 201, { token: invite.token, url: `${baseUrl}/join/${invite.token}`, expiresAt: invite.expiresAt });
    return;
  }

  if (pathname.match(/^\/api\/invites\/([\w-]+)\/accept$/) && req.method === "POST") {
    if (!db) return json(res, 501, { error: "Invites require a database connection." });
    const userId = ensureAuthenticatedUser(req, res);
    if (!userId) return;
    const token = pathname.match(/^\/api\/invites\/([\w-]+)\/accept$/)[1];
    const space = await db.acceptSpaceInvite(token, userId);
    json(res, 200, { space });
    return;
  }

  // ── Space members ─────────────────────────────────────────────────────────
  if (pathname.match(/^\/api\/spaces\/([\w-]+)\/members$/) && req.method === "GET") {
    if (!db) return json(res, 501, { error: "Member lists require a database connection." });
    const userId = ensureAuthenticatedUser(req, res);
    if (!userId) return;
    const spaceId = pathname.match(/^\/api\/spaces\/([\w-]+)\/members$/)[1];
    if (!(await db.userCanAccessSpace(userId, spaceId))) return json(res, 403, { error: "Not a member of this space." });
    const members = await db.getSpaceMembers(spaceId);
    json(res, 200, { members });
    return;
  }

  if (pathname === "/api/whatsapp") {
    await handleWhatsAppWebhook(req, res, url);
    return;
  }
  if (pathname === "/api/telegram") {
    await handleTelegramWebhook(req, res);
    return;
  }

  if (pathname === "/api/calendar.ics" && req.method === "GET") {
    const isFeedRequest = sharedMode && !accountsEnabled && sameSecret(url.searchParams.get("token"), process.env.CALENDAR_FEED_TOKEN);
    if (!isFeedRequest && !ensureAuthenticated(req, res)) return;
    const store = await readStore();
    const calendarUserId = isFeedRequest ? null : getSessionUser(req);
    if (db && calendarUserId) {   // an account sees only its own spaces, here too
      const own = new Set((await db.getUserSpaces(calendarUserId)).map((space) => space.id));
      store.items = store.items.filter((item) => own.has(item.spaceId));
    }
    const headers = {
      "content-type": "text/calendar; charset=utf-8",
      "cache-control": "private, no-cache",
      "x-content-type-options": "nosniff",
    };
    if (!isFeedRequest || url.searchParams.get("download") === "1") headers["content-disposition"] = 'attachment; filename="spaced-out.ics"';
    res.writeHead(200, headers);
    res.end(calendarContents(store));
    return;
  }

  if (pathname.startsWith("/api/")) {
    if (!ensureAuthenticated(req, res)) return;
    const sessionUserId = getSessionUser(req);
    const ensureSpaceMember = async (spaceId) => {
      if (!db || !sessionUserId) return true;
      if (await db.userCanAccessSpace(sessionUserId, spaceId)) return true;
      json(res, 403, { error: "You are not a member of this space." });
      return false;
    };
    // Everything the app shows, in one request
    if (pathname === "/api/sync" && req.method === "GET") {
      const { spaces, items } = db && sessionUserId ? await db.getUserStore(sessionUserId) : await readStore();
      json(res, 200, { spaces, items });
      return;
    }
    if (pathname === "/api/spaces" && req.method === "GET") {
      // Per-user spaces when db is active, otherwise full store
      const userId = getSessionUser(req);
      if (db && userId) {
        const spaces = await db.getUserSpaces(userId);
        json(res, 200, { spaces });
      } else {
        const store = await readStore();
        json(res, 200, { spaces: store.spaces });
      }
      return;
    }
    if (pathname === "/api/spaces" && req.method === "POST") {
      const body = await readJsonBody(req);
      const name = String(body.name || "").trim().slice(0, 40);
      if (!name) return json(res, 400, { error: "A space name is required." });
      const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
      if (body.expiresAt && (Number.isNaN(expiresAt.valueOf()) || expiresAt.valueOf() <= Date.now())) return json(res, 400, { error: "expiresAt must be a future date." });
      const userId = getSessionUser(req);
      const visibility = ["public", "private"].includes(body.visibility) ? body.visibility : "private";
      if (db && userId) {
        const id = await inWriteQueue(() => db.createSpaceWithOwner(name, String(body.icon || "✦").slice(0, 4), String(body.color || "lilac").slice(0, 16), visibility, userId, expiresAt?.toISOString() || null));
        const space = (await db.getUserSpaces(userId)).find((candidate) => candidate.id === id);
        json(res, 201, { space });
      } else {
        const space = await updateStore((store) => {
          const created = { id: randomUUID(), name, icon: String(body.icon || "✦").slice(0, 4), color: String(body.color || "lilac").slice(0, 16), visibility, temporary: Boolean(expiresAt), ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}) };
          store.spaces.push(created);
          return created;
        });
        json(res, 201, { space });
      }
      return;
    }
    const spaceMatch = pathname.match(/^\/api\/spaces\/([\w-]+)$/);
    if (spaceMatch && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const newName = String(body.name || "").trim().slice(0, 40);
      if (body.restore !== true && !newName) return json(res, 400, { error: "Send a new name, or restore: true." });
      if (!(await ensureSpaceMember(spaceMatch[1]))) return;
      const space = await updateStore((store) => {
        const found = store.spaces.find((candidate) => candidate.id === spaceMatch[1]);
        if (!found) return null;
        if (newName) found.name = newName;
        if (body.restore === true) {
          found.temporary = false;
          delete found.expiresAt;
        }
        return found;
      });
      if (!space) return json(res, 404, { error: "Space not found." });
      json(res, 200, { space });
      return;
    }
    if (spaceMatch && req.method === "DELETE") {
      if (!db || !sessionUserId) return json(res, 403, { error: "Deleting a space needs an account." });
      const space = (await db.getUserSpaces(sessionUserId)).find((candidate) => candidate.id === spaceMatch[1]);
      if (!space) return json(res, 404, { error: "Space not found." });
      if (!space.canDelete) return json(res, 403, { error: "Only the person who made this space can delete it." });
      await inWriteQueue(() => db.deleteSpace(space.id));
      json(res, 200, { deleted: true });
      return;
    }
    if (pathname === "/api/calendar-feed" && req.method === "GET") {
      if (sessionUserId) return json(res, 403, { error: "The calendar link holds every space, so only the access code gets it." });
      const token = process.env.CALENDAR_FEED_TOKEN;
      if (!token || token.length < 32) return json(res, 409, { error: "Set CALENDAR_FEED_TOKEN to a random value of at least 32 characters to enable a calendar subscription link." });
      const baseUrl = String(process.env.PUBLIC_APP_URL || `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host || "localhost"}`).replace(/\/$/, "");
      json(res, 200, { url: `${baseUrl}/api/calendar.ics?token=${encodeURIComponent(token)}` });
      return;
    }
    if (pathname === "/api/items" && req.method === "GET") {
      const spaceId = url.searchParams.get("spaceId");
      if (!spaceId) return json(res, 400, { error: "spaceId is required." });
      if (!(await ensureSpaceMember(spaceId))) return;
      const store = await readStore();
      json(res, 200, { items: store.items.filter((item) => item.spaceId === spaceId) });
      return;
    }
    if (pathname === "/api/search" && req.method === "GET") {
      const query = (url.searchParams.get("q") || "").trim().slice(0, 180);
      if (!query) return json(res, 400, { error: "A search query is required." });
      const spaceId = url.searchParams.get("spaceId");
      if (db) {
        let searched = spaceId ? [spaceId] : null;
        if (sessionUserId) {
          const own = (await db.getUserSpaces(sessionUserId)).map((space) => space.id);
          searched = spaceId ? own.filter((id) => id === spaceId) : own;
        }
        const visible = await db.searchItems(query, searched);
        json(res, 200, { results: visible, semantic: true });
        return;
      }
      const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
      const store = await readStore();
      const results = store.items
        .filter((item) => (!spaceId || item.spaceId === spaceId) && tokens.every((token) => item.text.toLowerCase().includes(token)))
        .slice(0, 20);
      json(res, 200, { results, semantic: false });
      return;
    }
    if (pathname === "/api/items" && req.method === "POST") {
      const body = await readJsonBody(req);
      const text = String(body.text || "").trim().slice(0, 180);
      if (!text || !["todo", "shopping"].includes(body.type)) return json(res, 400, { error: "A valid item and list type are required." });
      if (!(await ensureSpaceMember(body.spaceId))) return;
      const dueDate = body.dueDate || null;
      const recurrence = ["daily", "weekdays", "weekly", "monthly"].includes(body.recurrence) ? body.recurrence : "none";
      const priority = [1, 2, 3, 4].includes(Number(body.priority)) ? Number(body.priority) : 4;
      if (!validDateOnly(dueDate)) return json(res, 400, { error: "dueDate must be a valid YYYY-MM-DD date." });
      const author = db && sessionUserId ? await db.getUserById(sessionUserId) : null;
      const item = await updateStore((store) => {
        if (!store.spaces.some((space) => space.id === body.spaceId)) throw Object.assign(new Error("Space not found."), { status: 404 });
        const id = randomUUID();
        const created = { id, spaceId: body.spaceId, type: body.type, text, category: String(body.category || "Other").slice(0, 32), done: false, dueDate, recurrence, priority, seriesId: recurrence === "none" ? null : id, createdAt: new Date().toISOString(), ...(author ? { createdBy: author.id, createdByName: author.displayName } : {}) };
        store.items.push(created);
        return created;
      });
      json(res, 201, { item });
      notifyTelegramSpace(item.spaceId, `Added ${item.type === "shopping" ? "grocery" : "task"}: ${item.text}`);
      return;
    }
    const itemMatch = pathname.match(/^\/api\/items\/([\w-]+)$/);
    if (itemMatch && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const itemId = itemMatch[1];
      if (body.done !== undefined && typeof body.done !== "boolean") return json(res, 400, { error: "done must be true or false." });
      if (body.dueDate !== undefined && !validDateOnly(body.dueDate)) return json(res, 400, { error: "dueDate must be a valid YYYY-MM-DD date." });
      // Verify membership before mutating
      if (db && sessionUserId) {
        const store = await readStore();
        const found = store.items.find((candidate) => candidate.id === itemId);
        if (found && !(await db.userCanAccessSpace(sessionUserId, found.spaceId))) return json(res, 403, { error: "You are not a member of this space." });
      }
      const itemResult = await updateStore((store) => {
        const found = store.items.find((candidate) => candidate.id === itemId);
        if (!found) return null;
        if (Object.hasOwn(body, "text")) {
          const text = String(body.text || "").trim().slice(0, 180);
          if (text) found.text = text;
        }
        if (Object.hasOwn(body, "dueDate")) found.dueDate = body.dueDate || null;
        if (Object.hasOwn(body, "recurrence")) found.recurrence = ["daily", "weekdays", "weekly", "monthly"].includes(body.recurrence) ? body.recurrence : "none";
        if (Object.hasOwn(body, "priority")) found.priority = [1, 2, 3, 4].includes(Number(body.priority)) ? Number(body.priority) : 4;
        if (Object.hasOwn(body, "done")) {
          const now = new Date().toISOString();
          if (body.done && !found.done) {
            found.done = true;
            found.completedAt = now;
            if (found.recurrence && found.recurrence !== "none") {
              const seriesId = found.seriesId || found.id;
              found.seriesId = seriesId;
              const nextDue = nextDueDate(found.dueDate, found.recurrence);
              const next = { ...found, id: randomUUID(), dueDate: nextDue, done: false, completedAt: undefined, sourceCompletionId: found.id, seriesId, createdAt: now };
              store.items.push(next);
              found._nextItemId = next.id;
            }
          } else if (!body.done && found.done) {
            found.done = false;
            delete found.completedAt;
            const successor = store.items.find((candidate) => candidate.sourceCompletionId === found.id && !candidate.done);
            if (successor) store.items = store.items.filter((candidate) => candidate.id !== successor.id);
          }
        }
        const result = { item: { ...found }, nextItem: null };
        if (found._nextItemId) {
          result.nextItem = store.items.find((candidate) => candidate.id === found._nextItemId) || null;
          delete found._nextItemId;
          delete result.item._nextItemId;
        }
        return result;
      });
      if (!itemResult) return json(res, 404, { error: "Item not found." });
      json(res, 200, itemResult);
      if (itemResult.item.done !== undefined) notifyTelegramSpace(itemResult.item.spaceId, itemResult.item.done ? `Completed: ${itemResult.item.text}` : `Updated: ${itemResult.item.text}`);
      return;
    }
    if (itemMatch && req.method === "DELETE") {
      if (db && sessionUserId) {
        const target = (await readStore()).items.find((item) => item.id === itemMatch[1]);
        if (target && !(await ensureSpaceMember(target.spaceId))) return;
      }
      const deletedItem = await updateStore((store) => {
        const found = store.items.find((item) => item.id === itemMatch[1]);
        if (!found) return null;
        const originalLength = store.items.length;
        store.items = store.items.filter((item) => item.id !== itemMatch[1]);
        return store.items.length !== originalLength ? found : null;
      });
      if (!deletedItem) return json(res, 404, { error: "Item not found." });
      json(res, 200, { deleted: true });
      notifyTelegramSpace(deletedItem.spaceId, `Removed: ${deletedItem.text}`);
      return;
    }
    json(res, 404, { error: "API route not found." });
    return;
  }

  await staticFile(req, res, pathname);
}

async function staticFile(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    res.end("Method not allowed");
    return;
  }
  const requestedPath = pathname === "/" || pathname.startsWith("/join/") ? "/index.html" : decodeURIComponent(pathname);
  const filename = path.resolve(publicDir, `.${requestedPath}`);
  if (!filename.startsWith(`${publicDir}${path.sep}`) && filename !== path.join(publicDir, "index.html")) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  try {
    const body = await readFile(filename);
    const contentTypes = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".png": "image/png" };
    res.writeHead(200, { "content-type": contentTypes[path.extname(filename)] || "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": "no-cache", "referrer-policy": "same-origin", "content-security-policy": "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch (error) {
    if (error.code === "ENOENT") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    throw error;
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) await apiRoute(req, res, url);
    else await staticFile(req, res, url.pathname);
  } catch (error) {
    if (res.headersSent) return;
    json(res, error.status || 500, { error: error.status ? error.message : "Something went wrong." });
    if (!error.status) console.error(error);
  }
});

const port = Number(process.env.PORT || 3000);
if (db) {
  try {
    await db.initDatabase(await readJsonStore());
    console.info("Shared storage is served by Postgres with pgvector semantic search.");
    // Seed initial accounts once: SEED_USERS="aviv:Aviv:password-one,dana:Dana:password-two"
    const seedSpec = String(process.env.SEED_USERS || "").trim();
    if (seedSpec) {
      const entries = seedSpec.split(",").map((part) => part.split(":")).filter((parts) => parts.length === 3 && parts[0] && parts[2]);
      if (entries.length) {
        const users = [];
        for (const [username, displayName, password] of entries) {
          users.push({ username, displayName: displayName || username, passwordHash: await hashPassword(password) });
        }
        const seeded = await db.seedInitialUsers(users);
        console.info(seeded ? `Seeded ${users.length} initial user account(s) from SEED_USERS.` : "Users already exist; SEED_USERS was ignored.");
      }
    }
  } catch (error) {
    console.error("Postgres setup failed:", error.message);
    process.exit(1);
  }
}
// HOST=127.0.0.1: only this machine (and the Cloudflare tunnel on it) can reach the app
server.listen(port, process.env.HOST || undefined, () => {
  console.info(`Spaced Out is running at http://localhost:${port}`);
  if (misconfigured) console.warn("Shared mode needs both APP_ACCESS_CODE and SESSION_SECRET.");
  if (!sharedMode) console.info("Demo mode is active. Add APP_ACCESS_CODE and SESSION_SECRET for shared server storage.");
});

