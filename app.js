const $ = (id) => document.getElementById(id);
let mode = "login";
let currentUser = null;
let currentCompany = null;
let projects = [];
let currentProject = null;
let projectFiles = [];
let currentEntry = null;
let expandedFolders = new Set();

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
  toast.timer = setTimeout(() => el.classList.remove("show"), 2800);
}

function setMode(nextMode) {
  mode = nextMode;
  const registering = mode === "register";
  $("authTitle").textContent = registering ? "Create your account" : "Welcome back";
  $("authDescription").textContent = registering ? "Start saving your code privately." : "Sign in to your code workspace.";
  $("companyField").classList.toggle("hidden", !registering);
  $("nameField").classList.toggle("hidden", !registering);
  $("company").required = registering;
  $("name").required = registering;
  $("password").autocomplete = registering ? "new-password" : "current-password";
  $("authSubmit").textContent = registering ? "Create account" : "Sign in";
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
  $("sideCompany").textContent = currentCompany?.name || currentUser.email;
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
  showApp();
  await loadProjects();
}

async function loadProjects() {
  const result = await api("/api/projects");
  projects = result.projects;
  renderProjects();
}

function renderProjects() {
  const list = $("projectList");
  list.replaceChildren();
  if (!projects.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No projects yet. Create one to start saving code.";
    list.append(empty);
    return;
  }
  for (const project of projects) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `project-card${currentProject?.id === project.id ? " selected" : ""}`;
    const name = document.createElement("strong");
    name.textContent = project.name;
    const role = document.createElement("span");
    role.textContent = project.role === "owner" ? "Private · Owner" : `Shared · ${project.role === "write" ? "Can edit" : "Can view"}`;
    button.append(name, role);
    button.addEventListener("click", () => openProject(project.id));
    list.append(button);
  }
}

function hasUnsavedChanges() {
  return currentEntry?.type === "file" && $("codeEditor").value !== currentEntry.content;
}

async function openProject(projectId) {
  if (hasUnsavedChanges() && !confirm("Discard unsaved changes?")) return;
  try {
    const result = await api(`/api/projects/${projectId}`);
    currentProject = result.project;
    projectFiles = result.files;
    currentEntry = null;
    expandedFolders = new Set(projectFiles.filter(item => item.type === "folder").map(item => item.id));
    $("projectWorkspace").classList.remove("hidden");
    $("selectedProjectName").textContent = currentProject.name;
    $("projectAccess").textContent = currentProject.role === "owner"
      ? "Only you can access this project unless you share it."
      : currentProject.role === "write" ? "Shared with you · You can edit." : "Shared with you · Read-only access.";
    const isOwner = currentProject.role === "owner";
    const canEdit = currentProject.role !== "read";
    $("deleteProject").classList.toggle("hidden", !isOwner);
    $("sharePanel").classList.toggle("hidden", !isOwner);
    $("newEntryForm").querySelectorAll("input, select, button").forEach(control => { control.disabled = !canEdit; });
    updateEditor();
    renderFileTree();
    renderProjects();
    if (isOwner) await loadShares();
  } catch (error) {
    toast(error.message);
  }
}

function renderFileTree() {
  const tree = $("fileTree");
  tree.replaceChildren();
  const childrenByParent = new Map();
  for (const file of projectFiles) {
    const key = file.parentId ?? "root";
    if (!childrenByParent.has(key)) childrenByParent.set(key, []);
    childrenByParent.get(key).push(file);
  }

  function appendChildren(parentId, container) {
    for (const entry of childrenByParent.get(parentId ?? "root") || []) {
      const row = document.createElement("div");
      row.className = `file-tree-row${currentEntry?.id === entry.id ? " selected" : ""}`;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "file-tree-button";
      button.textContent = `${entry.type === "folder" ? (expandedFolders.has(entry.id) ? "▾ " : "▸ ") : "· "}${entry.name}`;
      button.title = entry.name;
      button.addEventListener("click", () => {
        if (entry.type === "folder") {
          if (expandedFolders.has(entry.id)) expandedFolders.delete(entry.id);
          else expandedFolders.add(entry.id);
          $("entryParent").value = String(entry.id);
        }
        currentEntry = entry;
        updateEditor();
        renderFileTree();
      });
      row.append(button);
      container.append(row);
      if (entry.type === "folder" && expandedFolders.has(entry.id)) {
        const children = document.createElement("div");
        children.className = "file-tree-children";
        appendChildren(entry.id, children);
        container.append(children);
      }
    }
  }
  appendChildren(null, tree);
  updateFolderOptions();
}

function updateFolderOptions() {
  const select = $("entryParent");
  const previous = select.value;
  select.replaceChildren(new Option("Project root", ""));
  function appendFolders(parentId, prefix) {
    for (const folder of projectFiles.filter(file =>
      file.type === "folder" && (file.parentId ?? null) === parentId
    )) {
      select.add(new Option(`${prefix}${folder.name}`, String(folder.id)));
      appendFolders(folder.id, `${prefix}${folder.name}/`);
    }
  }
  appendFolders(null, "");
  if ([...select.options].some(option => option.value === previous)) select.value = previous;
}

