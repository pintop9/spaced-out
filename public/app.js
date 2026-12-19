const storageKey = "spaces-list-demo-v1";
function generateId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
}
function localDateISO(offset = 0) { const date = new Date(); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
const demoSeed = {
  spaces: [
    { id: "home", name: "Home", icon: "⌂", color: "mint" },
    { id: "weekend", name: "Weekend trip", icon: "✦", color: "peach" },
    { id: "work", name: "Work", icon: "▤", color: "lilac" },
  ],
  items: [
    { id: "task-1", spaceId: "home", type: "todo", text: "Plan dinners for the week", category: "Personal", dueDate: localDateISO(), priority: 2, recurrence: "none", done: false, createdAt: "2026-11-30T08:15:00.000Z" },
    { id: "task-2", spaceId: "home", type: "todo", text: "Water the plants", category: "Home", dueDate: localDateISO(1), priority: 4, recurrence: "weekly", done: false, createdAt: "2026-11-30T08:30:00.000Z" },
    { id: "task-3", spaceId: "home", type: "todo", text: "Book a table for Friday", category: "Personal", dueDate: localDateISO(-1), priority: 4, recurrence: "none", done: true, createdAt: "2026-11-29T12:00:00.000Z" },
    { id: "shop-1", spaceId: "home", type: "shopping", text: "Cherry tomatoes", category: "Produce", dueDate: localDateISO(), priority: 3, recurrence: "none", done: false, createdAt: "2026-11-30T08:10:00.000Z" },
    { id: "shop-2", spaceId: "home", type: "shopping", text: "Oat milk", category: "Dairy & alternatives", done: false, createdAt: "2026-11-30T08:20:00.000Z" },
    { id: "shop-3", spaceId: "home", type: "shopping", text: "Dish soap", category: "Household", done: false, createdAt: "2026-11-30T08:25:00.000Z" },
    { id: "shop-4", spaceId: "weekend", type: "shopping", text: "Trail mix", category: "Snacks", done: false, createdAt: "2026-11-29T16:10:00.000Z" },
  ],
};

const state = { mode: "demo", spaces: [], items: [], activeSpaceId: "home", activeType: "todo", activeView: "list", calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1), filter: "open", busy: false, toastTimer: null, calendarFeedEnabled: false, showArchivedTabs: false, semanticSearch: false, searchTimer: null, userAuth: false, currentUser: null };
const el = (id) => document.getElementById(id);
const itemList = el("itemList");
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

function demoState() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.spaces?.length && Array.isArray(saved.items)) return saved;
  } catch {}
  return structuredClone(demoSeed);
}

function saveDemo() {
  if (state.mode === "demo") localStorage.setItem(storageKey, JSON.stringify({ spaces: state.spaces, items: state.items }));
}

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) }, credentials: "same-origin" });
  let payload = {};
  try { payload = await response.json(); } catch {}
  if (!response.ok) throw new Error(payload.error || "Something went wrong. Please try again.");
  return payload;
}

function spaceHasExpired(space) { return Boolean(space.expiresAt && Date.now() >= new Date(space.expiresAt).getTime()); }
function activeSpace() {
  const current = state.spaces.find((space) => space.id === state.activeSpaceId);
  if (current && (!spaceHasExpired(current) || state.showArchivedTabs)) return current;
  return state.spaces.find((space) => !spaceHasExpired(space)) || state.spaces[0];
}
function currentItems(type = state.activeType) { return state.items.filter((item) => item.spaceId === state.activeSpaceId && item.type === type); }
function openItems(type = state.activeType) { return currentItems(type).filter((item) => !item.done); }

