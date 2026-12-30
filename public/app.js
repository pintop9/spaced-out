const el = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const PLANETS = ["violet", "mint", "peach", "sky", "rose", "gold"];
const PRIORITY = { 1: "Critical", 2: "Urgent", 3: "High" };
const REPEAT = { daily: "Every day", weekdays: "Weekdays", weekly: "Every week", monthly: "Every month" };
const AISLES = ["Produce", "Dairy & alternatives", "Pantry", "Snacks", "Household", "Other"];
const REFRESH_MS = 15_000;

const state = {
  accounts: true, user: null, spaces: [], items: [], signedIn: false,
  spaceId: localStorage.getItem("spaced-out-space") || "home", type: "todo",
  calendar: false, month: null, day: null, showDone: false,
  signup: false, editing: null, changes: 0, pending: 0, planet: PLANETS[0], toastTimer: null,
};

// ── Dates ───────────────────────────────────────────────────────────────────
const pad = (number) => String(number).padStart(2, "0");
const dateKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
function dayFromToday(offset = 0) { const date = new Date(); date.setDate(date.getDate() + offset); return dateKey(date); }
function formatDay(key, long = false) {
  if (key === dayFromToday()) return "Today";
  if (key === dayFromToday(1)) return "Tomorrow";
  if (key === dayFromToday(-1)) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", long ? { weekday: "long", day: "numeric", month: "long" } : { weekday: "short", day: "numeric", month: "short" }).format(new Date(`${key}T12:00:00`));
}

// ── Server ──────────────────────────────────────────────────────────────────
async function api(path, options = {}) {
  const changing = Boolean(options.method);
  if (changing) { state.pending++; state.changes++; }
  try {
    let response;
    try {
      response = await fetch(path, { ...options, headers: options.body ? { "content-type": "application/json" } : {}, credentials: "same-origin" });
    } catch { throw new Error("No connection. Try again in a moment."); }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && state.signedIn) showLogin();
      throw new Error(payload.error || "Something went wrong. Please try again.");
    }
    return payload;
  } finally {
    if (changing) state.pending--;
  }
}
const send = (method, path, body) => api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

// Fetch everything again. An answer that crossed one of our own changes is thrown away: it may be older than the change.
async function refresh() {
  const before = state.changes;
  const { spaces, items } = await api("/api/sync");
  if (state.pending || before !== state.changes || !state.signedIn) return;
  if (JSON.stringify([spaces, items]) === JSON.stringify([state.spaces, state.items])) return;
  state.spaces = spaces;
  state.items = items;
  render();
}

