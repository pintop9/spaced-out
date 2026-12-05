const storageKey = "spaces-list-demo-v1";
const demoSeed = {
  spaces: [
    { id: "home", name: "Home", icon: "⌂", color: "mint" },
    { id: "weekend", name: "Weekend trip", icon: "✦", color: "peach" },
    { id: "work", name: "Work", icon: "▤", color: "lilac" },
  ],
  items: [
    { id: "task-1", spaceId: "home", type: "todo", text: "Plan dinners for the week", category: "Personal", done: false, createdAt: "2026-11-30T08:15:00.000Z" },
    { id: "task-2", spaceId: "home", type: "todo", text: "Water the plants", category: "Home", done: false, createdAt: "2026-11-30T08:30:00.000Z" },
    { id: "task-3", spaceId: "home", type: "todo", text: "Book a table for Friday", category: "Personal", done: true, createdAt: "2026-11-29T12:00:00.000Z" },
    { id: "shop-1", spaceId: "home", type: "shopping", text: "Cherry tomatoes", category: "Produce", done: false, createdAt: "2026-11-30T08:10:00.000Z" },
    { id: "shop-2", spaceId: "home", type: "shopping", text: "Oat milk", category: "Dairy & alternatives", done: false, createdAt: "2026-11-30T08:20:00.000Z" },
    { id: "shop-3", spaceId: "home", type: "shopping", text: "Dish soap", category: "Household", done: false, createdAt: "2026-11-30T08:25:00.000Z" },
    { id: "shop-4", spaceId: "weekend", type: "shopping", text: "Trail mix", category: "Snacks", done: false, createdAt: "2026-11-29T16:10:00.000Z" },
  ],
};

const state = { mode: "demo", spaces: [], items: [], activeSpaceId: "home", activeType: "todo", filter: "open", busy: false, toastTimer: null };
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

function activeSpace() { return state.spaces.find((space) => space.id === state.activeSpaceId) || state.spaces[0]; }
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

function safeCategory(category) {
  return ["Produce", "Dairy & alternatives", "Pantry", "Snacks", "Household", "Other"].includes(category) ? category : category || "Other";
}

function renderSpaces() {
  el("spaceCount").textContent = state.spaces.length;
  el("spaceNav").innerHTML = state.spaces.map((space) => {
    const count = state.items.filter((item) => item.spaceId === space.id && !item.done).length;
    return `<button class="space-button ${space.id === state.activeSpaceId ? "active" : ""}" data-space-id="${escapeHtml(space.id)}" data-color="${escapeHtml(space.color || "mint")}" type="button"><span class="space-icon">${escapeHtml(space.icon || "✦")}</span><span>${escapeHtml(space.name)}</span><span class="space-item-count">${count || ""}</span></button>`;
  }).join("");
}

