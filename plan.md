# ReleaseCheck plan

One step at a time. Each step is checked before the next one starts.

**Stack:** React + Vite + TypeScript, Express + GraphQL, PostgreSQL, Docker.
**Hosting:** Vercel (UI), Render (API), Neon (database).

## Phase 1: Working version

### Step 1: Project setup
- [x] Check Node, Docker and Git are installed
- [x] Create `backend/` and `frontend/` in one repository
- [x] Add `.gitignore` and `.env.example`

### Step 2: Database and GraphQL API
- [x] Create the `releases` table: id, name, date, additional info, completed steps
- [x] Define the 7 fixed steps in code
- [x] Compute status from the steps: planned, ongoing or done
- [x] Queries: list releases, get one release, list steps
- [x] Mutations: create, update additional info, check/uncheck a step, delete
- [x] Validate input (name and date are mandatory)

### Step 3: User interface
- [x] Releases list with status, View and Delete
- [x] New release form
- [x] Release page with checkboxes, additional info, Save and Delete
- [x] Loading, empty and error messages
- [x] Works on mobile and desktop

### Step 4: Docker and tests
- [x] `Dockerfile` and `docker-compose.yaml` to run the backend and database
- [x] Tests for the status rules
- [x] Tests for the API against a real database
- [x] Check the whole app in the browser

### Step 5: README and GitHub
- [x] Local setup instructions
- [x] API endpoints, database schema and design decisions
- [x] Push to GitHub
- [ ] Tag this version `v1-baseline` for later comparison

### Step 6: Deploy
- [x] Create the hosted database
- [x] Deploy the API and UI
- [x] Check the live link works end to end