// ── Small helpers ───────────────────────────────────────────────────────────
function toast(message) {
  el("toast").textContent = message;
  el("toast").classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el("toast").classList.remove("visible"), 2600);
}
const attempt = async (work) => { try { await work(); } catch (error) { toast(error.message); } };
const planetOf = (space) => (PLANETS.includes(space.color) ? space.color : space.color === "lilac" ? "sky" : "violet");
const isPast = (space) => Boolean(space.expiresAt && Date.now() >= Date.parse(space.expiresAt));
const isShared = (space) => space.visibility === "public" || (space.members || []).length > 1;
const currentSpace = () => state.spaces.find((space) => space.id === state.spaceId && !isPast(space)) || state.spaces.find((space) => !isPast(space));
const bySchedule = (a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.priority - b.priority || a.createdAt.localeCompare(b.createdAt);

// ── Drawing ─────────────────────────────────────────────────────────────────
function itemRow(item, { spaceName } = {}) {
  const today = dayFromToday();
  const meta = [];
  if (spaceName) meta.push(`<span dir="auto">${escapeHtml(spaceName)}</span>`);
  if (item.dueDate) meta.push(`<span class="${!item.done && item.dueDate < today ? "late" : item.dueDate === today ? "today" : ""}">${Icon("calendar", 13)}${escapeHtml(formatDay(item.dueDate))}</span>`);
  if (REPEAT[item.recurrence]) meta.push(`<span>${Icon("rotate-cw", 12)}${REPEAT[item.recurrence]}</span>`);
  if (PRIORITY[item.priority]) meta.push(`<span class="priority-${Number(item.priority)}">${Icon("flag", 12)}${PRIORITY[item.priority]}</span>`);
  if (item.createdByName && item.createdBy !== state.user?.id) meta.push(`<span class="by">from <bdi>${escapeHtml(item.createdByName)}</bdi></span>`);
  return `<article class="item ${item.done ? "done" : ""}" data-item="${escapeHtml(item.id)}">
    <button class="check" type="button" data-toggle aria-pressed="${Boolean(item.done)}" aria-label="${item.done ? "Not done" : "Done"}: ${escapeHtml(item.text)}"><i>${Icon("check", 15)}</i></button>
    <button class="item-body" type="button" data-edit><span class="item-text" dir="auto">${escapeHtml(item.text)}</span>${meta.length ? `<span class="meta">${meta.join("")}</span>` : ""}</button>
  </article>`;
}

function renderSpaces(active) {
  el("spaceNav").innerHTML = state.spaces.filter((space) => !isPast(space)).map((space) => {
    const open = state.items.filter((item) => item.spaceId === space.id && !item.done).length;
    return `<button class="space ${space.id === active.id ? "active" : ""}" type="button" data-space="${escapeHtml(space.id)}" ${space.id === active.id ? 'aria-current="true"' : ""}>
      <span class="planet ${planetOf(space)}">${open ? `<b>${open}</b>` : ""}</span>
      <span class="space-name"><span dir="auto">${escapeHtml(space.name)}</span><small>${Icon(isShared(space) ? "users" : "lock", 11)}${isShared(space) ? "Shared" : "Private"}</small></span></button>`;
  }).join("") + `<button id="addSpaceButton" class="space" type="button"><span class="planet new">${Icon("plus", 20)}</span><span class="space-name"><span>New space</span></span></button>`;
}

function subtitle(space) {
  if (!state.accounts) return "";
  if (!isShared(space)) return "Private: only you see this";
  const others = (space.members || []).filter((name) => name !== state.user?.displayName);
  return others.length ? `Shared: you and ${others.join(", ")}` : "Shared: nobody else has joined yet";
}

function renderCalendar(items) {
  const first = new Date(state.month.getFullYear(), state.month.getMonth(), 1);
  const cells = Math.ceil((first.getDay() + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7) * 7;
  el("calendarMonthLabel").textContent = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }).format(first);
  el("calendarGrid").innerHTML = Array.from({ length: cells }, (_, index) => {
    const date = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay() + index);
    const key = dateKey(date);
    const count = items.filter((item) => item.dueDate === key && !item.done).length;
    const classes = ["day", date.getMonth() === first.getMonth() ? "" : "outside", key === dayFromToday() ? "today" : "", key === state.day ? "selected" : ""].join(" ");
    return `<button type="button" class="${classes}" data-day="${key}" aria-label="${formatDay(key, true)}, ${count} open" aria-pressed="${key === state.day}">${date.getDate()}<span class="dots">${"<i></i>".repeat(Math.min(count, 3))}</span></button>`;
  }).join("");
}