function showToast(message) {
  const toast = el("toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("visible"), 2400);
}

function formatRelative(dateValue) {
  if (!dateValue) return "";
  const date = new Date(dateValue);
  if (Number.isNaN(date.valueOf())) return "";
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

function formatDueDate(dateValue) {
  if (!dateValue) return "";
  const today = localDateISO();
  const tomorrow = localDateISO(1);
  if (dateValue < today) return `Overdue · ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(`${dateValue}T12:00:00`))}`;
  if (dateValue === today) return "Today";
  if (dateValue === tomorrow) return "Tomorrow";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(`${dateValue}T12:00:00`));
}

function nextOccurrence(dateValue, recurrence) {
  const date = new Date(`${dateValue || localDateISO()}T12:00:00`);
  if (recurrence === "daily") date.setDate(date.getDate() + 1);
  if (recurrence === "weekdays") { do { date.setDate(date.getDate() + 1); } while ([0, 6].includes(date.getDay())); }
  if (recurrence === "weekly") date.setDate(date.getDate() + 7);
  if (recurrence === "monthly") {
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() + 1);
    date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function applyTheme(theme) {
  const selected = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = selected;
  localStorage.setItem("spaces-theme", selected);
  const dark = selected === "dark";
  el("themeToggle").innerHTML = Icon(dark ? "sun" : "moon", 17);
  el("themeToggle").setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  el("themeToggle").title = dark ? "Switch to light mode" : "Switch to dark mode";
}

function safeCategory(category) {
  return ["Produce", "Dairy & alternatives", "Pantry", "Snacks", "Household", "Other"].includes(category) ? category : category || "Other";
}

function renderSpaces() {
  const currentTabs = state.spaces.filter((space) => !spaceHasExpired(space));
  const pastTabs = state.spaces.filter(spaceHasExpired);
  el("spaceCount").textContent = currentTabs.length;
  el("archivedTabsCount").textContent = pastTabs.length;
  el("archivedTabsButton").classList.toggle("hidden", pastTabs.length === 0);
  el("archivedTabsButton").setAttribute("aria-expanded", String(state.showArchivedTabs));
  el("archivedTabsLabel").textContent = state.showArchivedTabs ? "Hide past day tabs" : "Past day tabs";
  const visibleTabs = state.showArchivedTabs ? [...currentTabs, ...pastTabs] : currentTabs;
  el("spaceNav").innerHTML = visibleTabs.map((space) => {
    const expired = spaceHasExpired(space);
    const count = state.items.filter((item) => item.spaceId === space.id && !item.done).length;
    return `<div class="space-entry ${expired ? "past-day-entry" : ""}"><button class="space-button ${space.id === state.activeSpaceId ? "active" : ""}" data-space-id="${escapeHtml(space.id)}" data-color="${escapeHtml(space.color || "mint")}" type="button"><span class="space-icon">${escapeHtml(space.icon || "✦")}</span><span>${escapeHtml(space.name)}</span>${expired ? "<span class=\"past-day-label\">PAST</span>" : ""}<span class="space-item-count">${count || ""}</span></button>${expired ? `<button class="restore-space-button" data-restore-space-id="${escapeHtml(space.id)}" type="button">Restore</button>` : ""}</div>`;
  }).join("");
}

function renderItems() {
  const items = currentItems().slice().sort((a, b) => (a.dueDate || "9999-12-31").localeCompare(b.dueDate || "9999-12-31") || a.createdAt.localeCompare(b.createdAt));
  const visible = items.filter((item) => state.filter === "all" || (state.filter === "done" ? item.done : !item.done));
  itemList.innerHTML = visible.map((item) => `
    <article class="list-item ${item.done ? "done" : ""}" data-item-id="${escapeHtml(item.id)}">
      <button class="check-button" type="button" data-action="toggle" aria-label="${item.done ? "Mark as not done" : "Mark done"}" aria-pressed="${Boolean(item.done)}">${Icon("check", 14)}</button>
      <div class="item-main"><span class="item-text">${escapeHtml(item.text)}</span></div>
      <div class="item-meta"><span class="priority-mark" data-priority="${item.priority || 4}" title="Priority ${item.priority || 4}"></span>${item.dueDate ? `<span class="item-due ${item.dueDate < localDateISO() && !item.done ? "overdue" : item.dueDate === localDateISO() ? "today" : ""}">${Icon("clock", 11)} ${escapeHtml(formatDueDate(item.dueDate))}</span>` : ""}${item.recurrence && item.recurrence !== "none" ? `<span class="repeat-mark" title="Repeats ${escapeHtml(item.recurrence)}">${Icon("rotate-cw", 11)}</span>` : ""}${item.category ? `<span class="item-category" data-category="${escapeHtml(safeCategory(item.category))}">${escapeHtml(safeCategory(item.category))}</span>` : ""}<span class="item-time">${escapeHtml(formatRelative(item.createdAt))}</span><button class="edit-item" type="button" data-action="edit" aria-label="Edit ${escapeHtml(item.text)}">${Icon("pencil", 14)}</button><button class="remove-item" type="button" data-action="remove" aria-label="Remove ${escapeHtml(item.text)}">${Icon("x", 15)}</button></div>
    </article>`).join("");
  el("emptyState").classList.toggle("hidden", visible.length > 0 || state.activeView === "calendar");
  itemList.classList.toggle("hidden", visible.length === 0 || state.activeView === "calendar");

  const open = items.filter((item) => !item.done).length;
  const done = items.length - open;
  const percent = items.length ? Math.round(done / items.length * 100) : 0;
  el("todoCount").textContent = state.items.filter((item) => item.spaceId === state.activeSpaceId && item.type === "todo" && !item.done).length;
  el("shoppingCount").textContent = state.items.filter((item) => item.spaceId === state.activeSpaceId && item.type === "shopping" && !item.done).length;
  el("allCount").textContent = items.length;
  el("progressPercent").textContent = `${percent}%`;
  el("progressRing").style.background = `conic-gradient(#9eb7a0 ${percent * 3.6}deg,#e9ede7 ${percent * 3.6}deg 360deg)`;
  el("remainingLabel").textContent = `${open} ${open === 1 ? "item" : "items"} left`;
  el("clearDoneButton").classList.toggle("hidden", done === 0);
  el("clearDoneButton").dataset.count = done;
}

function renderCalendar() {
  const month = state.calendarMonth;
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  el("calendarMonthLabel").textContent = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(month);
  const firstDay = new Date(year, monthIndex, 1);
  const offset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(year, monthIndex, 1 - offset);
  const today = localDateISO();
  const events = currentItems().filter((item) => item.dueDate && (state.filter === "all" || (state.filter === "done" ? item.done : !item.done)));
  const days = [];
  for (let index = 0; index < 42; index++) {
    const date = new Date(gridStart);
    date.setDate(gridStart.getDate() + index);
    const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const dayEvents = events.filter((item) => item.dueDate === dateKey).slice(0, 2);
    const total = events.filter((item) => item.dueDate === dateKey).length;
    const classes = ["calendar-day", date.getMonth() !== monthIndex ? "outside-month" : "", dateKey === today ? "today" : ""].filter(Boolean).join(" ");
    days.push(`<div class="${classes}" data-date="${dateKey}" title="Add a task due ${dateKey}"><span class="calendar-date">${date.getDate()}</span>${dayEvents.map((item) => `<div class="calendar-event ${item.type === "shopping" ? "shopping" : ""} ${item.dueDate < today && !item.done ? "overdue" : ""}" data-calendar-item-id="${escapeHtml(item.id)}" title="${escapeHtml(item.text)}">${escapeHtml(item.text)}</div>`).join("")}${total > 2 ? `<div class="calendar-more">+${total - 2} more</div>` : ""}</div>`);
  }
  el("calendarGrid").innerHTML = days.join("");
}

function render() {
  const space = activeSpace();
  if (!space) return;
  state.activeSpaceId = space.id;
  el("currentSpaceCrumb").textContent = space.name;
  el("summarySpaceName").textContent = space.name;
  el("summarySpaceCounts").textContent = `${state.items.filter((item) => item.spaceId === space.id && item.type === "todo" && !item.done).length} to-dos · ${state.items.filter((item) => item.spaceId === space.id && item.type === "shopping" && !item.done).length} groceries`;
  el("listTitle").textContent = state.activeType === "shopping" ? "Good things to pick up" : "A few things to do";
  el("listKicker").textContent = state.activeType === "shopping" ? "YOUR GROCERY LIST, ALL IN ONE PLACE" : "YOUR DAY, GENTLY ORGANIZED";
  el("newItemText").placeholder = state.activeType === "shopping" ? "Add a grocery item…" : "Add a task…";
  el("categorySelect").classList.toggle("hidden", state.activeType !== "shopping");
  const calendarActive = state.activeView === "calendar";
  el("calendarView").classList.toggle("hidden", !calendarActive);
  el("listControls").classList.toggle("hidden", calendarActive);
  el("itemList").classList.toggle("hidden", calendarActive);
  if (calendarActive) el("emptyState").classList.add("hidden");
  document.querySelectorAll(".view-button").forEach((button) => button.classList.toggle("active", button.dataset.view === state.activeView));
  el("inviteButton")?.classList.toggle("hidden", !(state.mode === "shared" && state.userAuth));
  document.querySelectorAll(".list-tab").forEach((button) => {
    const active = button.dataset.type === state.activeType;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".filter-tab").forEach((button) => button.classList.toggle("active", button.dataset.filter === state.filter));
  renderSpaces();
  renderItems();
  if (calendarActive) renderCalendar();
  saveDemo();
}

async function loadSharedData() {
  const spacesResponse = await api("/api/spaces");
  state.spaces = spacesResponse.spaces || [];
  if (!state.spaces.some((space) => space.id === state.activeSpaceId)) state.activeSpaceId = state.spaces[0]?.id;
  const allItems = await Promise.all(state.spaces.map(async (space) => {
    const response = await api(`/api/items?spaceId=${encodeURIComponent(space.id)}`);
    return response.items || [];
  }));
  state.items = allItems.flat();
  render();
}

function setScreen({ authenticated, mode }) {
  el("loginScreen").classList.toggle("hidden", mode !== "shared" || authenticated);
  el("appShell").classList.toggle("hidden", mode === "shared" && !authenticated);
  el("signOutButton").classList.toggle("hidden", mode !== "shared");
  el("storageMode").textContent = mode === "shared" ? "Shared server" : "Private demo";
  if (state.currentUser?.displayName) el("storageMode").textContent = state.currentUser.displayName;
  const loginUsernameField = el("loginUsernameField");
  if (loginUsernameField) loginUsernameField.classList.toggle("hidden", !state.userAuth);
  if (state.userAuth) {
    const codeField = el("accessCode").closest("label") ? null : document.querySelector('.login-form label[for="accessCode"]');
    if (codeField) codeField.style.display = "none";
    el("accessCode").parentElement.classList.toggle("code-only", false);
  }
  if (mode === "misconfigured") {
    el("loginScreen").classList.remove("hidden");
    el("appShell").classList.add("hidden");
    el("loginError").textContent = "Server setup is incomplete. Set both APP_ACCESS_CODE and SESSION_SECRET.";
    el("accessCode").disabled = true;
  }
}

async function boot() {
  try {
    const config = await api("/api/config");
    state.mode = config.mode;
    state.calendarFeedEnabled = Boolean(config.calendarFeedEnabled);
    state.semanticSearch = Boolean(config.semanticSearch);
    state.userAuth = Boolean(config.userAuth);
    el("telegramStatus").textContent = config.telegramConfigured ? "Bot connected" : "Ready to connect";
    el("telegramDot").classList.toggle("connected", config.telegramConfigured);
    setScreen({ mode: state.mode, authenticated: state.mode !== "shared" });
    if (state.mode === "demo") {
      const saved = demoState();
      state.spaces = saved.spaces;
      state.items = saved.items;
      render();
    } else if (state.mode === "shared") {
      const session = await api("/api/session");
      state.currentUser = session.user || null;
      setScreen({ mode: state.mode, authenticated: session.authenticated });
      if (session.authenticated) await loadSharedData();
      if (session.authenticated) await maybeAcceptInviteFromUrl();
    } else {
      setScreen({ mode: state.mode, authenticated: false });
    }
    const today = new Date();
    el("dateLabel").textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(today).toUpperCase();
    el("todayLabel").textContent = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(today);
  } catch (error) {
    state.mode = "demo";
    const saved = demoState();
    state.spaces = saved.spaces;
    state.items = saved.items;
    setScreen({ mode: "demo", authenticated: true });
    render();
    showToast("Running in private demo mode. Start the server for shared lists.");
  }
}

async function maybeAcceptInviteFromUrl() {
  const match = location.pathname.match(/^\/join\/([\w-]+)$/);
  if (!match) return;
  try {
    const response = await api(`/api/invites/${encodeURIComponent(match[1])}/accept`, { method: "POST" });
    await loadSharedData();
    state.activeSpaceId = response.space?.id || state.activeSpaceId;
    render();
    history.replaceState(null, "", "/");
    showToast(`You joined “${response.space?.name || "the space"}”.`);
  } catch (error) { showToast(error.message); }
}

async function addItem(text, category, dueDate, recurrence, priority) {
  const id = generateId();
  const item = { id, seriesId: recurrence === "none" ? null : id, spaceId: state.activeSpaceId, type: state.activeType, text, category: state.activeType === "shopping" ? category : "To-do", dueDate: dueDate || null, recurrence, priority: Number(priority), done: false, createdAt: new Date().toISOString() };
  if (state.mode === "shared") {
    const response = await api("/api/items", { method: "POST", body: JSON.stringify(item) });
    state.items.push(response.item);
  } else state.items.push(item);
  render();
  showToast(state.activeType === "shopping" ? "Added to groceries." : "Added to your to-dos.");
}

async function toggleItem(id) {
  const item = state.items.find((candidate) => candidate.id === id);
  if (!item) return;
  if (state.mode === "shared") {
    const response = await api(`/api/items/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ done: !item.done }) });
    Object.assign(item, response.item);
    state.items = state.items.filter((candidate) => candidate.sourceCompletionId !== id);
    if (response.nextItem) state.items.push(response.nextItem);
  } else if (item.done) {
    item.done = false;
    delete item.completedAt;
    state.items = state.items.filter((candidate) => candidate.sourceCompletionId !== id);
  } else {
    item.done = true;
    item.completedAt = new Date().toISOString();
    if (item.recurrence && item.recurrence !== "none") state.items.push({ ...item, id: generateId(), dueDate: nextOccurrence(item.dueDate, item.recurrence), done: false, completedAt: undefined, sourceCompletionId: item.id, createdAt: new Date().toISOString() });
  }
  render();
}

function openEditDialog(itemId) {
  const item = state.items.find((candidate) => candidate.id === itemId);
  if (!item) return;
  el("editItemId").value = item.id;
  el("editText").value = item.text;
  el("editDueDate").value = item.dueDate || "";
  el("editRecurrence").value = item.recurrence || "none";
  el("editPriority").value = String(item.priority || 4);
  el("itemDialog").showModal();
}

async function saveItemEdits() {
  const id = el("editItemId").value;
  const item = state.items.find((candidate) => candidate.id === id);
  if (!item) return;
  const updates = { text: el("editText").value.trim(), dueDate: el("editDueDate").value || null, recurrence: el("editRecurrence").value, priority: Number(el("editPriority").value) };
  if (!updates.text) return;
  if (state.mode === "shared") {
    const response = await api(`/api/items/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(updates) });
    Object.assign(item, response.item);
  } else Object.assign(item, updates);
  el("itemDialog").close();
  render();
  showToast("Task details saved.");
}

async function removeItem(id) {
  if (state.mode === "shared") await api(`/api/items/${encodeURIComponent(id)}`, { method: "DELETE" });
  state.items = state.items.filter((item) => item.id !== id);
  render();
  showToast("Removed from the list.");
}

async function clearDone() {
  const completed = currentItems().filter((item) => item.done);
  if (!completed.length) return;
  if (state.mode === "shared") await Promise.all(completed.map((item) => api(`/api/items/${encodeURIComponent(item.id)}`, { method: "DELETE" })));
  const ids = new Set(completed.map((item) => item.id));
  state.items = state.items.filter((item) => !ids.has(item.id));
  render();
  showToast("Completed items cleared.");
}

async function addSpace(name, icon, lifetime) {
  let expiresAt = null;
  if (lifetime === "today") {
    const endOfDay = new Date();
    endOfDay.setHours(23, 59, 59, 999);
    expiresAt = endOfDay.toISOString();
  }
  if (state.mode === "shared") {
    const response = await api("/api/spaces", { method: "POST", body: JSON.stringify({ name, icon, expiresAt, visibility: el("spaceVisibility")?.value || "private" }) });
    state.spaces.push(response.space);
    state.activeSpaceId = response.space.id;
  } else {
    const space = { id: generateId(), name, icon, color: "lilac", temporary: Boolean(expiresAt), expiresAt };
    state.spaces.push(space);
    state.activeSpaceId = space.id;
  }
  state.filter = "open";
  render();
  showToast(lifetime === "today" ? `“${name}” is ready for today. You can restore it later.` : `Your “${name}” tab is ready.`);
}

async function restoreSpace(id) {
  const space = state.spaces.find((candidate) => candidate.id === id);
  if (!space) return;
  if (state.mode === "shared") await api(`/api/spaces/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ restore: true }) });
  delete space.expiresAt;
  space.temporary = false;
  state.activeSpaceId = space.id;
  state.showArchivedTabs = false;
  render();
  showToast(`“${space.name}” is back in your spaces.`);
}

async function openCalendarDialog() {
  el("feedLinkSection").classList.add("hidden");
  el("calendarFeedInfo").classList.remove("hidden");
  el("calendarFeedInfo").textContent = state.mode === "shared"
    ? "To subscribe, set CALENDAR_FEED_TOKEN to a private 32-character random value on the server. You can download a snapshot now."
    : "In demo mode, you can download a snapshot. Enable shared mode and set a private calendar token to subscribe from your calendar app.";
  if (state.mode === "shared" && state.calendarFeedEnabled) {
    try {
      const response = await api("/api/calendar-feed");
      el("calendarFeedUrl").value = response.url;
      el("calendarFeedInfo").classList.add("hidden");
      el("feedLinkSection").classList.remove("hidden");
    } catch (error) { showToast(error.message); }
  }
  el("calendarDialog").showModal();
}

function clientCalendarFile() {
  const escape = (value) => String(value || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const spaceNames = new Map(state.spaces.map((space) => [space.id, space.name]));
  const events = state.items.filter((item) => !item.done && item.dueDate).map((item) => {
    const start = item.dueDate.replace(/-/g, "");
    const endDate = new Date(`${item.dueDate}T12:00:00`);
    endDate.setDate(endDate.getDate() + 1);
    const end = `${endDate.getFullYear()}${String(endDate.getMonth() + 1).padStart(2, "0")}${String(endDate.getDate()).padStart(2, "0")}`;
    const rows = ["BEGIN:VEVENT", `UID:${escape(item.id)}@spaces-list`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`, `SUMMARY:${escape(item.text)}`, `DESCRIPTION:${escape(spaceNames.get(item.spaceId) || "Space")} · ${item.type === "shopping" ? "Groceries" : "To-do"}`];
    if (item.recurrence === "daily") rows.push("RRULE:FREQ=DAILY");
    if (item.recurrence === "weekdays") rows.push("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR");
    if (item.recurrence === "weekly") rows.push("RRULE:FREQ=WEEKLY");
    if (item.recurrence === "monthly") rows.push("RRULE:FREQ=MONTHLY");
    rows.push("END:VEVENT");
    return rows.join("\r\n");
  });
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Spaces//Shared Lists//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Spaces tasks", ...events, "END:VCALENDAR", ""].join("\r\n");
}

