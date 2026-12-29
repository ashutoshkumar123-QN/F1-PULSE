# Git Branching Strategy & Workflow — F1 PULSE

F1 PULSE follows a structured `feature/* → develop → main` branching model so independent features can be developed and tested without destabilizing `main`.

## Branch Architecture

| Branch | Role | Base Branch |
|---|---|---|
| `main` | Stable production / submission branch | — |
| `develop` | Integration branch for validated features | `main` |
| `feature/frontend-ui` | Frontend visual improvements, responsive design, UI components | `develop` |
| `feature/backend-analytics` | FastAPI services, data processing, API improvements, backend tests | `develop` |
| `feature/offline-network-resilience` | Service Worker, IndexedDB, offline support, network monitoring, reconnection | `develop` |
| `feature/matplotlib-analytics` | Matplotlib integration, Python analytical charts, lap/driver plots, exports | `develop` |
| `feature/race-context-navigation` | Race-specific Weather, Tyre, and Strategy navigation & event context | `develop` |

Every branch retains the full repository (`backend/`, `frontend/`, `docs/`). Never force-push or rewrite history on `main` or `develop`.

## Standard Development Flow

1. **Sync `develop` before starting work:**
   ```powershell
   git checkout develop
   git pull --ff-only origin develop
   ```
2. **Switch to (or create) your feature branch:**
   ```powershell
   git checkout feature/frontend-ui
   ```
3. **Implement & test only that feature:**
   - Backend tests: `cd backend; .\venv\Scripts\python.exe -m pytest -v`
   - Frontend tests: `node --test frontend/tests/regression.test.mjs`
4. **Commit & push to `origin`:**
   ```powershell
   git add <files>
   git commit -m "feat(frontend): describe the change"
   git push -u origin feature/frontend-ui
   ```
5. **Open a Pull Request into `develop`** on GitHub, verify CI (`Backend Tests`), and merge into `develop`.
6. **Release to `main`:** Once `develop` is validated end-to-end, open a Pull Request from `develop` into `main`.

## Useful Commands

```powershell
# List all local and remote branches with tracking info
git branch -vv
git branch -a

# Fetch latest remote refs
git fetch origin

# Switch between feature branches
git checkout feature/backend-analytics
git checkout feature/race-context-navigation
```
