# Security Specification — BAXDEV WA MUSIC UPLOADER

## 1. Data Invariants
1. Every document in `whatsapp_users`, `vip_users`, `banned_users`, `upload_queues`, `upload_history`, `music_library`, `whatsapp_sessions`, `app_settings`, and `bot_logs` must have a valid `ownerId` matching `request.auth.uid` on creation and immutable across updates.
2. Only verified authenticated users (`request.auth.token.email_verified == true`) may create, update, read, or delete their own scoped documents, and only verified admins (`isAdmin()`) may manage global `app_settings`, `whatsapp_sessions`, `vip_users`, `banned_users`, or read across admin-managed records.
3. All document IDs must pass `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
4. Timestamps (`createdAt`, `updatedAt`) are strictly validated against `request.time`.
5. Terminal upload records (`upload_history` with `status in ['SUCCESS', 'FAILED']`) cannot be mutated by non-admins once finalized.
6. PII (`waPhone`, `encryptedApiKey`) in `whatsapp_users`, `vip_users`, and `banned_users` is strictly restricted to `isOwner()` or `isAdmin()`—never readable by unauthenticated or non-owner callers.

## 2. The "Dirty Dozen" Payloads
1. Unauthenticated `get` / `list` on `whatsapp_users` -> `PERMISSION_DENIED`.
2. Unverified email (`email_verified: false`) attempting `create` on `music_library` -> `PERMISSION_DENIED`.
3. Identity spoofing: user A creating `music_library` doc with `ownerId: "userB"` -> `PERMISSION_DENIED`.
4. Shadow field injection: `create` on `whatsapp_users` with extra field `isAdmin: true` -> `PERMISSION_DENIED`.
5. ID poisoning: creating doc with ID containing `../` or 500-char junk string -> `PERMISSION_DENIED`.
6. Timestamp tampering: `create` with backdated `createdAt` not equal to `request.time` -> `PERMISSION_DENIED`.
7. Owner immutability bypass: `update` changing `ownerId` on `upload_queues` -> `PERMISSION_DENIED`.
8. Terminal state overwrite: non-admin updating a `SUCCESS` `upload_history` item -> `PERMISSION_DENIED`.
9. Type/size poisoning: updating `title` in `music_library` with a 10,000-character string or integer -> `PERMISSION_DENIED`.
10. Cross-user list scraping: querying `whatsapp_users` without `ownerId == request.auth.uid` -> `PERMISSION_DENIED`.
11. Unauthenticated or non-admin write to `app_settings` or `vip_users` -> `PERMISSION_DENIED`.
12. Creating `admins/{uid}` self-escalation document -> `PERMISSION_DENIED`.