async function downloadCalendarFile() {
  let blob;
  if (state.mode === "shared") {
    const response = await fetch("/api/calendar.ics?download=1", { credentials: "same-origin" });
    if (!response.ok) throw new Error("Could not create the calendar file.");
    blob = await response.blob();
  } else blob = new Blob([clientCalendarFile()], { type: "text/calendar;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "spaces-tasks.ics";
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(link.href);
}

document.addEventListener("click", async (event) => {
  const restoreButton = event.target.closest("[data-restore-space-id]");
  if (restoreButton) {
    try { await restoreSpace(restoreButton.dataset.restoreSpaceId); } catch (error) { showToast(error.message); }
    return;
  }
  if (event.target.closest("#archivedTabsButton")) {
    state.showArchivedTabs = !state.showArchivedTabs;
    render();
    return;
  }
  const calendarItem = event.target.closest("[data-calendar-item-id]");
  if (calendarItem) { openEditDialog(calendarItem.dataset.calendarItemId); return; }
  const calendarDate = event.target.closest("[data-date]");
  if (calendarDate) {
    state.activeView = "list";
    el("newDueDate").value = calendarDate.dataset.date;
    render();
    el("newItemText").focus();
    return;
  }
  const spaceButton = event.target.closest("[data-space-id]");
  if (spaceButton) {
    state.activeSpaceId = spaceButton.dataset.spaceId;
    state.filter = "open";
    render();
    return;
  }
  const typeTab = event.target.closest("[data-type]");
  if (typeTab) {
    state.activeType = typeTab.dataset.type;
    state.filter = "open";
    render();
    return;
  }
  const filterTab = event.target.closest("[data-filter]");
  if (filterTab) {
    state.filter = filterTab.dataset.filter;
    renderItems();
    document.querySelectorAll(".filter-tab").forEach((button) => button.classList.toggle("active", button.dataset.filter === state.filter));
    return;
  }
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    state.activeView = viewButton.dataset.view;
    render();
    return;
  }
  const action = event.target.closest("[data-action]");
  if (action) {
    const item = action.closest("[data-item-id]");
    try {
      if (action.dataset.action === "toggle") await toggleItem(item.dataset.itemId);
      if (action.dataset.action === "remove") await removeItem(item.dataset.itemId);
      if (action.dataset.action === "edit") openEditDialog(item.dataset.itemId);
    } catch (error) { showToast(error.message); }
    return;
  }
  if (event.target.closest("#addSpaceButton")) {
    el("spaceDialog").showModal();
    el("spaceName").focus();
    return;
  }
  const closeDialog = event.target.closest("[data-close-dialog]");
  if (closeDialog) { closeDialog.closest("dialog").close(); return; }
  if (event.target.closest("#clearDoneButton")) {
    try { await clearDone(); } catch (error) { showToast(error.message); }
  }
  if (event.target.closest("#inviteButton")) {
    try {
      const response = await api(`/api/spaces/${encodeURIComponent(state.activeSpaceId)}/invite`, { method: "POST" });
      try {
        await navigator.clipboard.writeText(response.url);
        showToast(`Invite link copied — valid for 7 days.`);
      } catch {
        showToast(response.url);
      }
    } catch (error) { showToast(error.message); }
  }
  if (event.target.closest(".sidebar-toggle")) el("appShell").querySelector(".sidebar").classList.toggle("mobile-open");
  if (event.target.closest("#signOutButton")) {
    try {
      await api("/api/session", { method: "DELETE" });
      setScreen({ mode: "shared", authenticated: false });
    } catch (error) { showToast(error.message); }
  }
  if (event.target.closest("#themeToggle")) applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  if (event.target.closest("#calendarSyncButton")) await openCalendarDialog();
  if (event.target.closest("#previousMonth")) { state.calendarMonth.setMonth(state.calendarMonth.getMonth() - 1); renderCalendar(); }
  if (event.target.closest("#nextMonth")) { state.calendarMonth.setMonth(state.calendarMonth.getMonth() + 1); renderCalendar(); }
  if (event.target.closest("#copyFeedUrl")) {
    try { await navigator.clipboard.writeText(el("calendarFeedUrl").value); showToast("Calendar link copied."); }
    catch { el("calendarFeedUrl").select(); showToast("Select and copy the calendar link."); }
  }
  if (event.target.closest("#downloadCalendar")) {
    try { await downloadCalendarFile(); showToast("Calendar file downloaded."); }
    catch (error) { showToast(error.message); }
  }
});

el("addItemForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.busy) return;
  const input = el("newItemText");
  const text = input.value.trim();
  if (!text) return;
  state.busy = true;
  try {
    await addItem(text, el("categorySelect").value, el("newDueDate").value, el("newRecurrence").value, el("newPriority").value);
    input.value = "";
    el("newDueDate").value = "";
    el("newRecurrence").value = "none";
    el("newPriority").value = "4";
    input.focus();
  } catch (error) { showToast(error.message); }
  finally { state.busy = false; }
});

