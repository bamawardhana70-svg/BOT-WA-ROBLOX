import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HTTP_UA = 'baxdev-bot/1.0 (+https://github.com)';
export const GITCLONE_MAX_ZIP_BYTES = 35 * 1024 * 1024; // 35 MB

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  branch?: string;
}

export interface GitHubCloneResult {
  owner: string;
  repo: string;
  fullName: string;
  branch: string;
  description: string;
  language: string;
  stars: number;
  forks: number;
  repoSizeKb: number;
  htmlUrl: string;
  downloadUrl: string;
  pushedAt: string;
  zipFileName: string;
  zipBuffer: Buffer | null;
  zipSizeBytes: number;
  tooLarge: boolean;
  hasIndexHtml: boolean;
}

const lastClonedRepoByUser = new Map<string, GitHubCloneResult>();

export function getLastClonedRepoForUser(userId: string): GitHubCloneResult | null {
  return lastClonedRepoByUser.get(userId) || null;
}

export function parseGitHubRepoInput(raw: string, explicitBranch?: string): ParsedGitHubRepo {
  const input = raw.trim().replace(/^['"<]+|['">]+$/g, '');
  if (!input) {
    throw new Error('Masukkan link repo GitHub. Contoh: .gitclone https://github.com/user/repo');
  }

  let owner = '';
  let repo = '';
  let branch = explicitBranch?.trim() || undefined;

  // Shorthand: owner/repo
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:\.git)?$/.test(input)) {
    const parts = input.replace(/\.git$/i, '').split('/');
    owner = parts[0];
    repo = parts[1];
  } else {
    let url: URL;
    try {
      url = new URL(input.startsWith('github.com/') ? `https://${input}` : input);
    } catch {
      throw new Error('URL GitHub tidak valid. Contoh: https://github.com/owner/repo');
    }
    const host = url.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      throw new Error('Hanya link repository *github.com* yang didukung saat ini.');
    }
    const segs = url.pathname.split('/').filter(Boolean);
    if (segs.length < 2) {
      throw new Error('Link repo kurang lengkap. Contoh: https://github.com/owner/repo');
    }
    owner = segs[0];
    repo = segs[1].replace(/\.git$/i, '');
    if (!branch && segs[2] === 'tree' && segs[3]) {
      branch = segs[3];
    }
  }

  if (
    !/^[a-zA-Z0-9_.-]{1,100}$/.test(owner) ||
    !/^[a-zA-Z0-9_.-]{1,120}$/.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  ) {
    throw new Error('Nama owner atau repository GitHub tidak valid.');
  }

  return { owner, repo, branch };
}

async function detectIndexHtmlInZip(zipBuf: Buffer): Promise<boolean> {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'baxdev-ghchk-'));
  const zipPath = path.join(tmpDir, 'repo.zip');
  try {
    await fs.promises.writeFile(zipPath, zipBuf);
    return await new Promise<boolean>((resolve) => {
      const proc = spawn('unzip', ['-Z1', zipPath], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      proc.stdout.on('data', (c: Buffer) => {
        out += c.toString();
      });
      proc.on('error', () => resolve(false));
      proc.on('close', () => {
        const lines = out.split(/\r?\n/);
        resolve(lines.some((l) => /(?:^|\/)index\.html?$/i.test(l.trim())));
      });
    });
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function cloneGitHubRepoToZip(
  userId: string,
  rawUrl: string,
  explicitBranch?: string,
): Promise<GitHubCloneResult> {
  const parsed = parseGitHubRepoInput(rawUrl, explicitBranch);
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const metaRes = await fetch(apiUrl, {
    signal: AbortSignal.timeout(12_000),
    headers: {
      'User-Agent': HTTP_UA,
      Accept: 'application/vnd.github+json',
    },
  });

  if (metaRes.status === 404) {
    throw new Error(`Repository ${parsed.owner}/${parsed.repo} tidak ditemukan atau bersifat privat.`);
  }
  if (!metaRes.ok) {
    throw new Error(`GitHub API HTTP ${metaRes.status}`);
  }

  const meta = (await metaRes.json()) as {
    full_name?: string;
    default_branch?: string;
    description?: string | null;
    language?: string | null;
    stargazers_count?: number;
    forks_count?: number;
    size?: number;
    html_url?: string;
    pushed_at?: string;
    private?: boolean;
  };

  if (meta.private) {
    throw new Error('Repository bersifat privat dan tidak dapat di-clone tanpa autentikasi.');
  }

  const branch = parsed.branch || meta.default_branch || 'main';
  const downloadUrl = `https://codeload.github.com/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/zip/refs/heads/${encodeURIComponent(branch)}`;
  const zipFileName = `${parsed.repo}-${branch.replace(/[^a-zA-Z0-9._-]/g, '_')}.zip`;
  const repoSizeKb = Number(meta.size || 0);

  const baseResult: GitHubCloneResult = {
    owner: parsed.owner,
    repo: parsed.repo,
    fullName: meta.full_name || `${parsed.owner}/${parsed.repo}`,
    branch,
    description: (meta.description || 'Tidak ada deskripsi.').trim(),
    language: meta.language || 'Unknown',
    stars: Number(meta.stargazers_count || 0),
    forks: Number(meta.forks_count || 0),
    repoSizeKb,
    htmlUrl: meta.html_url || `https://github.com/${parsed.owner}/${parsed.repo}`,
    downloadUrl,
    pushedAt: meta.pushed_at ? meta.pushed_at.slice(0, 10) : '-',
    zipFileName,
    zipBuffer: null,
    zipSizeBytes: 0,
    tooLarge: false,
    hasIndexHtml: false,
  };

  // Pre-guard very large repositories (> 50 MB reported git size)
  if (repoSizeKb > 55_000) {
    baseResult.tooLarge = true;
    return baseResult;
  }

  const tryUrls = [
    downloadUrl,
    `https://codeload.github.com/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/zip/refs/tags/${encodeURIComponent(branch)}`,
    `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/zipball/${encodeURIComponent(branch)}`,
  ];

  let zipBuffer: Buffer | null = null;
  let actualUrl = downloadUrl;
  for (const url of tryUrls) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(35_000),
        headers: { 'User-Agent': HTTP_UA },
        redirect: 'follow',
      });
      if (!res.ok) continue;
      const contentLen = Number(res.headers.get('content-length') || 0);
      if (contentLen > GITCLONE_MAX_ZIP_BYTES) {
        baseResult.tooLarge = true;
        baseResult.downloadUrl = url;
        return baseResult;
      }
      const arrBuf = await res.arrayBuffer();
      if (arrBuf.byteLength > GITCLONE_MAX_ZIP_BYTES) {
        baseResult.tooLarge = true;
        baseResult.downloadUrl = url;
        return baseResult;
      }
      if (arrBuf.byteLength > 100) {
        zipBuffer = Buffer.from(arrBuf);
        actualUrl = url;
        break;
      }
    } catch {
      // try next fallback URL
    }
  }

  if (!zipBuffer) {
    throw new Error(`Gagal mengunduh ZIP branch "${branch}" dari ${baseResult.fullName}.`);
  }

  baseResult.zipBuffer = zipBuffer;
  baseResult.zipSizeBytes = zipBuffer.length;
  baseResult.downloadUrl = actualUrl;
  baseResult.hasIndexHtml = await detectIndexHtmlInZip(zipBuffer).catch(() => false);

  if (lastClonedRepoByUser.size > 100) {
    const firstKey = lastClonedRepoByUser.keys().next().value;
    if (firstKey) lastClonedRepoByUser.delete(firstKey);
  }
  lastClonedRepoByUser.set(userId, baseResult);

  return baseResult;
}