function render() {
  const space = currentSpace();
  if (!space) return;
  state.spaceId = space.id;
  localStorage.setItem("spaced-out-space", space.id);
  renderSpaces(space);
  el("spaceTitle").textContent = space.name;
  el("spaceSubtitle").textContent = subtitle(space);

  const inSpace = state.items.filter((item) => item.spaceId === space.id);
  const openCount = (type) => inSpace.filter((item) => item.type === type && !item.done).length || "";
  el("todoCount").textContent = openCount("todo");
  el("shoppingCount").textContent = openCount("shopping");
  document.querySelectorAll("[data-type]").forEach((button) => {
    button.classList.toggle("active", button.dataset.type === state.type);
    button.setAttribute("aria-pressed", String(button.dataset.type === state.type));
  });
  const shopping = state.type === "shopping";
  el("addItemForm").classList.toggle("shopping", shopping);
  el("newItemText").placeholder = shopping ? "Add groceries" : "Add a to-do";
  el("calendarButton").classList.toggle("active", state.calendar);
  el("calendarButton").setAttribute("aria-pressed", String(state.calendar));
  el("calendarView").classList.toggle("hidden", !state.calendar);
  el("dayTitle").classList.toggle("hidden", !state.calendar);

  const items = inSpace.filter((item) => item.type === state.type).sort(bySchedule);
  if (state.calendar) {
    renderCalendar(items);
    el("dayTitle").textContent = formatDay(state.day, true);
  }
  const shown = state.calendar ? items.filter((item) => item.dueDate === state.day) : items;
  const open = shown.filter((item) => !item.done);
  const done = shown.filter((item) => item.done).sort((a, b) => (b.completedAt || "").localeCompare(a.completedAt || ""));

  if (shopping && !state.calendar) {
    const aisle = (item) => (AISLES.includes(item.category) ? item.category : "Other");
    el("itemList").innerHTML = AISLES.map((name) => {
      const group = open.filter((item) => aisle(item) === name);
      return group.length ? `<h2 class="group-title">${escapeHtml(name === "Dairy & alternatives" ? "Dairy" : name)}</h2>${group.map((item) => itemRow(item)).join("")}` : "";
    }).join("");
  } else el("itemList").innerHTML = open.map((item) => itemRow(item)).join("");

  el("emptyState").classList.toggle("hidden", open.length > 0);
  el("emptyTitle").textContent = state.calendar ? "Nothing on this day" : done.length ? "All clear" : "Lots of room here";
  el("emptyText").textContent = state.calendar ? "Anything you add now gets this date." : shopping ? "Add the first thing to buy above." : "Add the first to-do above.";
  el("doneSection").classList.toggle("hidden", !done.length);
  el("doneSection").classList.toggle("open", state.showDone);
  el("doneToggle").setAttribute("aria-expanded", String(state.showDone));
  el("doneLabel").textContent = `Done (${done.length})`;
  el("doneList").classList.toggle("hidden", !state.showDone);
  el("doneList").innerHTML = state.showDone ? done.map((item) => itemRow(item)).join("") : "";
  el("clearDoneButton").classList.toggle("hidden", state.calendar);
  renderChips();
  if (!el("searchPanel").classList.contains("hidden")) renderSearch();
}

function renderChips() {
  const fill = (chip, text, input, empty, label) => {
    el(chip).classList.toggle("set", Boolean(label));
    el(text).textContent = label || empty;
  };
  const due = el("newDueDate").value;
  fill("dueChip", "dueText", "newDueDate", "Due date", due && formatDay(due));
  fill("repeatChip", "repeatText", "newRecurrence", "Repeat", REPEAT[el("newRecurrence").value]);
  fill("priorityChip", "priorityText", "newPriority", "Priority", PRIORITY[el("newPriority").value]);
  const aisle = el("categorySelect");
  fill("categoryChip", "categoryText", "categorySelect", "Aisle", aisle.value !== "Other" && aisle.selectedOptions[0].textContent);
}

function renderSearch() {
  const words = el("searchText").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const names = new Map(state.spaces.map((space) => [space.id, space.name]));
  const found = words.length ? state.items.filter((item) => words.every((word) => item.text.toLowerCase().includes(word))).sort((a, b) => Number(a.done) - Number(b.done) || bySchedule(a, b)).slice(0, 50) : [];
  el("searchResults").innerHTML = found.map((item) => itemRow(item, { spaceName: names.get(item.spaceId) })).join("") || (words.length ? '<p class="hint">Nothing found.</p>' : "");
}

function showSearch(open) {
  el("searchPanel").classList.toggle("hidden", !open);
  el("spacePanel").classList.toggle("hidden", open);
  el("searchText").value = "";
  renderSearch();
  if (open) el("searchText").focus();
}