el("spaceForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = el("spaceName").value.trim();
  if (!name) return;
  try {
    await addSpace(name, el("spaceIcon").value, el("spaceLifetime").value);
    el("spaceDialog").close();
    el("spaceForm").reset();
  } catch (error) { showToast(error.message); }
});

el("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  el("loginError").textContent = "";
  try {
    const payload = state.userAuth && el("loginUsername").value.trim()
      ? { username: el("loginUsername").value.trim(), password: el("loginPassword").value }
      : { code: el("accessCode").value };
    const response = await api("/api/session", { method: "POST", body: JSON.stringify(payload) });
    state.currentUser = response.user || null;
    setScreen({ mode: "shared", authenticated: true });
    await loadSharedData();
    await maybeAcceptInviteFromUrl();
  } catch (error) { el("loginError").textContent = error.message; }
});

el("itemEditForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try { await saveItemEdits(); } catch (error) { showToast(error.message); }
});

el("moreButton").addEventListener("click", () => showToast("Tip: use spaces to keep different parts of life tidy."));

function renderSearchResults(results, semantic, query) {
  const container = el("searchResults");
  if (!results.length) {
    container.innerHTML = `<div class="search-empty">No matches for <em>${escapeHtml(query)}</em>.</div>`;
    container.classList.remove("hidden");
    return;
  }
  const spacesById = new Map(state.spaces.map((space) => [space.id, space]));
  container.innerHTML = results.map((item) => {
    const space = spacesById.get(item.spaceId);
    const spaceLabel = space ? `<span class="search-space-tag" data-color="${escapeHtml(space.color || "mint")}">${escapeHtml(space.icon || "✦")} ${escapeHtml(space.name)}</span>` : "";
    const scoreLabel = item.similarity !== undefined ? `<span class="search-score">${Math.round(item.similarity * 100)}%</span>` : "";
    return `<article class="search-result-item ${item.done ? "done" : ""}" data-item-id="${escapeHtml(item.id)}" data-space-id="${escapeHtml(item.spaceId)}">
      <button class="check-button" type="button" data-search-action="toggle" aria-label="${item.done ? "Mark as not done" : "Mark done"}" aria-pressed="${Boolean(item.done)}">✓</button>
      <span class="item-text">${escapeHtml(item.text)}</span>
      <span class="search-meta">${spaceLabel}${item.category ? `<span class="item-category" data-category="${escapeHtml(item.category)}">${escapeHtml(item.category)}</span>` : ""}${scoreLabel}</span>
    </article>`;
  }).join("");
  const badge = semantic ? `<div class="search-header">Semantic results for <em>${escapeHtml(query)}</em> <span class="semantic-badge">✦ AI search</span></div>` : `<div class="search-header">Results for <em>${escapeHtml(query)}</em></div>`;
  container.innerHTML = badge + container.innerHTML;
  container.classList.remove("hidden");
}