export interface GitHubRawFileResult {
  owner: string;
  repo: string;
  branch: string;
  filePath: string;
  fileName: string;
  rawUrl: string;
  sizeBytes: number;
  buffer: Buffer;
  isText: boolean;
}

export async function fetchGitHubRawFile(
  rawRepoOrBlobUrl: string,
  filePathArg?: string,
  explicitBranch?: string,
): Promise<GitHubRawFileResult> {
  const input = rawRepoOrBlobUrl.trim();
  let owner = '';
  let repo = '';
  let branch = explicitBranch?.trim() || '';
  let filePath = (filePathArg || '').trim().replace(/^\/+/, '');

  // Support full blob URL: https://github.com/owner/repo/blob/branch/path/to/file
  const blobMatch = input.match(/^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/i);
  if (blobMatch) {
    owner = blobMatch[1];
    repo = blobMatch[2].replace(/\.git$/i, '');
    branch = branch || blobMatch[3];
    filePath = filePath || blobMatch[4];
  } else {
    const parsed = parseGitHubRepoInput(input, explicitBranch);
    owner = parsed.owner;
    repo = parsed.repo;
    branch = parsed.branch || '';
  }

  if (!filePath || filePath.includes('..')) {
    throw new Error('Path file tidak valid. Contoh: .gitfile octocat/Hello-World README');
  }

  const branchesToTry = branch ? [branch] : ['main', 'master'];
  for (const br of branchesToTry) {
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(br)}/${encodedPath}`;
    try {
      const res = await fetch(rawUrl, {
        signal: AbortSignal.timeout(15_000),
        headers: { 'User-Agent': HTTP_UA },
      });
      if (!res.ok) continue;
      const arr = await res.arrayBuffer();
      if (arr.byteLength > 15 * 1024 * 1024) {
        throw new Error('Ukuran file melebihi batas 15 MB.');
      }
      const buffer = Buffer.from(arr);
      const fileName = path.basename(filePath) || 'file.txt';
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const isText =
        ct.startsWith('text/') ||
        /json|javascript|xml|yaml|markdown|svg/.test(ct) ||
        /\.(txt|md|json|js|ts|tsx|jsx|html|htm|css|py|lua|luau|yml|yaml|env\.example|sh|sql|toml|xml|csv)$/i.test(fileName);
      return {
        owner,
        repo,
        branch: br,
        filePath,
        fileName,
        rawUrl,
        sizeBytes: buffer.length,
        buffer,
        isText,
      };
    } catch (err) {
      if (err instanceof Error && err.message.includes('15 MB')) throw err;
    }
  }

  throw new Error(`File "${filePath}" tidak ditemukan di ${owner}/${repo} (branch: ${branch || 'main/master'}).`);
}

