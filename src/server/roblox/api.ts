import { store } from '../database/store.js';

export interface RobloxResolvedUser {
  id: string;
  name: string;
  displayName: string;
  avatarUrl: string;
}

export interface RobloxKeyValidationResult {
  valid: boolean;
  canRead: boolean;
  canWrite: boolean;
  expired: boolean;
  enabled: boolean;
  method: 'introspect' | 'probe';
  detail: string;
}

export interface RobloxUploadResult {
  operationPath: string;
  done: boolean;
  assetId?: string;
  error?: string;
}

const ROBLOX_TIMEOUT_MS = 25_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = ROBLOX_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveRobloxUser(usernameOrId: string): Promise<RobloxResolvedUser> {
  const clean = usernameOrId.trim();
  if (!clean) {
    throw new Error('Username or Roblox User ID cannot be empty');
  }

  let id = '';
  let name = '';
  let displayName = '';

  if (/^\d+$/.test(clean)) {
    const resp = await fetchWithTimeout(
      `https://users.roblox.com/v1/users/${encodeURIComponent(clean)}`,
      { method: 'GET', headers: { accept: 'application/json' } },
    );
    if (!resp.ok) {
      throw new Error(`Roblox User ID ${clean} not found (HTTP ${resp.status})`);
    }
    const data = (await resp.json()) as { id?: number; name?: string; displayName?: string };
    if (!data.id || !data.name) {
      throw new Error(`Invalid profile response for Roblox User ID ${clean}`);
    }
    id = String(data.id);
    name = data.name;
    displayName = data.displayName || data.name;
  } else {
    const resp = await fetchWithTimeout('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        usernames: [clean],
        excludeBannedUsers: true,
      }),
    });

    if (!resp.ok) {
      throw new Error(`Roblox username lookup failed (HTTP ${resp.status})`);
    }

    const body = (await resp.json()) as {
      data?: Array<{ id: number; name: string; displayName: string }>;
    };
    const match = body.data?.[0];
    if (!match) {
      throw new Error(`Roblox username "${clean}" not found or banned`);
    }
    id = String(match.id);
    name = match.name;
    displayName = match.displayName || match.name;
  }

  let avatarUrl = '';
  try {
    const thumbResp = await fetchWithTimeout(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${encodeURIComponent(id)}&size=420x420&format=Png&isCircular=false`,
      { method: 'GET', headers: { accept: 'application/json' } },
    );
    if (thumbResp.ok) {
      const thumbData = (await thumbResp.json()) as {
        data?: Array<{ imageUrl?: string; state?: string }>;
      };
      avatarUrl = thumbData.data?.[0]?.imageUrl || '';
    }
    if (!avatarUrl) {
      const fullResp = await fetchWithTimeout(
        `https://thumbnails.roblox.com/v1/users/avatar?userIds=${encodeURIComponent(id)}&size=420x420&format=Png&isCircular=false`,
        { method: 'GET', headers: { accept: 'application/json' } },
      );
      if (fullResp.ok) {
        const fullData = (await fullResp.json()) as {
          data?: Array<{ imageUrl?: string; state?: string }>;
        };
        avatarUrl = fullData.data?.[0]?.imageUrl || '';
      }
    }
  } catch {
    // Avatar lookup is non-fatal
  }

  return { id, name, displayName, avatarUrl };
}