function renderItems() {
  const items = currentItems().slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const visible = items.filter((item) => state.filter === "all" || (state.filter === "done" ? item.done : !item.done));
  itemList.innerHTML = visible.map((item) => `
    <article class="list-item ${item.done ? "done" : ""}" data-item-id="${escapeHtml(item.id)}">
      <button class="check-button" type="button" data-action="toggle" aria-label="${item.done ? "Mark as not done" : "Mark done"}" aria-pressed="${Boolean(item.done)}">✓</button>
      <div class="item-main"><span class="item-text">${escapeHtml(item.text)}</span></div>
      <div class="item-meta">${item.category ? `<span class="item-category" data-category="${escapeHtml(safeCategory(item.category))}">${escapeHtml(safeCategory(item.category))}</span>` : ""}<span class="item-time">${escapeHtml(formatRelative(item.createdAt))}</span><button class="remove-item" type="button" data-action="remove" aria-label="Remove ${escapeHtml(item.text)}">×</button></div>
    </article>`).join("");
  el("emptyState").classList.toggle("hidden", visible.length > 0);
  itemList.classList.toggle("hidden", visible.length === 0);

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

function render() {
  const space = activeSpace();
  if (!space) return;
  el("currentSpaceCrumb").textContent = space.name;
  el("summarySpaceName").textContent = space.name;
  el("summarySpaceCounts").textContent = `${state.items.filter((item) => item.spaceId === space.id && item.type === "todo" && !item.done).length} to-dos · ${state.items.filter((item) => item.spaceId === space.id && item.type === "shopping" && !item.done).length} groceries`;
  el("listTitle").textContent = state.activeType === "shopping" ? "Good things to pick up" : "A few things to do";
  el("listKicker").textContent = state.activeType === "shopping" ? "YOUR GROCERY LIST, ALL IN ONE PLACE" : "YOUR DAY, GENTLY ORGANIZED";
  el("newItemText").placeholder = state.activeType === "shopping" ? "Add a grocery item…" : "Add a task…";
  el("categorySelect").classList.toggle("hidden", state.activeType !== "shopping");
  document.querySelectorAll(".list-tab").forEach((button) => {
    const active = button.dataset.type === state.activeType;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".filter-tab").forEach((button) => button.classList.toggle("active", button.dataset.filter === state.filter));
  renderSpaces();
  renderItems();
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
    el("whatsappStatus").textContent = config.whatsappConfigured ? "Webhook configured" : "Ready to connect";
    el("whatsappDot").classList.toggle("connected", config.whatsappConfigured);
    setScreen({ mode: state.mode, authenticated: state.mode !== "shared" });
    if (state.mode === "demo") {
      const saved = demoState();
      state.spaces = saved.spaces;
      state.items = saved.items;
      render();
    } else if (state.mode === "shared") {
      const session = await api("/api/session");
      setScreen({ mode: state.mode, authenticated: session.authenticated });
      if (session.authenticated) await loadSharedData();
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

async function addItem(text, category) {
  const item = { id: crypto.randomUUID(), spaceId: state.activeSpaceId, type: state.activeType, text, category: state.activeType === "shopping" ? category : "To-do", done: false, createdAt: new Date().toISOString() };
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
  } else item.done = !item.done;
  render();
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

async function addSpace(name, icon) {
  if (state.mode === "shared") {
    const response = await api("/api/spaces", { method: "POST", body: JSON.stringify({ name, icon }) });
    state.spaces.push(response.space);
    state.activeSpaceId = response.space.id;
  } else {
    const space = { id: crypto.randomUUID(), name, icon, color: "lilac" };
    state.spaces.push(space);
    state.activeSpaceId = space.id;
  }
  state.filter = "open";
  render();
  showToast(`Your “${name}” space is ready.`);
}

document.addEventListener("click", async (event) => {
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
  const action = event.target.closest("[data-action]");
  if (action) {
    const item = action.closest("[data-item-id]");
    try {
      if (action.dataset.action === "toggle") await toggleItem(item.dataset.itemId);
      if (action.dataset.action === "remove") await removeItem(item.dataset.itemId);
    } catch (error) { showToast(error.message); }
    return;
  }
  if (event.target.closest("#addSpaceButton")) {
    el("spaceDialog").showModal();
    el("spaceName").focus();
    return;
  }
  if (event.target.closest("[data-close-dialog]")) el("spaceDialog").close();
  if (event.target.closest("#clearDoneButton")) {
    try { await clearDone(); } catch (error) { showToast(error.message); }
  }
  if (event.target.closest(".sidebar-toggle")) el("appShell").querySelector(".sidebar").classList.toggle("mobile-open");
  if (event.target.closest("#signOutButton")) {
    try {
      await api("/api/session", { method: "DELETE" });
      setScreen({ mode: "shared", authenticated: false });
    } catch (error) { showToast(error.message); }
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
    await addItem(text, el("categorySelect").value);
    input.value = "";
    input.focus();
  } catch (error) { showToast(error.message); }
  finally { state.busy = false; }
});

el("spaceForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = el("spaceName").value.trim();
  if (!name) return;
  try {
    await addSpace(name, el("spaceIcon").value);
    el("spaceDialog").close();
    el("spaceForm").reset();
  } catch (error) { showToast(error.message); }
});

el("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  el("loginError").textContent = "";
  try {
    await api("/api/session", { method: "POST", body: JSON.stringify({ code: el("accessCode").value }) });
    setScreen({ mode: "shared", authenticated: true });
    await loadSharedData();
  } catch (error) { el("loginError").textContent = error.message; }
});

el("moreButton").addEventListener("click", () => showToast("Tip: use spaces to keep different parts of life tidy."));
boot();
