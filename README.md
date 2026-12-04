# VELORIX

Premium bilingual (English / Arabic RTL) community platform — servers, roles, permission-scoped
channels, realtime messaging, boosts, bots, moderation and a V-Coin economy.

## Stack

- **API** — Node 20+ / Express 5, `ws` for realtime, `sql.js` (SQLite compiled to WASM) for storage.
- **Client** — React 19 + Vite, built to `dist/` and served by the same Express process.
- **Server** — `server/index.js` listens on `process.env.PORT` (default 3000) on `0.0.0.0` and serves
  the built client, `/api/*` and the `/ws` realtime socket.

## Run locally

```bash
npm install
npm run build     # vite build --config client/vite.config.js
npm start         # node server/index.js  -> http://127.0.0.1:3000
npm test          # node --test tests/api.test.js
```

Environment variables:

| Name | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port the server binds to. |
| `VELORIX_DB` | `data/velorix.sqlite` | SQLite file path (`:memory:` for tests). |
| `VELORIX_DATA_DIR` | `data` | Directory for the database file and uploaded media. |

## API contract

All JSON. Authenticated routes expect `Authorization: Bearer <token>`.

### Health and metadata

`GET /api/health` → `200`

```json
{ "ok": true, "status": 200, "app": "VELORIX", "time": 1796410162039 }
```

The health payload contains `ok` (boolean), `status` (the mirrored HTTP status code, `200` when
healthy), `app` (string) and `time` (epoch ms). Probes may read either the HTTP status code or the
`status` field.

`GET /api/meta` → `200` — permission catalogue, bot marketplace, boost tiers and permission groups.

### Auth and profile

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/auth/register` | `{ username, email, displayName, password }` → `{ token, user }` |
| `POST` | `/api/auth/login` | `{ login, password }` → `{ token, user }` |
| `GET` | `/api/me` | Session payload; `401` without a valid token. |
| `PATCH` | `/api/me` | Display name, bio, avatar, language. |

### Servers

| Method | Path | Permission |
| --- | --- | --- |
| `POST` | `/api/servers` | — creates server + owner role + `general` channel |
| `POST` | `/api/servers/join` | — join by invite code |
| `GET` | `/api/servers/:id` | membership |
| `PATCH` | `/api/servers/:id` | `MANAGE_SERVER` |
| `DELETE` | `/api/servers/:id` | owner |
| `POST` | `/api/servers/:id/leave` | membership |
| `PUT` | `/api/servers/:id/layout` | `MANAGE_CHANNELS` — categories/channel ordering (drag & drop) |
| `POST` | `/api/servers/:id/invites` | `CREATE_INVITE` |
| `POST` | `/api/servers/:id/boosts` | membership |
| `POST` | `/api/servers/:id/bots` | `MANAGE_BOTS` |
| `DELETE` | `/api/servers/:id/bots/:botId` | `MANAGE_BOTS` |

### Roles, channels and messages

- `POST|PATCH|DELETE /api/servers/:id/roles[/:roleId]` — `MANAGE_ROLES`.
- `POST|PATCH|DELETE /api/servers/:id/channels[/:channelId]` — `MANAGE_CHANNELS`.
- `PUT /api/servers/:id/channels/:channelId/overwrites` — per-role/member channel permissions;
  private channels are enforced server-side, never in the client.
- `GET|POST /api/channels/:id/messages`, `PATCH|DELETE /api/messages/:id`, `POST /api/messages/:id/reactions`.
- `POST /api/channels/:id/voice/join|leave`, `GET /api/channels/:id/voice` — voice room presence.

Permission checks live in `server/permissions.js` and run on every mutating route.

## Realtime

`ws://<host>/ws` with the bearer token. Server events include `ready`, `message_create`,
`message_update`, `message_delete`, `reaction`, `member_update`, `channel_update`, `voice_state`,
`notification` and `server_update`.

## Data

State is stored in the SQLite file at `VELORIX_DB` (default `data/velorix.sqlite`). Inside a
container that path is part of the image filesystem, so it is recreated on redeploy; attach a
persistent disk for durable storage.