export async function validateRobloxApiKey(apiKey: string): Promise<RobloxKeyValidationResult> {
  const trimmed = apiKey.trim();
  if (trimmed.length < 16) {
    return {
      valid: false,
      canRead: false,
      canWrite: false,
      expired: false,
      enabled: false,
      method: 'introspect',
      detail: 'API key format is too short',
    };
  }

  try {
    const resp = await fetchWithTimeout('https://apis.roblox.com/api-keys/v1/introspect', {
      method: 'POST',
      headers: {
        'x-api-key': trimmed,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ apiKey: trimmed }),
    });

    if (resp.ok) {
      const data = (await resp.json()) as {
        enabled?: boolean;
        expired?: boolean;
        scopes?:
          | Array<
              | {
                  name?: string;
                  scopeType?: string;
                  scope?: string;
                  resourceType?: string;
                  type?: string;
                  operations?: string[];
                  permissions?: string[];
                  actions?: string[];
                }
              | string
            >
          | Record<string, unknown>;
      };

      const enabled = data.enabled !== false;
      const expired = data.expired === true;

      let canRead = false;
      let canWrite = false;
      const detectedAssetOps: string[] = [];
      const detectedScopeNames: string[] = [];

      const checkOps = (scopeName: string, ops: string[]) => {
        const lowerName = scopeName.toLowerCase();
        if (lowerName) detectedScopeNames.push(lowerName);
        if (lowerName.includes('asset')) {
          for (const rawOp of ops) {
            const op = String(rawOp).toLowerCase();
            detectedAssetOps.push(`${lowerName}:${op}`);
            if (op === 'read' || op.includes('read')) canRead = true;
            if (
              op === 'write' ||
              op === 'create' ||
              op === 'update' ||
              op.includes('write') ||
              op.includes('create') ||
              op.includes('update')
            ) {
              canWrite = true;
            }
          }
        }
      };

      if (Array.isArray(data.scopes)) {
        for (const scope of data.scopes) {
          if (typeof scope === 'string') {
            const lower = scope.toLowerCase();
            detectedScopeNames.push(lower);
            if (lower.includes('asset') && lower.includes('read')) canRead = true;
            if (
              lower.includes('asset') &&
              (lower.includes('write') || lower.includes('create') || lower.includes('update'))
            ) {
              canWrite = true;
            }
          } else if (scope && typeof scope === 'object') {
            const scopeName = String(
              scope.name || scope.scopeType || scope.scope || scope.resourceType || scope.type || '',
            );
            const rawOps = scope.operations || scope.permissions || scope.actions || [];
            const ops = Array.isArray(rawOps) ? rawOps.map((o) => String(o)) : [];
            checkOps(scopeName, ops);
          }
        }
      } else if (data.scopes && typeof data.scopes === 'object') {
        for (const [scopeName, val] of Object.entries(data.scopes)) {
          if (Array.isArray(val)) {
            checkOps(
              scopeName,
              val.map((o) => String(o)),
            );
          } else if (val && typeof val === 'object') {
            const nested = val as { operations?: unknown[]; permissions?: unknown[]; actions?: unknown[] };
            const rawOps = nested.operations || nested.permissions || nested.actions || [];
            checkOps(
              scopeName,
              Array.isArray(rawOps) ? rawOps.map((o) => String(o)) : [],
            );
          }
        }
      }

      const valid = enabled && !expired && canRead && canWrite;
      if (!valid) {
        store.addLog(
          'WARN',
          'ROBLOX_INTROSPECT',
          `Introspect result enabled=${enabled} expired=${expired} scopes=[${detectedScopeNames.join(', ')}] assetOps=[${detectedAssetOps.join(', ')}]`,
        );
      }

      return {
        valid,
        canRead,
        canWrite,
        expired,
        enabled,
        method: 'introspect',
        detail: valid
          ? 'API key verified via Roblox Introspect (Assets Read & Write active)'
          : `Introspect check failed: enabled=${enabled}, expired=${expired}, read=${canRead}, write=${canWrite}${
              detectedScopeNames.length > 0 ? ` (scopes: ${detectedScopeNames.join(', ')})` : ''
            }`,
      };
    }

    if (resp.status === 401 || resp.status === 403) {
      return {
        valid: false,
        canRead: false,
        canWrite: false,
        expired: false,
        enabled: false,
        method: 'introspect',
        detail: `Roblox rejected API key (HTTP ${resp.status})`,
      };
    }
  } catch (err) {
    store.addLog(
      'WARN',
      'ROBLOX_AUTH',
      `Introspect endpoint unreachable, falling back to safe probe: ${err instanceof Error ? err.message : 'unknown'}`,
    );
  }

  // Safe non-mutating probe if introspect endpoint is unavailable or returned non-auth error
  try {
    const probeResp = await fetchWithTimeout(
      'https://apis.roblox.com/assets/v1/assets/0?readMask=displayName',
      {
        method: 'GET',
        headers: {
          'x-api-key': trimmed,
          accept: 'application/json',
        },
      },
    );

    if (probeResp.status === 401 || probeResp.status === 403) {
      return {
        valid: false,
        canRead: false,
        canWrite: false,
        expired: false,
        enabled: false,
        method: 'probe',
        detail: `Safe probe rejected by Roblox Open Cloud (HTTP ${probeResp.status}). Ensure Assets Read & Write permissions are enabled.`,
      };
    }

    if (probeResp.status === 404 || probeResp.status === 400 || probeResp.ok) {
      return {
        valid: true,
        canRead: true,
        canWrite: true,
        expired: false,
        enabled: true,
        method: 'probe',
        detail: `Authenticated via Assets API probe (HTTP ${probeResp.status}). Note: Write scope is verified at upload time because Introspect was unavailable.`,
      };
    }

    return {
      valid: false,
      canRead: false,
      canWrite: false,
      expired: false,
      enabled: false,
      method: 'probe',
      detail: `Unexpected probe HTTP ${probeResp.status}`,
    };
  } catch (err) {
    return {
      valid: false,
      canRead: false,
      canWrite: false,
      expired: false,
      enabled: false,
      method: 'probe',
      detail: `Roblox validation probe failed: ${err instanceof Error ? err.message : 'network error'}`,
    };
  }
}

