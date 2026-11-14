# Bookmarked server

Accounts, friends and the shared activity feed for Bookmarked. Each reader's library stays on their Mac; the server holds only what they choose to share (statuses, dates, ratings, favourites, and reviews and lists marked friends or public). Private items are rejected if a client ever tries to send them.

It is a single Node process with a single SQLite file. There are no external services.

## Run locally

```sh
npm install
npm start            # http://localhost:8787, data in ./data/bookmarked-server.db
npm test             # auth, privacy matrix, friends, sync, deletion, B-S3 timing
```

In the app: **Settings → Account & friends → Server** = `http://localhost:8787`.

## Host it for your friends

Everyone who wants to be friends must point their app at the same server, so it must be reachable from the internet over HTTPS.

**Fly.io** (small free-tier-friendly machine; Mumbai region by default; edit `primary_region`):

```sh
fly launch --copy-config --no-deploy
fly volumes create data --size 1
fly deploy
```

Then use `https://<your-app>.fly.dev` as the server in the app.

**Docker anywhere:**

```sh
docker build -t bookmarked-server .
docker run -d -p 8787:8787 -v bookmarked-data:/data bookmarked-server
```

Put it behind HTTPS (for example Caddy, `reverse_proxy localhost:8787`). Passwords and tokens must not travel over plain HTTP outside your own machine.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `BOOKMARKED_SERVER_DB` | `./data/bookmarked-server.db` | SQLite file |
| `ALLOWED_ORIGINS` | `tauri://localhost,http://tauri.localhost,http://localhost:1420` | CORS origins (the desktop app's webview) |

## Security notes

- Passwords are hashed with scrypt (N=16384) and a per-user salt. Session tokens are 256-bit random values; only their SHA-256 hashes are stored. Sessions expire after 30 days.
- Login and sign-up are rate-limited (10 attempts per minute per IP and account).
- Deleting an account removes every row belonging to it (foreign-key cascade).
- Back up the SQLite file (`/data/bookmarked-server.db`) like any database.