async function runSearch(query) {
  if (!query) {
    el("searchResults").classList.add("hidden");
    el("searchResults").innerHTML = "";
    el("searchClear").classList.add("hidden");
    return;
  }
  el("searchClear").classList.remove("hidden");
  if (state.mode === "demo") {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    const results = state.items.filter((item) => tokens.every((token) => item.text.toLowerCase().includes(token))).slice(0, 20);
    renderSearchResults(results, false, query);
    return;
  }
  try {
    const spaceId = el("searchText").dataset.scope === "space" ? state.activeSpaceId : "";
    const response = await api(`/api/search?q=${encodeURIComponent(query)}${spaceId ? `&spaceId=${encodeURIComponent(spaceId)}` : ""}`);
    renderSearchResults(response.results || [], Boolean(response.semantic), query);
  } catch (error) {
    showToast(error.message);
  }
}

el("searchText").addEventListener("input", (event) => {
  clearTimeout(state.searchTimer);
  const query = event.target.value.trim();
  if (!query) { el("searchResults").classList.add("hidden"); el("searchClear").classList.add("hidden"); return; }
  state.searchTimer = setTimeout(() => runSearch(query), 280);
});

el("searchClear").addEventListener("click", () => {
  el("searchText").value = "";
  el("searchResults").classList.add("hidden");
  el("searchResults").innerHTML = "";
  el("searchClear").classList.add("hidden");
  el("searchText").focus();
});

document.addEventListener("click", (event) => {
  const action = event.target.closest("[data-search-action]");
  if (action && action.dataset.searchAction === "toggle") {
    const article = action.closest("[data-item-id]");
    if (!article) return;
    const itemId = article.dataset.itemId;
    toggleItem(itemId).then(() => {
      const liveItem = state.items.find((item) => item.id === itemId);
      if (liveItem) {
        article.classList.toggle("done", liveItem.done);
        action.setAttribute("aria-pressed", String(liveItem.done));
      }
    }).catch((error) => showToast(error.message));
  }
});
applyTheme(localStorage.getItem("spaces-theme") || "light");
boot();
setInterval(() => {
  if (state.spaces.some((space) => space.expiresAt)) render();
}, 60_000);

