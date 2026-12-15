# Emil's Personal Website

This is my website that I use as a "business card" and portfolio

## Private health page

`/health` is an unlinked, password-protected page for managing Oura data and the
MCP server at `/mcp` that AI apps (such as Gemini) connect to. The backend is a
single Vercel function in `api/`.

Environment variables (set in Vercel; for local use put them in `.env.local`):

| Variable | Purpose |
|---|---|
| `HEALTH_ADMIN_PASSWORD` | Password for `/health` |
| `HEALTH_SECRET` | Long random string; signs sessions and encrypts stored Oura credentials |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis (added by the Vercel integration) |
| `PUBLIC_BASE_URL` | Production only: `https://www.pekkinen.com` |
| `HEALTH_DEV_MEMORY_STORE` | Local only: set to `1` to keep data in memory instead of Redis |

`npm run dev` serves the function too. `npm test` covers the backend.