// ── Sign in ─────────────────────────────────────────────────────────────────
function showLogin() {
  state.signedIn = false;
  state.user = null;
  state.spaces = [];
  state.items = [];
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  el("appShell").classList.add("hidden");
  el("loginScreen").classList.remove("hidden");
  renderLogin();
}

function renderLogin() {
  const signup = state.accounts && state.signup;
  el("loginTabs").classList.toggle("hidden", !state.accounts);
  el("accountFields").classList.toggle("hidden", !state.accounts);
  el("codeField").classList.toggle("hidden", state.accounts && !signup);
  document.querySelectorAll("[data-login]").forEach((button) => {
    const active = (button.dataset.login === "signup") === signup;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  el("passwordLabel").textContent = signup ? "Choose a password (8 characters or more)" : "Password";
  el("loginPassword").autocomplete = signup ? "new-password" : "current-password";
  el("codeLabel").textContent = signup ? "The home’s access code" : "Access code";
  el("loginLead").textContent = signup ? "You get a private space of your own, plus the shared ones." : "Your lists, in their own orbit.";
  el("loginSubmit").textContent = signup ? "Create my account" : "Sign in";
  el("loginError").textContent = "";
}

async function enter(user) {
  state.user = user || null;
  state.signedIn = true;
  el("accountButton").textContent = [...(user?.displayName || "☺")][0].toUpperCase();
  await refresh();
  el("loginScreen").classList.add("hidden");
  el("appShell").classList.remove("hidden");
}

async function boot() {
  document.querySelectorAll("[data-icon]").forEach((node) => { node.innerHTML = Icon(node.dataset.icon, node.closest(".chip") ? 15 : 20); });
  el("calendarWeekdays").innerHTML = ["S", "M", "T", "W", "T", "F", "S"].map((day) => `<span>${day}</span>`).join("");
  el("planetPicker").innerHTML = PLANETS.map((name) => `<button type="button" class="planet ${name}" data-planet="${name}" aria-label="${name}" aria-pressed="false"></button>`).join("");
  try {
    const config = await api("/api/config");
    state.accounts = Boolean(config.userAuth);
    if (config.mode !== "shared") {
      showLogin();
      el("loginError").textContent = "The server needs APP_ACCESS_CODE and SESSION_SECRET before anyone can sign in.";
      el("loginSubmit").disabled = true;
      return;
    }
    const session = await api("/api/session");
    if (session.authenticated) await enter(session.user);
    else showLogin();
  } catch (error) {
    showLogin();
    el("loginError").textContent = error.message;
  }
}

el("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  el("loginError").textContent = "";
  el("loginSubmit").disabled = true;
  const username = el("loginName").value.trim();
  const password = el("loginPassword").value;
  const code = el("accessCode").value.trim();
  try {
    const { user } = !state.accounts ? await send("POST", "/api/session", { code })
      : state.signup ? await send("POST", "/api/users/register", { username, password, code })
        : await send("POST", "/api/session", { username, password });
    el("loginForm").reset();
    await enter(user);
  } catch (error) { el("loginError").textContent = error.message; }
  finally { el("loginSubmit").disabled = false; }
});

// ── Changes ─────────────────────────────────────────────────────────────────
async function toggleItem(id) {
  const item = state.items.find((candidate) => candidate.id === id);
  if (!item) return;
  const { item: saved, nextItem } = await send("PATCH", `/api/items/${encodeURIComponent(id)}`, { done: !item.done });
  state.items = state.items.filter((candidate) => candidate.id !== id && !(candidate.sourceCompletionId === id && !candidate.done));
  state.items.push(saved, ...(nextItem ? [nextItem] : []));
  render();
  if (nextItem) toast(`Done. Next one: ${formatDay(nextItem.dueDate)}`);
}

el("addItemForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = el("newItemText").value.trim();
  if (!text || state.adding) return;
  state.adding = true;
  const shopping = state.type === "shopping";
  attempt(async () => {
    const { item } = await send("POST", "/api/items", {
      spaceId: state.spaceId, type: state.type, text,
      category: shopping ? el("categorySelect").value : "To-do",
      dueDate: el("newDueDate").value || null,
      recurrence: shopping ? "none" : el("newRecurrence").value,
      priority: shopping ? 4 : Number(el("newPriority").value),
    });
    state.items.push(item);
    el("addItemForm").reset();
    if (state.calendar) el("newDueDate").value = state.day;
    render();
    el("newItemText").focus();
  }).finally(() => { state.adding = false; });
});