export async function uploadAudioToRoblox(params: {
  apiKey: string;
  userId?: string;
  groupId?: string;
  displayName: string;
  description: string;
  mp3Buffer: Buffer;
  filename: string;
}): Promise<RobloxUploadResult> {
  const creator = params.groupId
    ? { groupId: params.groupId }
    : { userId: params.userId };

  const requestPayload = {
    assetType: 'Audio',
    displayName: params.displayName.slice(0, 50),
    description: params.description.slice(0, 1000),
    creationContext: {
      creator,
    },
  };

  const formData = new FormData();
  // Roblox requires plain JSON string for "request" field, NOT Blob
  formData.append('request', JSON.stringify(requestPayload));
  const audioBlob = new Blob([new Uint8Array(params.mp3Buffer)], { type: 'audio/mpeg' });
  formData.append('fileContent', audioBlob, params.filename);

  const resp = await fetchWithTimeout(
    'https://apis.roblox.com/assets/v1/assets',
    {
      method: 'POST',
      headers: {
        'x-api-key': params.apiKey,
      },
      body: formData,
    },
    60_000,
  );

  const text = await resp.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // raw text
  }

  if (!resp.ok) {
    const errMsg =
      (json.message as string) ||
      ((json.error as Record<string, unknown>)?.message as string) ||
      text.slice(0, 240) ||
      `HTTP ${resp.status}`;
    throw new Error(`Roblox Asset Upload failed (HTTP ${resp.status}): ${errMsg}`);
  }

  const operationPath = String(json.path || '');
  const done = Boolean(json.done);
  const responseObj = json.response as Record<string, unknown> | undefined;
  const assetId = responseObj?.assetId ? String(responseObj.assetId) : undefined;
  const errorObj = json.error as Record<string, unknown> | undefined;
  const errorMsg = errorObj?.message ? String(errorObj.message) : undefined;

  if (!operationPath && !assetId) {
    throw new Error('Roblox returned empty operation path');
  }

  return {
    operationPath,
    done,
    assetId,
    error: errorMsg,
  };
}

