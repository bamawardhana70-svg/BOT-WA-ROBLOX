# BAXDEV WA MUSIC UPLOADER

Single-host full-stack WhatsApp Multi-Device bot and Liquid Glass Admin Dashboard built for Google AI Studio and Google Cloud Run.

## Key Capabilities
- **WhatsApp Linked Devices (8-Digit Pairing Code Only)**: Uses `@whiskeysockets/baileys` `requestPairingCode(phoneNumber)` with encrypted persistent auth state. No QR Code flow.
- **Roblox Open Cloud API**: Direct integration for Username Resolution, API Key Introspection + Safe Probe, Asset Audio Upload (`POST /assets/v1/assets`), Operation Polling (`GET /assets/v1/operations/...`), Asset Inspection, and Experience Permissions (`PATCH /asset-permissions-api/v1/assets/permissions`).
- **YouTube & TikTok Audio Downloaders**: YouTube fallback chain (`XyloAPI server1` -> `NexRay` -> `XyloAPI server2` -> `XyloAPI server3` -> optional `YT_BACKEND_URL`) and TikTok (`Theresav API` via `THERESAV_API_KEY`).
- **FFmpeg Playback Speed Engine**: Real `atempo` speed conversion (`1x`, `1.25x`, `1.5x`, `2x`, `3x`, `4x`) encoded to MP3 128 kbps, max 2 channels, 44100 Hz with `/tmp/baxdev-audio` cleanup.
- **Multi-Link Batch Queue**: Up to 20 links per batch, per-track or global speed selection, isolated per WhatsApp user, exportable `.txt` library.
- **Firebase Integration**: Google Sign-In admin gate (`bamawardhana70@gmail.com`) and Firestore collections secured by `firestore.rules`.

## Environment Variables
Configure secrets in Google AI Studio Secrets (or Cloud Run Secret Manager):
- `THERESAV_API_KEY` — Required for TikTok audio extraction.
- `SESSION_ENCRYPTION_KEY` — 32+ char key for AES-256-GCM encryption of Roblox API keys and Baileys session vault.
- `INTERNAL_API_SECRET` — Optional shared secret for automated health/operator calls.
- `XYLO_SERVERS` — Comma-separated XyloAPI servers (default: `server1,server2,server3`).
- `YT_BACKEND_URL` / `YT_BACKEND_SECRET` — Optional self-hosted YouTube converter fallback.
- `ADMIN_PHONE` — Optional default WhatsApp phone number for pairing.

## Hosting Constraints Notice
In serverless/ephemeral container environments (AI Studio Preview & Cloud Run scale-to-zero), background WebSocket connections (Baileys) pause if the container sleeps or restarts. For always-on WhatsApp listening on Cloud Run, configure `--min-instances=1 --max-instances=1` with instance-based billing so a single worker maintains the socket continuously.