function openItem(id) {
  const item = state.items.find((candidate) => candidate.id === id);
  if (!item) return;
  state.editing = id;
  el("editText").value = item.text;
  el("editDueDate").value = item.dueDate || "";
  el("editRecurrence").value = item.recurrence || "none";
  el("editPriority").value = String(item.priority || 4);
  const added = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" }).format(new Date(item.createdAt));
  el("editInfo").textContent = item.createdByName ? `Added by ${item.createdBy === state.user?.id ? "you" : item.createdByName}, ${added}` : `Added ${added}`;
  el("itemDialog").showModal();
}

el("itemEditForm").addEventListener("submit", (event) => {
  event.preventDefault();
  attempt(async () => {
    const { item } = await send("PATCH", `/api/items/${encodeURIComponent(state.editing)}`, {
      text: el("editText").value.trim(), dueDate: el("editDueDate").value || null, recurrence: el("editRecurrence").value, priority: Number(el("editPriority").value),
    });
    state.items = state.items.map((candidate) => (candidate.id === item.id ? item : candidate));
    el("itemDialog").close();
    render();
  });
});

async function removeItems(ids) {
  await Promise.all(ids.map((id) => send("DELETE", `/api/items/${encodeURIComponent(id)}`)));
  state.items = state.items.filter((item) => !ids.includes(item.id));
  render();
}