function updateEditor() {
  const isFile = currentEntry?.type === "file";
  const canEdit = currentProject?.role !== "read";
  $("activeFileName").textContent = currentEntry
    ? (currentEntry.type === "folder" ? `${currentEntry.name}/` : currentEntry.name)
    : "Select a file to view or edit";
  $("codeEditor").disabled = !isFile || !canEdit;
  $("codeEditor").value = isFile ? currentEntry.content : "";
  $("saveFile").disabled = !isFile || !canEdit;
  $("saveFile").textContent = "Save";
  $("deleteFile").classList.toggle("hidden", !currentEntry || !canEdit);
  $("editorStatus").textContent = currentEntry?.type === "folder"
    ? "Choose a file in this folder, or add an item here."
    : currentEntry ? "Files are stored as text and are never executed." : "";
}

async function loadShares() {
  const result = await api(`/api/projects/${currentProject.id}/shares`);
  const list = $("shareList");
  list.replaceChildren();
  if (!result.shares.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "This project is private. Share it with a registered account.";
    list.append(empty);
    return;
  }
  for (const share of result.shares) {
    const row = document.createElement("div");
    row.className = "share-row";
    const details = document.createElement("span");
    details.textContent = `${share.email} · ${share.role === "write" ? "Can edit" : "Can view"}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "text-button";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      try {
        await api(`/api/projects/${currentProject.id}/shares/${encodeURIComponent(share.email)}`, { method: "DELETE" });
        await loadShares();
        await loadProjects();
        toast("Project access removed.");
      } catch (error) {
        toast(error.message);
      }
    });
    row.append(details, remove);
    list.append(row);
  }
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
  projects = [];
  currentProject = null;
  projectFiles = [];
  currentEntry = null;
  showAuth();
});

$("newProjectForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("projectName").value.trim();
  if (!name) return;
  try {
    const result = await api("/api/projects", {
      method: "POST",
      body: JSON.stringify({ name })
    });
    $("projectName").value = "";
    await loadProjects();
    await openProject(result.project.id);
    toast("Project created.");
  } catch (error) {
    toast(error.message);
  }
});

$("newEntryForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentProject) return;
  try {
    const result = await api(`/api/projects/${currentProject.id}/files`, {
      method: "POST",
      body: JSON.stringify({
        name: $("entryName").value.trim(),
        type: $("entryType").value,
        parentId: $("entryParent").value || null
      })
    });
    projectFiles.push(result.file);
    if (result.file.type === "folder") expandedFolders.add(result.file.id);
    currentEntry = result.file;
    $("entryName").value = "";
    updateEditor();
    renderFileTree();
  } catch (error) {
    toast(error.message);
  }
});

$("codeEditor").addEventListener("input", () => {
  $("saveFile").disabled = $("codeEditor").value === currentEntry?.content;
  $("saveFile").textContent = $("saveFile").disabled ? "Saved" : "Save changes";
  $("editorStatus").textContent = $("saveFile").disabled ? "All changes saved." : "Unsaved changes.";
});

$("saveFile").addEventListener("click", async () => {
  if (!currentProject || !currentEntry || currentEntry.type !== "file") return;
  $("saveFile").disabled = true;
  try {
    const result = await api(`/api/projects/${currentProject.id}/files/${currentEntry.id}`, {
      method: "PATCH",
      body: JSON.stringify({ content: $("codeEditor").value })
    });
    currentEntry.content = result.file.content;
    currentEntry.updatedAt = result.file.updatedAt;
    $("saveFile").textContent = "Saved";
    $("editorStatus").textContent = "All changes saved.";
    toast("File saved.");
  } catch (error) {
    $("saveFile").disabled = false;
    toast(error.message);
  }
});

$("deleteFile").addEventListener("click", async () => {
  if (!currentProject || !currentEntry) return;
  const message = currentEntry.type === "folder"
    ? `Delete "${currentEntry.name}" and everything inside it?`
    : `Delete "${currentEntry.name}"?`;
  if (!confirm(message)) return;
  try {
    await api(`/api/projects/${currentProject.id}/files/${currentEntry.id}`, { method: "DELETE" });
    projectFiles = projectFiles.filter(file =>
      file.id !== currentEntry.id && !isDescendant(file, currentEntry.id)
    );
    currentEntry = null;
    updateEditor();
    renderFileTree();
    toast("Item deleted.");
  } catch (error) {
    toast(error.message);
  }
});

function isDescendant(file, ancestorId) {
  let parentId = file.parentId;
  while (parentId !== null) {
    if (parentId === ancestorId) return true;
    parentId = projectFiles.find(item => item.id === parentId)?.parentId ?? null;
  }
  return false;
}

$("deleteProject").addEventListener("click", async () => {
  if (!currentProject || !confirm(`Delete project "${currentProject.name}" and all its files?`)) return;
  try {
    await api(`/api/projects/${currentProject.id}`, { method: "DELETE" });
    currentProject = null;
    currentEntry = null;
    projectFiles = [];
    $("projectWorkspace").classList.add("hidden");
    await loadProjects();
    toast("Project deleted.");
  } catch (error) {
    toast(error.message);
  }
});

$("shareForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentProject) return;
  try {
    await api(`/api/projects/${currentProject.id}/shares`, {
      method: "POST",
      body: JSON.stringify({ email: $("shareEmail").value.trim(), role: $("shareRole").value })
    });
    $("shareEmail").value = "";
    await loadShares();
    await loadProjects();
    toast("Project access updated.");
  } catch (error) {
    toast(error.message);
  }
});

(async function start() {
  setMode("login");
  try {
    await loadWorkspace();
  } catch {
    showAuth();
  }
})();