export async function uploadImageToRoblox(params: {
  apiKey: string;
  userId?: string;
  groupId?: string;
  displayName: string;
  description: string;
  pngBuffer: Buffer;
  filename: string;
  assetType?: 'Image' | 'Decal';
}): Promise<RobloxUploadResult> {
  const creator = params.groupId
    ? { groupId: params.groupId }
    : { userId: params.userId };

  const requestPayload = {
    assetType: params.assetType || 'Image',
    displayName: params.displayName.slice(0, 50),
    description: params.description.slice(0, 1000),
    creationContext: {
      creator,
    },
  };

  const formData = new FormData();
  formData.append('request', JSON.stringify(requestPayload));
  const imgBlob = new Blob([new Uint8Array(params.pngBuffer)], { type: 'image/png' });
  formData.append('fileContent', imgBlob, params.filename);

  const resp = await fetchWithTimeout(
    'https://apis.roblox.com/assets/v1/assets',
    {
      method: 'POST',
      headers: {
        'x-api-key': params.apiKey,
      },
      body: formData,
    },
    60_000,
  );

  const text = await resp.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // raw text
  }

  if (!resp.ok) {
    const errMsg =
      (json.message as string) ||
      ((json.error as Record<string, unknown>)?.message as string) ||
      text.slice(0, 240) ||
      `HTTP ${resp.status}`;
    throw new Error(`Roblox Image Upload failed (HTTP ${resp.status}): ${errMsg}`);
  }

  const operationPath = String(json.path || '');
  const done = Boolean(json.done);
  const responseObj = json.response as Record<string, unknown> | undefined;
  const assetId = responseObj?.assetId ? String(responseObj.assetId) : undefined;
  const errorObj = json.error as Record<string, unknown> | undefined;
  const errorMsg = errorObj?.message ? String(errorObj.message) : undefined;

  if (!operationPath && !assetId) {
    throw new Error('Roblox returned empty operation path');
  }

  return {
    operationPath,
    done,
    assetId,
    error: errorMsg,
  };
}

export async function uploadModelToRoblox(params: {
  apiKey: string;
  userId?: string;
  groupId?: string;
  displayName: string;
  description: string;
  glbBuffer: Buffer;
  filename: string;
}): Promise<RobloxUploadResult> {
  const creator = params.groupId
    ? { groupId: params.groupId }
    : { userId: params.userId };

  const requestPayload = {
    assetType: 'Model',
    displayName: params.displayName.slice(0, 50),
    description: params.description.slice(0, 1000),
    creationContext: {
      creator,
    },
  };

  const formData = new FormData();
  formData.append('request', JSON.stringify(requestPayload));
  const modelBlob = new Blob([new Uint8Array(params.glbBuffer)], { type: 'model/gltf-binary' });
  formData.append('fileContent', modelBlob, params.filename);

  const resp = await fetchWithTimeout(
    'https://apis.roblox.com/assets/v1/assets',
    {
      method: 'POST',
      headers: {
        'x-api-key': params.apiKey,
      },
      body: formData,
    },
    60_000,
  );

  const text = await resp.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // raw text
  }

  if (!resp.ok) {
    const errMsg =
      (json.message as string) ||
      ((json.error as Record<string, unknown>)?.message as string) ||
      text.slice(0, 240) ||
      `HTTP ${resp.status}`;
    throw new Error(`Roblox 3D Model Upload failed (HTTP ${resp.status}): ${errMsg}`);
  }

  const operationPath = String(json.path || '');
  const done = Boolean(json.done);
  const responseObj = json.response as Record<string, unknown> | undefined;
  const assetId = responseObj?.assetId ? String(responseObj.assetId) : undefined;
  const errorObj = json.error as Record<string, unknown> | undefined;
  const errorMsg = errorObj?.message ? String(errorObj.message) : undefined;

  if (!operationPath && !assetId) {
    throw new Error('Roblox returned empty operation path');
  }

  return {
    operationPath,
    done,
    assetId,
    error: errorMsg,
  };
}

