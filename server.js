require("dotenv").config();

const express = require("express");
const path = require("path");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;

const pool = new Pool({
  connectionString: DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 5000,
  ssl: process.env.NODE_ENV === "production"
    ? { rejectUnauthorized: false }
    : false
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:"]
    }
  }
}));
app.use(express.json({ limit: "700kb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait and try again." }
});

let databaseReady;

async function initializeDatabase() {
  if (!JWT_SECRET || JWT_SECRET.length < 32) {
    throw new Error("Set JWT_SECRET to a random string of at least 32 characters.");
  }
  if (!DATABASE_URL) {
    throw new Error("Set DATABASE_URL to your PostgreSQL connection string.");
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS companies (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name VARCHAR(80) NOT NULL,
      email VARCHAR(254) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS projects (
      id SERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(100) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS project_members (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role VARCHAR(10) NOT NULL CHECK (role IN ('read', 'write')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (project_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS project_files (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_id INTEGER,
      name VARCHAR(100) NOT NULL,
      type VARCHAR(10) NOT NULL CHECK (type IN ('file', 'folder')),
      content TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (id, project_id),
      FOREIGN KEY (parent_id, project_id)
        REFERENCES project_files(id, project_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS projects_owner_id_idx ON projects(owner_id);
    CREATE INDEX IF NOT EXISTS users_company_id_idx ON users(company_id);
    CREATE INDEX IF NOT EXISTS project_members_user_id_idx ON project_members(user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS project_files_sibling_name_idx
      ON project_files(project_id, COALESCE(parent_id, 0), LOWER(name));
  `);
}

function ensureDatabase(req, res, next) {
  if (!databaseReady) {
    databaseReady = initializeDatabase().catch(error => {
      databaseReady = null;
      throw error;
    });
  }
  databaseReady
    .then(() => next())
    .catch(error => {
      console.error("Database initialization failed:", error.message);
      res.status(503).json({ error: "Service unavailable. Please try again." });
    });
}

app.use(ensureDatabase);

function createToken(user) {
  return jwt.sign({
    userId: user.id,
    companyId: user.company_id,
    name: user.name,
    email: user.email
  }, JWT_SECRET, { expiresIn: "7d" });
}

function setAuthCookie(res, token) {
  res.cookie("hive_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function requireAuth(req, res, next) {
  const token = req.cookies.hive_session;
  if (!token) return res.status(401).json({ error: "Please sign in." });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.clearCookie("hive_session");
    return res.status(401).json({ error: "Your session expired. Please sign in again." });
  }
}

app.post("/api/auth/register", authLimiter, async (req, res) => {
  const { company, name, email, password } = req.body || {};
  if (![company, name, email, password].every(v => typeof v === "string" && v.trim())) {
    return res.status(400).json({ error: "Please complete every field." });
  }
  if (company.trim().length > 100 || name.trim().length > 80 ||
      email.trim().length > 254 || password.length < 10 || password.length > 200) {
    return res.status(400).json({ error: "Check the field lengths. Passwords must be at least 10 characters." });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query("SELECT id FROM users WHERE email = $1", [normalizedEmail]);
    if (existing.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "An account with that email already exists." });
    }

    const companyResult = await client.query(
      "INSERT INTO companies(name) VALUES($1) RETURNING id, name",
      [company.trim()]
    );
    const passwordHash = await bcrypt.hash(password, 12);
    const userResult = await client.query(
      "INSERT INTO users(company_id, name, email, password_hash) VALUES($1, $2, $3, $4) RETURNING id, company_id, name, email",
      [companyResult.rows[0].id, name.trim(), normalizedEmail, passwordHash]
    );
    await client.query("COMMIT");

    setAuthCookie(res, createToken(userResult.rows[0]));
    res.status(201).json({
      user: { name: userResult.rows[0].name, email: userResult.rows[0].email },
      company: companyResult.rows[0]
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Registration error:", error.message);
    res.status(500).json({ error: "Could not create the account. Please try again." });
  } finally {
    client.release();
  }
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Enter your email and password." });
  }
  try {
    const result = await pool.query(
      `SELECT users.id, users.company_id, users.name, users.email, users.password_hash
       FROM users WHERE users.email = $1`,
      [email.trim().toLowerCase()]
    );
    const user = result.rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }
    setAuthCookie(res, createToken(user));
    res.json({ user: { name: user.name, email: user.email } });
  } catch (error) {
    console.error("Login error:", error.message);
    res.status(500).json({ error: "Could not sign in. Please try again." });
  }
});

app.post("/api/auth/logout", (req, res) => {
  res.clearCookie("hive_session");
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, async (req, res) => {
  const result = await pool.query(
    "SELECT name FROM companies WHERE id = $1",
    [req.user.companyId]
  );
  res.json({
    user: { name: req.user.name, email: req.user.email },
    company: result.rows[0] || null
  });
});

async function getProjectAccess(projectId, userId) {
  const result = await pool.query(
    `SELECT p.owner_id AS "ownerId",
       CASE WHEN p.owner_id = $2 THEN 'owner' ELSE pm.role END AS role
     FROM projects p
     LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
     WHERE p.id = $1 AND (p.owner_id = $2 OR pm.user_id = $2)`,
    [projectId, userId]
  );
  return result.rows[0] || null;
}

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function validFileName(value) {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= 100 &&
    !/[\/\\\u0000-\u001f]/.test(value.trim()) &&
    value.trim() !== "." &&
    value.trim() !== "..";
}

function reportProjectError(res, error, message) {
  if (error.code === "23505") {
    return res.status(409).json({ error: "An item with that name already exists here." });
  }
  console.error(`${message}:`, error.message);
  return res.status(500).json({ error: message });
}

app.get("/api/projects", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.id, p.name, p.created_at AS "createdAt",
         CASE WHEN p.owner_id = $1 THEN 'owner' ELSE pm.role END AS role
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $1
       WHERE p.owner_id = $1 OR pm.user_id = $1
       ORDER BY p.updated_at DESC NULLS LAST, p.created_at DESC`,
      [req.user.userId]
    );
    res.json({ projects: result.rows });
  } catch (error) {
    console.error("Project list error:", error.message);
    res.status(500).json({ error: "Could not load projects." });
  }
});

app.post("/api/projects", requireAuth, async (req, res) => {
  const { name } = req.body || {};
  if (typeof name !== "string" || !name.trim() || name.trim().length > 100) {
    return res.status(400).json({ error: "Project name must be 1–100 characters." });
  }
  try {
    const result = await pool.query(
      `INSERT INTO projects(owner_id, name) VALUES($1, $2)
       RETURNING id, name, created_at AS "createdAt"`,
      [req.user.userId, name.trim()]
    );
    res.status(201).json({ project: { ...result.rows[0], role: "owner" } });
  } catch (error) {
    console.error("Project create error:", error.message);
    res.status(500).json({ error: "Could not create the project." });
  }
});

app.get("/api/projects/:id", requireAuth, async (req, res) => {
  const projectId = validId(req.params.id);
  if (!projectId) return res.status(400).json({ error: "Invalid project ID." });
  try {
    const access = await getProjectAccess(projectId, req.user.userId);
    if (!access) return res.status(404).json({ error: "Project not found." });
    const [projectResult, filesResult] = await Promise.all([
      pool.query("SELECT id, name FROM projects WHERE id = $1", [projectId]),
      pool.query(
        `SELECT id, parent_id AS "parentId", name, type, content,
           updated_at AS "updatedAt"
         FROM project_files WHERE project_id = $1 ORDER BY type, LOWER(name)`,
        [projectId]
      )
    ]);
    res.json({
      project: { ...projectResult.rows[0], role: access.role },
      files: filesResult.rows
    });
  } catch (error) {
    console.error("Project load error:", error.message);
    res.status(500).json({ error: "Could not load the project." });
  }
});

app.delete("/api/projects/:id", requireAuth, async (req, res) => {
  const projectId = validId(req.params.id);
  if (!projectId) return res.status(400).json({ error: "Invalid project ID." });
  try {
    const result = await pool.query(
      "DELETE FROM projects WHERE id = $1 AND owner_id = $2",
      [projectId, req.user.userId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Project not found." });
    res.json({ ok: true });
  } catch (error) {
    console.error("Project delete error:", error.message);
    res.status(500).json({ error: "Could not delete the project." });
  }
});

app.post("/api/projects/:id/files", requireAuth, async (req, res) => {
  const projectId = validId(req.params.id);
  const { name, type, parentId = null } = req.body || {};
  const parsedParentId = parentId === null ? null : validId(parentId);
  if (!projectId || !validFileName(name) ||
      !["file", "folder"].includes(type) ||
      (parentId !== null && !parsedParentId)) {
    return res.status(400).json({ error: "Invalid file or folder details." });
  }
  const content = req.body.content === undefined ? "" : req.body.content;
  if (type !== "file" && content !== "") {
    return res.status(400).json({ error: "Folders cannot contain file content." });
  }
  if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > 512 * 1024) {
    return res.status(413).json({ error: "Files must be 512 KB or smaller." });
  }
  try {
    const access = await getProjectAccess(projectId, req.user.userId);
    if (!access) return res.status(404).json({ error: "Project not found." });
    if (access.role === "read") return res.status(403).json({ error: "You have read-only access." });
    if (parsedParentId) {
      const parent = await pool.query(
        "SELECT id FROM project_files WHERE id = $1 AND project_id = $2 AND type = 'folder'",
        [parsedParentId, projectId]
      );
      if (!parent.rowCount) return res.status(400).json({ error: "Choose a folder in this project." });
    }
    const result = await pool.query(
      `INSERT INTO project_files(project_id, parent_id, name, type, content)
       VALUES($1, $2, $3, $4, $5)
       RETURNING id, parent_id AS "parentId", name, type, content,
         updated_at AS "updatedAt"`,
      [projectId, parsedParentId, name.trim(), type, type === "file" ? content : ""]
    );
    await pool.query("UPDATE projects SET updated_at = NOW() WHERE id = $1", [projectId]);
    res.status(201).json({ file: result.rows[0] });
  } catch (error) {
    return reportProjectError(res, error, "Could not create the file or folder.");
  }
});

app.patch("/api/projects/:projectId/files/:fileId", requireAuth, async (req, res) => {
  const projectId = validId(req.params.projectId);
  const fileId = validId(req.params.fileId);
  const { content } = req.body || {};
  if (!projectId || !fileId || typeof content !== "string") {
    return res.status(400).json({ error: "Invalid file update." });
  }
  if (Buffer.byteLength(content, "utf8") > 512 * 1024) {
    return res.status(413).json({ error: "Files must be 512 KB or smaller." });
  }
  try {
    const access = await getProjectAccess(projectId, req.user.userId);
    if (!access) return res.status(404).json({ error: "Project not found." });
    if (access.role === "read") return res.status(403).json({ error: "You have read-only access." });
    const result = await pool.query(
      `UPDATE project_files SET content = $1, updated_at = NOW()
       WHERE id = $2 AND project_id = $3 AND type = 'file'
       RETURNING id, content, updated_at AS "updatedAt"`,
      [content, fileId, projectId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "File not found." });
    await pool.query("UPDATE projects SET updated_at = NOW() WHERE id = $1", [projectId]);
    res.json({ file: result.rows[0] });
  } catch (error) {
    console.error("File update error:", error.message);
    res.status(500).json({ error: "Could not save the file." });
  }
});

app.delete("/api/projects/:projectId/files/:fileId", requireAuth, async (req, res) => {
  const projectId = validId(req.params.projectId);
  const fileId = validId(req.params.fileId);
  if (!projectId || !fileId) return res.status(400).json({ error: "Invalid file ID." });
  try {
    const access = await getProjectAccess(projectId, req.user.userId);
    if (!access) return res.status(404).json({ error: "Project not found." });
    if (access.role === "read") return res.status(403).json({ error: "You have read-only access." });
    const result = await pool.query(
      "DELETE FROM project_files WHERE id = $1 AND project_id = $2",
      [fileId, projectId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "File or folder not found." });
    await pool.query("UPDATE projects SET updated_at = NOW() WHERE id = $1", [projectId]);
    res.json({ ok: true });
  } catch (error) {
    console.error("File delete error:", error.message);
    res.status(500).json({ error: "Could not delete the file or folder." });
  }
});

app.get("/api/projects/:id/shares", requireAuth, async (req, res) => {
  const projectId = validId(req.params.id);
  if (!projectId) return res.status(400).json({ error: "Invalid project ID." });
  try {
    const project = await pool.query(
      "SELECT id FROM projects WHERE id = $1 AND owner_id = $2",
      [projectId, req.user.userId]
    );
    if (!project.rowCount) return res.status(404).json({ error: "Project not found." });
    const result = await pool.query(
      `SELECT u.email, u.name, pm.role, pm.created_at AS "sharedAt"
       FROM project_members pm JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1 ORDER BY u.email`,
      [projectId]
    );
    res.json({ shares: result.rows });
  } catch (error) {
    console.error("Project shares error:", error.message);
    res.status(500).json({ error: "Could not load project sharing." });
  }
});

app.post("/api/projects/:id/shares", requireAuth, async (req, res) => {
  const projectId = validId(req.params.id);
  const { email, role = "read" } = req.body || {};
  if (!projectId || typeof email !== "string" || !email.trim() ||
      !["read", "write"].includes(role)) {
    return res.status(400).json({ error: "Enter an account email and valid access level." });
  }
  try {
    const project = await pool.query(
      "SELECT id FROM projects WHERE id = $1 AND owner_id = $2",
      [projectId, req.user.userId]
    );
    if (!project.rowCount) return res.status(404).json({ error: "Project not found." });
    const member = await pool.query(
      "SELECT id, name, email FROM users WHERE email = $1",
      [email.trim().toLowerCase()]
    );
    if (!member.rowCount) return res.status(404).json({ error: "No registered account has that email." });
    if (member.rows[0].id === req.user.userId) {
      return res.status(400).json({ error: "You already own this project." });
    }
    await pool.query(
      `INSERT INTO project_members(project_id, user_id, role) VALUES($1, $2, $3)
       ON CONFLICT(project_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [projectId, member.rows[0].id, role]
    );
    res.status(201).json({
      share: { email: member.rows[0].email, name: member.rows[0].name, role }
    });
  } catch (error) {
    console.error("Project share error:", error.message);
    res.status(500).json({ error: "Could not share the project." });
  }
});

app.delete("/api/projects/:id/shares/:email", requireAuth, async (req, res) => {
  const projectId = validId(req.params.id);
  if (!projectId) return res.status(400).json({ error: "Invalid project ID." });
  try {
    const project = await pool.query(
      "SELECT id FROM projects WHERE id = $1 AND owner_id = $2",
      [projectId, req.user.userId]
    );
    if (!project.rowCount) return res.status(404).json({ error: "Project not found." });
    const result = await pool.query(
      `DELETE FROM project_members pm USING users u
       WHERE pm.project_id = $1 AND pm.user_id = u.id AND u.email = $2
       RETURNING pm.user_id`,
      [projectId, req.params.email.toLowerCase()]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Project share not found." });
    res.json({ ok: true });
  } catch (error) {
    console.error("Project share removal error:", error.message);
    res.status(500).json({ error: "Could not remove project access." });
  }
});

app.get("/api/health", (req, res) => res.json({ status: "ok", app: "HIVE Code" }));

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

if (require.main === module) {
  databaseReady = initializeDatabase()
    .then(() => {
      app.listen(PORT, () => console.log(`HIVE Code running on port ${PORT}`));
    })
    .catch(error => {
      console.error("Database initialization failed:", error.message);
      process.exit(1);
    });
}

module.exports = app;
