# Bookmarked server

Accounts, friends, the shared activity feed and (opt-in) library sync across your own devices. Readers' libraries stay on their devices. The server holds:
- what they choose to share with friends (statuses, dates, ratings, favourites, and reviews and lists marked friends or public), and
- if a reader turns on **library sync**, their full library, readable **only by them**.

The server is a small Node service (Hono) backed by **MongoDB**.

## Deploy: Render + MongoDB Atlas (free, no card)

1. **MongoDB Atlas.** Use any cluster, including an existing one; Bookmarked keeps its data in its own database (`bookmarked`).
   - **Database Access:** add a database user for Bookmarked.
   - **Network Access:** allow `0.0.0.0/0`. Render's free tier has no fixed outbound IP.
   - **Connect → Drivers:** copy the connection string (`mongodb+srv://…`).
2. **Render** → **New → Blueprint** → choose this repository. Render reads [`render.yaml`](../render.yaml).
   - Paste the Atlas string as `MONGODB_URI` when asked. It stays in Render, never in the repo.
3. When it's live, the address is `https://bookmarked-server-xxxx.onrender.com`. In the app: **Settings → Account & friends → Server** = that address.

Render's free web services sleep after about 15 minutes without traffic. The first request afterwards takes 30–60 s while it wakes. The apps sync in the background and work offline, so this is rarely noticeable.

## Run locally

```sh
npm install
MONGODB_URI="mongodb://127.0.0.1:27017" npm start     # or your Atlas string
npm test                                               # uses a throwaway in-memory MongoDB
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `MONGODB_URI` | *(required)* | MongoDB connection string |
| `MONGODB_DB` | `bookmarked` | Database name |
| `PORT` | `8787` | Listen port (Render sets this) |
| `ALLOWED_ORIGINS` | the Tauri app origins and `http://localhost:1420` | CORS origins |

## Security notes

- Passwords are hashed with scrypt (N=16384) and a per-user salt. Session tokens are 256-bit random values; only their SHA-256 hashes are stored. Sessions expire after 30 days (TTL index).
- Login and sign-up are rate-limited (10 attempts per minute per IP and account).
- Items marked private are rejected if a client ever sends them. A user's library vault is returned only to that user.
- Deleting an account removes every document belonging to it.
