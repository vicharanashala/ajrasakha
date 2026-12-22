# Local development setup (Windows)

This repository contains several independently configured services. The frontend and
review backend can run locally with Firebase emulators and mock API data. The AI
service and production data integrations need external API/database credentials.

## Prerequisites

- Node.js 20 or newer and pnpm (the checked-in package metadata specifies pnpm).
- Java 11 or newer for Firebase Auth and Storage emulators.
- Python 3.11+ and `uv` for the AI service.
- Docker Desktop with its Linux engine running for the optional database/services
  Compose stacks.

## Install dependencies

From the repository root:

```powershell
corepack pnpm --dir backend install --frozen-lockfile
corepack pnpm --dir frontend install --frozen-lockfile
```

In PowerShell, if script execution blocks `pnpm`, use `pnpm.cmd` instead.

## Firebase emulator + mock API

1. Keep any existing local `.env` files; do not overwrite them. For the mock API,
   the backend needs `NODE_ENV=development`, `PORT`/`APP_PORT` (the example uses
   `4000`), and `SKIP_DB_CONNECTION=true`. Add those values to `backend/.env` only
   if they are missing:

   ```dotenv
   NODE_ENV=development
   PORT=4000
   APP_PORT=4000
   APP_ORIGINS=http://localhost:5173,http://localhost:5174
   FRONTEND_URL=http://localhost:5173
   SKIP_DB_CONNECTION=true
   ```

2. `frontend/.env.local` is set up to override Firebase client values with the local
   emulator project. If you recreate it, use:

   ```dotenv
   VITE_FIREBASE_API_KEY=demo-api-key
   VITE_FIREBASE_AUTH_DOMAIN=demo-ajrasakha.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=demo-ajrasakha
   VITE_FIREBASE_STORAGE_BUCKET=demo-ajrasakha.appspot.com
   VITE_FIREBASE_MESSAGING_SENDER_ID=000000000000
   VITE_FIREBASE_APP_ID=1:000000000000:web:demo
   VITE_FIREBASE_AUTH_EMULATOR_URL=http://127.0.0.1:9099
   ```

3. Open three PowerShell terminals at the repository root and run:

   ```powershell
   corepack pnpm --dir backend emulators
   corepack pnpm --dir backend dev
   corepack pnpm --dir frontend dev
   ```

   The frontend is at `http://localhost:5173`; the API health check is at
   `http://localhost:4000/api/health`. Emulator accounts/data are local and are
   not connected to the Firebase project selected in `.firebaserc`.

`SKIP_DB_CONNECTION=true` enables the backend's existing development mock routes and
bypasses Firebase token verification. For real Firebase authentication and database
behavior, turn this off and supply the Firebase web config, a Firebase Admin service
account, and a MongoDB connection in the ignored local `.env` files.

## AI service

From `ai/`, create `.env` from `.env.example`, configure the model provider and
required MongoDB/MCP endpoints, then run:

```powershell
uv sync --all-groups
uv run langgraph dev --no-browser
```

The AI graph depends on model credentials and upstream specialist services; blank or
example credentials do not provide working AI responses.

## Docker-backed services

Start Docker Desktop first. The AI Postgres/Redis stack is in `ai/docker-compose.yml`;
additional MCP services are in `ai/docker-compose.mcp.yml`. The main backend uses
MongoDB; provide a reachable MongoDB URI in its `.env` (or use the mock API mode
above). Avoid using real production credentials for local development.