export async function uploadMeshToRoblox(params: {
  apiKey: string;
  userId?: string;
  groupId?: string;
  displayName: string;
  description: string;
  meshBuffer: Buffer;
  filename: string;
}): Promise<RobloxUploadResult> {
  const creator = params.groupId
    ? { groupId: params.groupId }
    : { userId: params.userId };

  const requestPayload = {
    assetType: 'Mesh',
    displayName: params.displayName.slice(0, 50),
    description: params.description.slice(0, 1000),
    creationContext: {
      creator,
    },
  };

  const formData = new FormData();
  formData.append('request', JSON.stringify(requestPayload));
  const meshBlob = new Blob([new Uint8Array(params.meshBuffer)], {
    type: 'model/x-file-mesh-data',
  });
  formData.append('fileContent', meshBlob, params.filename);

  const resp = await fetchWithTimeout(
    'https://apis.roblox.com/assets/v1/assets',
    {
      method: 'POST',
      headers: {
        'x-api-key': params.apiKey,
      },
      body: formData,
    },
    60_000,
  );

  const text = await resp.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // raw text
  }

  if (!resp.ok) {
    const errMsg =
      (json.message as string) ||
      ((json.error as Record<string, unknown>)?.message as string) ||
      text.slice(0, 240) ||
      `HTTP ${resp.status}`;
    throw new Error(`Roblox Mesh Upload failed (HTTP ${resp.status}): ${errMsg}`);
  }

  const operationPath = String(json.path || '');
  const done = Boolean(json.done);
  const responseObj = json.response as Record<string, unknown> | undefined;
  const assetId = responseObj?.assetId ? String(responseObj.assetId) : undefined;
  const errorObj = json.error as Record<string, unknown> | undefined;
  const errorMsg = errorObj?.message ? String(errorObj.message) : undefined;

  if (!operationPath && !assetId) {
    throw new Error('Roblox returned empty operation path');
  }

  return {
    operationPath,
    done,
    assetId,
    error: errorMsg,
  };
}

export async function getRobloxOperationStatus(
  apiKey: string,
  operationPath: string,
): Promise<{ done: boolean; assetId?: string; error?: string }> {
  const cleanPath = operationPath.replace(/^\/+/, '');
  const url = cleanPath.startsWith('operations/')
    ? `https://apis.roblox.com/assets/v1/${cleanPath}`
    : `https://apis.roblox.com/assets/v1/operations/${cleanPath}`;

  const resp = await fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      'x-api-key': apiKey,
      accept: 'application/json',
    },
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Operation status check failed (HTTP ${resp.status}): ${body.slice(0, 200)}`);
  }

  const data = (await resp.json()) as {
    done?: boolean;
    error?: { message?: string; code?: number };
    response?: { assetId?: string | number };
  };

  return {
    done: Boolean(data.done),
    assetId: data.response?.assetId ? String(data.response.assetId) : undefined,
    error: data.error?.message,
  };
}

export async function pollRobloxOperation(
  apiKey: string,
  operationPath: string,
  maxAttempts = 40,
  intervalMs = 1200,
): Promise<{ assetId: string }> {
  const adaptiveDelays = [700, 1000, 1300, 1600, 2000];
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const status = await getRobloxOperationStatus(apiKey, operationPath);
    if (status.error) {
      throw new Error(`Roblox processing error: ${status.error}`);
    }
    if (status.done) {
      if (!status.assetId) {
        throw new Error('Roblox operation completed without returning an Asset ID');
      }
      return { assetId: status.assetId };
    }
    const waitMs =
      intervalMs === 1200
        ? adaptiveDelays[Math.min(attempt - 1, adaptiveDelays.length - 1)]
        : intervalMs;
    await new Promise((r) => setTimeout(r, waitMs));
  }
  throw new Error('Roblox operation polling timed out; operation path saved for resume');
}

export async function inspectRobloxAsset(apiKey: string, assetId: string) {
  const resp = await fetchWithTimeout(
    `https://apis.roblox.com/assets/v1/assets/${encodeURIComponent(assetId)}?readMask=displayName,assetType,moderationResult`,
    {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        accept: 'application/json',
      },
    },
  );
  if (!resp.ok) {
    throw new Error(`Asset inspection failed (HTTP ${resp.status})`);
  }
  return resp.json() as Promise<{
    assetId?: string;
    displayName?: string;
    assetType?: string;
    moderationResult?: { moderationState?: string };
  }>;
}

export async function grantRobloxAssetPermission(params: {
  apiKey: string;
  assetId: string;
  universeId: string;
  action?: 'Use' | 'Edit';
}) {
  const resp = await fetchWithTimeout(
    'https://apis.roblox.com/asset-permissions-api/v1/assets/permissions',
    {
      method: 'PATCH',
      headers: {
        'x-api-key': params.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            subjectType: 'Universe',
            subjectId: params.universeId,
            action: params.action || 'Use',
          },
        ],
        assetId: params.assetId,
      }),
    },
  );

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Asset permission update failed (HTTP ${resp.status}): ${errText.slice(0, 200)}`);
  }
  return resp.json();
}

