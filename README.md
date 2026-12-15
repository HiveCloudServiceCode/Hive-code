# HIVE Operations

HIVE is a beginner-friendly full-stack SaaS starter project. It includes a web interface, a Node.js/Express API, and a PostgreSQL database.

## Included in this starter

- Company workspace registration
- Sign in and sign out
- Password hashing with bcrypt
- HTTP-only authentication cookie
- Company-separated task records
- Create, complete, and delete tasks
- Responsive dashboard
- Basic security headers and login rate limiting

## Requirements

- Node.js 20 or newer
- A PostgreSQL database
- Git and a GitHub account

## Run locally

1. Install Node.js from https://nodejs.org/
2. Install PostgreSQL locally, or create a development database with a trusted PostgreSQL provider.
3. In this folder, copy `.env.example` to `.env`.
4. Edit `.env` and set `DATABASE_URL`.
5. Replace `JWT_SECRET` with a long random secret (at least 32 characters).
6. In Terminal, from this project folder, run:

   ```bash
   npm install
   npm run dev
   ```

7. Open http://localhost:3000

The server creates the required database tables automatically on startup.

## GitHub

Create a new **private** GitHub repository for this project. In Terminal, from this folder:

```bash
git init
git add .
git commit -m "Create HIVE Operations starter"
git branch -M main
git remote add origin YOUR_GITHUB_REPOSITORY_URL
git push -u origin main
```

Do not commit `.env`. The `.gitignore` file excludes it. Never put passwords, API keys, or database connection strings in source code.

## Deploy

A simple first deployment is to host the Node.js app on Render and use a managed PostgreSQL database. This starter serves both the frontend and API from the same Node.js service, so you do not need a separate frontend host.

1. Push the project to GitHub.
2. Create a PostgreSQL database with your hosting provider.
3. Create a Node web service connected to the GitHub repository.
4. Build command: `npm install`
5. Start command: `npm start`
6. Add environment variables in the hosting dashboard:
   - `NODE_ENV` = `production`
   - `DATABASE_URL` = the provider's PostgreSQL connection string
   - `JWT_SECRET` = a newly generated long random secret
7. Deploy and open the URL provided by your host.

Keep database credentials and secrets in the hosting provider's environment-variable settings, not in GitHub.

## Important limitations before real customers

This is a learning MVP, not a finished production service. Before inviting real businesses, add and test email verification, password reset, CSRF protection, stronger session management, account roles and invitations, audit logs, database backups, monitoring, and a privacy policy/terms. Have a trusted adult help with hosting accounts, billing, and public launch. Never collect sensitive employee or customer information in this early prototype.

## API routes

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/auth/register` | Create a company and first user |
| POST | `/api/auth/login` | Sign in |
| POST | `/api/auth/logout` | Sign out |
| GET | `/api/me` | Current user and company |
| GET | `/api/tasks` | List company tasks |
| POST | `/api/tasks` | Create a task |
| PATCH | `/api/tasks/:id` | Mark a task complete/incomplete |
| DELETE | `/api/tasks/:id` | Delete a task |
| GET | `/api/health` | Health check |
