# HIVE Code

HIVE Code is a web app for keeping source-code projects and files in a PostgreSQL-backed workspace. Projects are private to their owner until they explicitly share them with another registered account.

## Features

- Account registration and sign-in
- Private projects with nested files and folders
- In-browser text editor with explicit save
- Optional project sharing with registered users as read-only or edit access
- Project/file access checks on the server
- Per-file size limit of 512 KB

Files are stored as text and are **not executed** by the service. This is an early MVP, not yet a production-ready code hosting platform: it has no Git support, live collaboration, syntax highlighting, backups, email verification, password reset, or billing.

## Run locally

Requirements: Node.js 20+ and PostgreSQL.

1. Copy `.env.example` to `.env`.
2. Set `DATABASE_URL` to a PostgreSQL database and replace `JWT_SECRET` with a random secret of at least 32 characters.
3. Install dependencies and start the app:

   ```bash
   npm install
   npm run dev
   ```

4. Open http://localhost:3000.

The server creates the required tables at startup. The database stores accounts, project metadata, membership, and file text. Do not commit `.env` or put production credentials in source control.

## Deploy to Vercel

The root `server.js` exports the Express app for Vercel Functions. Vercel serves files in `public/` from its CDN, with page security headers in `vercel.json`; project and code data stays in PostgreSQL, not on the function's temporary filesystem.

1. Push this folder to a private GitHub repository and import it at [vercel.com/new](https://vercel.com/new), or run `npx vercel@latest` from this folder and follow the prompts.
2. Create or connect a managed PostgreSQL database. A pooled connection string from a Vercel Marketplace provider such as Neon is recommended for serverless deployments.
3. In the Vercel project settings, add these environment variables for Production. Use a separate database for Preview deployments:
   - `DATABASE_URL`: the managed PostgreSQL connection string
   - `JWT_SECRET`: a newly generated random secret of at least 32 characters
4. Leave the build and output settings at their defaults; Vercel detects the Express app. `NODE_ENV` is set automatically for deployments.
5. Deploy from the Vercel dashboard, or run `npx vercel@latest --prod` after linking the project.
6. Confirm `https://YOUR_DEPLOYMENT_URL/api/health` returns `{"status":"ok","app":"HIVE Code"}`. Database tables are initialized on the first request.

Do not upload `.env` or paste secrets into source control. Configure database backups and monitoring before inviting users. The login rate limiter uses in-memory storage, so its counts are per function instance; use a shared rate-limit service or Vercel Firewall rules before relying on it for a high-traffic public launch.

## API routes

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/auth/register` | Create an account |
| POST | `/api/auth/login` | Sign in |
| POST | `/api/auth/logout` | Sign out |
| GET | `/api/me` | Current account |
| GET | `/api/projects` | List owned and shared projects |
| POST | `/api/projects` | Create a private project |
| GET | `/api/projects/:id` | Read a project and its files |
| DELETE | `/api/projects/:id` | Delete an owned project |
| POST | `/api/projects/:id/files` | Create a file or folder |
| PATCH | `/api/projects/:projectId/files/:fileId` | Save file text |
| DELETE | `/api/projects/:projectId/files/:fileId` | Delete a file or folder |
| GET | `/api/projects/:id/shares` | List project access (owner only) |
| POST | `/api/projects/:id/shares` | Grant or update access (owner only) |
| DELETE | `/api/projects/:id/shares/:email` | Revoke access (owner only) |
| GET | `/api/health` | Health check |
