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
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const DATABASE_URL = process.env.DATABASE_URL;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("Set JWT_SECRET to a random string of at least 32 characters.");
  process.exit(1);
}
if (!DATABASE_URL) {
  console.error("Set DATABASE_URL to your PostgreSQL connection string.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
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
app.use(express.json({ limit: "20kb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait and try again." }
});

async function initializeDatabase() {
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

    CREATE TABLE IF NOT EXISTS tasks (
      id SERIAL PRIMARY KEY,
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      title VARCHAR(160) NOT NULL,
      assigned_to VARCHAR(80) NOT NULL DEFAULT 'Unassigned',
      completed BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS tasks_company_id_idx ON tasks(company_id);
    CREATE INDEX IF NOT EXISTS users_company_id_idx ON users(company_id);
  `);
}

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

app.get("/api/tasks", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, title, assigned_to AS "assignedTo", completed, created_at AS "createdAt"
       FROM tasks WHERE company_id = $1 ORDER BY created_at DESC`,
      [req.user.companyId]
    );
    res.json({ tasks: result.rows });
  } catch (error) {
    console.error("Task list error:", error.message);
    res.status(500).json({ error: "Could not load tasks." });
  }
});

app.post("/api/tasks", requireAuth, async (req, res) => {
  const { title, assignedTo } = req.body || {};
  if (typeof title !== "string" || !title.trim() || title.trim().length > 160) {
    return res.status(400).json({ error: "Task title must be 1–160 characters." });
  }
  const assignee = typeof assignedTo === "string" && assignedTo.trim()
    ? assignedTo.trim().slice(0, 80)
    : "Unassigned";
  try {
    const result = await pool.query(
      `INSERT INTO tasks(company_id, title, assigned_to)
       VALUES($1, $2, $3)
       RETURNING id, title, assigned_to AS "assignedTo", completed, created_at AS "createdAt"`,
      [req.user.companyId, title.trim(), assignee]
    );
    res.status(201).json({ task: result.rows[0] });
  } catch (error) {
    console.error("Task create error:", error.message);
    res.status(500).json({ error: "Could not create the task." });
  }
});

app.patch("/api/tasks/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || typeof req.body.completed !== "boolean") {
    return res.status(400).json({ error: "Invalid task update." });
  }
  try {
    const result = await pool.query(
      `UPDATE tasks SET completed = $1
       WHERE id = $2 AND company_id = $3
       RETURNING id, title, assigned_to AS "assignedTo", completed`,
      [req.body.completed, id, req.user.companyId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Task not found." });
    res.json({ task: result.rows[0] });
  } catch (error) {
    console.error("Task update error:", error.message);
    res.status(500).json({ error: "Could not update the task." });
  }
});

app.delete("/api/tasks/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Invalid task ID." });
  try {
    const result = await pool.query(
      "DELETE FROM tasks WHERE id = $1 AND company_id = $2",
      [id, req.user.companyId]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Task not found." });
    res.json({ ok: true });
  } catch (error) {
    console.error("Task delete error:", error.message);
    res.status(500).json({ error: "Could not delete the task." });
  }
});

app.get("/api/health", (req, res) => res.json({ status: "ok", app: "HIVE Operations" }));

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

initializeDatabase()
  .then(() => {
    app.listen(PORT, () => console.log(`HIVE Operations running on port ${PORT}`));
  })
  .catch(error => {
    console.error("Database initialization failed:", error.message);
    process.exit(1);
  });
