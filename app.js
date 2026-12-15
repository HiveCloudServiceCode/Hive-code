const $ = (id) => document.getElementById(id);
let mode = "login";
let currentUser = null;
let currentCompany = null;
let tasks = [];

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}

function setMode(nextMode) {
  mode = nextMode;
  const registering = mode === "register";
  $("authTitle").textContent = registering ? "Create your workspace" : "Welcome back";
  $("authDescription").textContent = registering ? "Set up your company's HIVE workspace." : "Sign in to your workspace.";
  $("companyField").classList.toggle("hidden", !registering);
  $("nameField").classList.toggle("hidden", !registering);
  $("company").required = registering;
  $("name").required = registering;
  $("password").autocomplete = registering ? "new-password" : "current-password";
  $("authSubmit").textContent = registering ? "Create workspace" : "Sign in";
  $("authSwitch").innerHTML = registering
    ? 'Already have an account? <button type="button" id="switchAuth">Sign in</button>'
    : 'New to HIVE? <button type="button" id="switchAuth">Create an account</button>';
  $("switchAuth").addEventListener("click", () => setMode(registering ? "login" : "register"));
  $("authMessage").textContent = "";
}

function showApp() {
  $("authScreen").classList.add("hidden");
  $("appScreen").classList.remove("hidden");
  $("userName").textContent = currentUser.name;
  $("avatar").textContent = (currentUser.name || "H").charAt(0).toUpperCase();
  $("sideCompany").textContent = currentCompany.name;
  $("teamCompany").textContent = currentCompany.name;
  $("teamOwner").textContent = currentUser.name;
  renderTasks();
}

function showAuth() {
  $("appScreen").classList.add("hidden");
  $("authScreen").classList.remove("hidden");
  setMode("login");
}

async function loadWorkspace() {
  const me = await api("/api/me");
  currentUser = me.user;
  currentCompany = me.company;
  const result = await api("/api/tasks");
  tasks = result.tasks;
  showApp();
}

$("authSwitch").addEventListener("click", () => setMode("register"));
$("authForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("authSubmit").disabled = true;
  $("authMessage").textContent = "";
  const body = {
    email: $("email").value.trim(),
    password: $("password").value
  };
  if (mode === "register") {
    body.company = $("company").value.trim();
    body.name = $("name").value.trim();
  }
  try {
    await api(`/api/auth/${mode === "register" ? "register" : "login"}`, {
      method: "POST",
      body: JSON.stringify(body)
    });
    await loadWorkspace();
  } catch (error) {
    $("authMessage").textContent = error.message;
  } finally {
    $("authSubmit").disabled = false;
  }
});

$("logoutButton").addEventListener("click", async () => {
  try { await api("/api/auth/logout", { method: "POST" }); } catch {}
  currentUser = null;
  currentCompany = null;
  tasks = [];
  showAuth();
});

$("taskForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = $("taskTitle").value.trim();
  const assignedTo = $("taskAssignee").value.trim();
  if (!title) return;
  try {
    const result = await api("/api/tasks", {
      method: "POST",
      body: JSON.stringify({ title, assignedTo })
    });
    tasks.unshift(result.task);
    $("taskTitle").value = "";
    $("taskAssignee").value = "";
    renderTasks();
    toast("Task added.");
  } catch (error) {
    toast(error.message);
  }
});

async function toggleTask(task) {
  try {
    const result = await api(`/api/tasks/${task.id}`, {
      method: "PATCH",
      body: JSON.stringify({ completed: !task.completed })
    });
    tasks = tasks.map(item => item.id === task.id ? { ...item, ...result.task } : item);
    renderTasks();
  } catch (error) { toast(error.message); }
}

async function deleteTask(task) {
  if (!confirm(`Delete "${task.title}"?`)) return;
  try {
    await api(`/api/tasks/${task.id}`, { method: "DELETE" });
    tasks = tasks.filter(item => item.id !== task.id);
    renderTasks();
    toast("Task deleted.");
  } catch (error) { toast(error.message); }
}

function makeTaskRow(task) {
  const row = document.createElement("div");
  row.className = "task-row";
  const info = document.createElement("div");
  const title = document.createElement("div");
  title.className = "task-title";
  title.textContent = task.title;
  const meta = document.createElement("div");
  meta.className = "task-meta";
  meta.textContent = `Assigned to: ${task.assignedTo || "Unassigned"}`;
  info.append(title, meta);

  const actions = document.createElement("div");
  actions.className = "task-actions";
  const status = document.createElement("button");
  status.className = `status-button ${task.completed ? "status-done" : "status-open"}`;
  status.textContent = task.completed ? "Completed" : "Mark done";
  status.addEventListener("click", () => toggleTask(task));
  const remove = document.createElement("button");
  remove.className = "delete-button";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Delete ${task.title}`);
  remove.addEventListener("click", () => deleteTask(task));
  actions.append(status, remove);
  row.append(info, actions);
  return row;
}

function renderTasks() {
  const completed = tasks.filter(task => task.completed).length;
  const total = tasks.length;
  $("totalCount").textContent = total;
  $("completedCount").textContent = completed;
  $("openCount").textContent = total - completed;
  $("completionRate").textContent = `${total ? Math.round(completed / total * 100) : 0}%`;

  for (const [id, list] of [["allTasks", tasks], ["recentTasks", tasks.slice(0, 5)]]) {
    const container = $(id);
    container.replaceChildren();
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No tasks yet. Add your first task to get started.";
      container.append(empty);
    } else {
      list.forEach(task => container.append(makeTaskRow(task)));
    }
  }
}

function navigate(page) {
  const pages = ["dashboard", "tasks", "team"];
  pages.forEach(name => $(`${name}Page`).classList.toggle("hidden", name !== page));
  document.querySelectorAll(".nav-link").forEach(button => button.classList.toggle("active", button.dataset.page === page));
  $("pageTitle").textContent = page.charAt(0).toUpperCase() + page.slice(1);
}
document.querySelectorAll(".nav-link").forEach(button => button.addEventListener("click", () => navigate(button.dataset.page)));
document.querySelectorAll("[data-go]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.go)));
$("newTaskShortcut").addEventListener("click", () => {
  navigate("tasks");
  $("taskTitle").focus();
});

(async function start() {
  setMode("login");
  try {
    await loadWorkspace();
  } catch {
    showAuth();
  }
})();