function openNewSpace() {
  el("spaceForm").reset();
  pickPlanet(PLANETS[state.spaces.length % PLANETS.length]);
  el("spaceDialog").showModal();
}
function pickPlanet(name) {
  state.planet = name;
  document.querySelectorAll("[data-planet]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.planet === name)));
}

el("spaceForm").addEventListener("submit", (event) => {
  event.preventDefault();
  attempt(async () => {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const { space } = await send("POST", "/api/spaces", {
      name: el("spaceName").value.trim(), color: state.planet,
      visibility: el("spaceForm").elements.visibility.value,
      expiresAt: el("spaceToday").checked ? midnight.toISOString() : null,
    });
    state.spaces.push(space);
    state.spaceId = space.id;
    el("spaceDialog").close();
    render();
  });
});

function openSpaceMenu() {
  const space = currentSpace();
  el("renameText").value = space.name;
  el("spaceMenuInfo").textContent = subtitle(space);
  el("deleteSpace").classList.toggle("hidden", !space.canDelete);
  el("spaceMenu").showModal();
}

el("renameForm").addEventListener("submit", (event) => {
  event.preventDefault();
  attempt(async () => {
    const name = el("renameText").value.trim();
    await send("PATCH", `/api/spaces/${encodeURIComponent(state.spaceId)}`, { name });
    currentSpace().name = name;
    el("spaceMenu").close();
    render();
  });
});

async function deleteSpace() {
  const space = currentSpace();
  const count = state.items.filter((item) => item.spaceId === space.id).length;
  const who = isShared(space) ? " for everyone" : "";
  if (!confirm(`Delete “${space.name}”${who}${count ? ` with its ${count} ${count === 1 ? "item" : "items"}` : ""}? This can’t be undone.`)) return;
  await send("DELETE", `/api/spaces/${encodeURIComponent(space.id)}`);
  state.spaces = state.spaces.filter((candidate) => candidate.id !== space.id);
  state.items = state.items.filter((item) => item.spaceId !== space.id);
  el("spaceMenu").close();
  render();
}

function openAccount() {
  el("accountName").textContent = state.user?.displayName || "Signed in";
  const past = state.spaces.filter(isPast);
  el("pastSpaces").innerHTML = past.length ? `<h3 class="group-title">Spaces from past days</h3>${past.map((space) => `<div class="past"><span class="planet ${planetOf(space)}"></span><span dir="auto">${escapeHtml(space.name)}</span><button class="text-button" type="button" data-restore="${escapeHtml(space.id)}">Bring back</button></div>`).join("")}` : "";
  el("accountDialog").showModal();
}

async function restoreSpace(id) {
  await send("PATCH", `/api/spaces/${encodeURIComponent(id)}`, { restore: true });
  const space = state.spaces.find((candidate) => candidate.id === id);
  delete space.expiresAt;
  delete space.temporary;
  state.spaceId = id;
  el("accountDialog").close();
  render();
}

function setCalendar(on) {
  state.calendar = on;
  if (on) {
    state.day = dayFromToday();
    state.month = new Date();
  }
  el("newDueDate").value = on ? state.day : "";
  render();
}
function moveMonth(step) { state.month = new Date(state.month.getFullYear(), state.month.getMonth() + step, 1); render(); }

// ── Taps ────────────────────────────────────────────────────────────────────
const buttons = {
  searchButton: () => showSearch(el("searchPanel").classList.contains("hidden")),
  searchClose: () => showSearch(false),
  accountButton: openAccount,
  addSpaceButton: openNewSpace,
  spaceMenuButton: openSpaceMenu,
  deleteSpace: () => attempt(deleteSpace),
  deleteItem: () => attempt(async () => { await removeItems([state.editing]); el("itemDialog").close(); }),
  calendarButton: () => setCalendar(!state.calendar),
  previousMonth: () => moveMonth(-1),
  nextMonth: () => moveMonth(1),
  doneToggle: () => { state.showDone = !state.showDone; render(); },
  clearDoneButton: () => attempt(async () => {
    const ids = state.items.filter((item) => item.spaceId === state.spaceId && item.type === state.type && item.done).map((item) => item.id);
    if (confirm(`Remove ${ids.length} done ${ids.length === 1 ? "item" : "items"}?`)) await removeItems(ids);
  }),
  downloadCalendar: () => { location.href = "/api/calendar.ics?download=1"; },
  signOutButton: () => attempt(async () => { await send("DELETE", "/api/session"); showLogin(); }),
};

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) {
    if (event.target.matches("dialog.sheet")) event.target.close();   // a tap beside the sheet
    return;
  }
  const { dataset } = button;
  const itemId = button.closest("[data-item]")?.dataset.item;
  if (buttons[button.id]) buttons[button.id]();
  else if ("close" in dataset) button.closest("dialog").close();
  else if ("toggle" in dataset) attempt(() => toggleItem(itemId));
  else if ("edit" in dataset) openItem(itemId);
  else if (dataset.space) { state.spaceId = dataset.space; showSearch(false); render(); el("spaceNav").querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "center" }); }
  else if (dataset.type) { state.type = dataset.type; render(); }
  else if (dataset.day) {
    state.day = dataset.day;
    state.month = new Date(`${dataset.day}T12:00:00`);
    el("newDueDate").value = dataset.day;
    render();
  } else if (dataset.login) { state.signup = dataset.login === "signup"; renderLogin(); }
  else if (dataset.planet) pickPlanet(dataset.planet);
  else if (dataset.restore) attempt(() => restoreSpace(dataset.restore));
});

document.querySelectorAll(".chip input, .chip select").forEach((input) => input.addEventListener("change", renderChips));
// The whole chip opens the date picker (a computer's browser opens it only from the little icon otherwise)
el("newDueDate").addEventListener("click", (event) => { try { event.target.showPicker(); } catch {} });
el("searchText").addEventListener("input", renderSearch);

// ── Keeping up with the others ──────────────────────────────────────────────
const refreshQuietly = () => { if (state.signedIn && !document.hidden) refresh().catch(() => {}); };
setInterval(refreshQuietly, REFRESH_MS);
document.addEventListener("visibilitychange", refreshQuietly);
window.addEventListener("focus", refreshQuietly);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
boot();
