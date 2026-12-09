import { auth } from '../firebase';

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

export async function apiRequest<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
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

  if (!resp.ok) {
    throw new Error(String(json.error || `Request failed (HTTP ${resp.status})`));
  }
  return json as T;
}

export async function subscribeDashboardEvents(handlers: {
  onState: (data: unknown) => void;
  onSession: (data: unknown) => void;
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
  es.addEventListener('queue', (e) => handlers.onQueue(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('history', (e) => handlers.onHistory(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('library', (e) => handlers.onLibrary(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('settings', (e) => handlers.onSettings(JSON.parse((e as MessageEvent).data)));
  es.addEventListener('log', (e) => handlers.onLog(JSON.parse((e as MessageEvent).data)));

  return () => {
    es.close();
  };
}
