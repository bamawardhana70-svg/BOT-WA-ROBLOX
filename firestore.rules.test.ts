// Security rules assertion specification for BAXDEV WA MUSIC UPLOADER
// Dirty Dozen Payloads expected to be rejected with PERMISSION_DENIED:
export const DIRTY_DOZEN_CASES = [
  { name: 'Unauthenticated read on whatsapp_users', collection: 'whatsapp_users', op: 'get', auth: null },
  { name: 'Unverified email create on music_library', collection: 'music_library', op: 'create', auth: { uid: 'u1', email_verified: false } },
  { name: 'Identity spoofing ownerId mismatch', collection: 'music_library', op: 'create', payload: { ownerId: 'other_user' } },
  { name: 'Shadow field isAdmin injection', collection: 'whatsapp_users', op: 'create', payload: { isAdmin: true } },
  { name: 'ID poisoning traversal characters', collection: 'whatsapp_users', docId: '../etc/passwd', op: 'create' },
  { name: 'Backdated timestamp tampering', collection: 'upload_queues', op: 'create', payload: { createdAt: '2020-01-01T00:00:00Z' } },
  { name: 'Owner immutability bypass on update', collection: 'upload_queues', op: 'update', payload: { ownerId: 'attacker' } },
  { name: 'Non-admin terminal state overwrite', collection: 'upload_history', op: 'update', payload: { status: 'FAILED' } },
  { name: 'Oversized 10KB title value poisoning', collection: 'music_library', op: 'update', payload: { title: 'A'.repeat(10000) } },
  { name: 'Unscoped cross-user list query', collection: 'whatsapp_users', op: 'list', auth: { uid: 'u1', email_verified: true } },
  { name: 'Non-admin write to app_settings', collection: 'app_settings', op: 'create', auth: { uid: 'u1', email_verified: true } },
  { name: 'Self-escalation into admins collection', collection: 'admins', op: 'create', auth: { uid: 'u1', email_verified: true } },
];
