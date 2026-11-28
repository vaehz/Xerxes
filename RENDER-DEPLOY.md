# Render deployment notes

Configure secrets and persistent storage in the Render Dashboard. Do not commit secret values.

## Required Render environment variables

- `ADMIN_USER`: administrator login name (defaults to `admin`).
- `ADMIN_PASS`: unique password of at least 16 characters, stored as a secret. A fresh instance refuses to start without it.
- `DISCORD_WEBHOOK_URL`: a newly rotated Discord webhook URL, stored as a secret. Revoke the URL pasted in chat before using a replacement.
- `TRUST_PROXY=1`: use only when the service is behind Render's trusted proxy.
- `DATA_DIR=/var/data`: use only after mounting a persistent disk at `/var/data`.

Without persistent storage, this JSON-backed service can lose account, key, and audit records across restarts or deployments. The app does not provide encrypted backups, database-at-rest encryption, managed database roles, CDN/WAF rules, or origin firewalling; configure those separately before relying on it for valuable production data.

## Deploy

This source folder has no `.git` directory, so it cannot push changes to GitHub as-is. Copy the updated project files into the connected GitHub repository and let Render deploy that commit. Confirm the service starts, check `/healthz`, and sign in using the administrator credentials configured in Render.

Never put webhook URLs or admin passwords in source files, GitHub, screenshots, or chat. Browser developer tools cannot be disabled as a reliable security control; protect private operations and data on the server.