import { auth } from '../firebase';

const OPERATOR_TOKEN_KEY = 'baxdev_operator_token';
let memoryOperatorToken: string | null = null;
let pendingTokenPromise: Promise<string> | null = null;

export class PasscodeRequiredError extends Error {
  constructor(message = 'Admin passcode required') {
    super(message);
    this.name = 'PasscodeRequiredError';
  }
}

function readStoredOperatorToken(): string | null {
  if (memoryOperatorToken) return memoryOperatorToken;
  try {
    const val = window.sessionStorage.getItem(OPERATOR_TOKEN_KEY);
    if (val) {
      memoryOperatorToken = val;
      return val;
    }
  } catch {
    // ignore storage access issues
  }
  return null;
}

function writeStoredOperatorToken(token: string | null): void {
  memoryOperatorToken = token;
  try {
    if (token) {
      window.sessionStorage.setItem(OPERATOR_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(OPERATOR_TOKEN_KEY);
    }
  } catch {
    // ignore storage access issues
  }
}

export function clearOperatorSession(): void {
  writeStoredOperatorToken(null);
}

export async function unlockOperatorWithPasscode(passcode = ''): Promise<string> {
  const resp = await fetch('/api/auth/operator', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });

  const text = await resp.text();
  let json: { ok?: boolean; token?: string; error?: string; passcodeRequired?: boolean } = {};
  try {
    json = JSON.parse(text) as typeof json;
  } catch {
    // non-json
  }

  if (!resp.ok || !json.token) {
    if (resp.status === 401 || json.passcodeRequired) {
      throw new PasscodeRequiredError(json.error || 'Admin passcode required');
    }
    throw new Error(json.error || `Failed to create operator session (HTTP ${resp.status})`);
  }

  writeStoredOperatorToken(json.token);
  return json.token;
}

async function getOperatorToken(): Promise<string> {
  const existing = readStoredOperatorToken();
  if (existing) return existing;

  if (!pendingTokenPromise) {
    pendingTokenPromise = unlockOperatorWithPasscode('').finally(() => {
      pendingTokenPromise = null;
    });
  }
  return pendingTokenPromise;
}

export async function getAuthHeaders(includeJsonContentType = true): Promise<Record<string, string>> {
  let token = '';
  if (auth.currentUser) {
    try {
      token = await auth.currentUser.getIdToken();
    } catch {
      token = '';
    }
  }
  if (!token) {
    token = await getOperatorToken();
  }
  return {
    Authorization: `Bearer ${token}`,
    ...(includeJsonContentType ? { 'Content-Type': 'application/json' } : {}),
  };
}

export async function apiRequest<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const perform = async (): Promise<{ resp: Response; text: string; json: Record<string, unknown> }> => {
    const headers = await getAuthHeaders();
    const resp = await fetch(url, {
      ...options,
      headers: {
        ...headers,
        ...(options.headers || {}),
      },
    });
    const text = await resp.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // non-json
    }
    return { resp, text, json };
  };

  let attempt = await perform();
  if (attempt.resp.status === 401 && !auth.currentUser) {
    clearOperatorSession();
    attempt = await perform();
  }

  if (!attempt.resp.ok) {
    if (attempt.resp.status === 401 && attempt.json.passcodeRequired) {
      throw new PasscodeRequiredError(String(attempt.json.error || 'Admin passcode required'));
    }
    throw new Error(String(attempt.json.error || `Request failed (HTTP ${attempt.resp.status})`));
  }
  return attempt.json as T;
}

export async function downloadAuthorizedText(url: string, filename: string): Promise<void> {
  let headers = await getAuthHeaders(false);
  let resp = await fetch(url, { headers });
  if (resp.status === 401 && !auth.currentUser) {
    clearOperatorSession();
    headers = await getAuthHeaders(false);
    resp = await fetch(url, { headers });
  }
  if (!resp.ok) {
    throw new Error(`Export failed (HTTP ${resp.status})`);
  }
  const text = await resp.text();
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(blobUrl);
}

export async function subscribeDashboardEvents(handlers: {
  onState: (data: unknown) => void;
  onSession: (data: unknown) => void;
  onTelegram?: (data: unknown) => void;
  onQueue: (data: unknown) => void;
  onHistory: (data: unknown) => void;
  onLibrary: (data: unknown) => void;
  onSettings: (data: unknown) => void;
  onLog: (data: unknown) => void;
}): Promise<() => void> {
  const { ticket } = await apiRequest<{ ticket: string }>('/api/auth/sse-ticket', {
    method: 'POST',
  });

  const es = new EventSource(`/api/events?ticket=${encodeURIComponent(ticket)}`);

  es.addEventListener('state', (e) => handlers.onState(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('session', (e) => handlers.onSession(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('telegram', (e) => {
    if (handlers.onTelegram) {
      handlers.onTelegram(JSON.parse((e as MessageEvent).data));
    }
  });
  es.addEventListener('queue', (e) => handlers.onQueue(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('history', (e) => handlers.onHistory(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('library', (e) => handlers.onLibrary(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('settings', (e) => handlers.onSettings(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('log', (e) => handlers.onLog(JSON.parse((e as MessageEvent).data)));

  return () => {
    es.close();
  };
}
