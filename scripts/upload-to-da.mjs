#!/usr/bin/env node
/**
 * DA content upload — the runbook §2 fix path (docs/day1-acceptance-runbook.md)
 * as a single command. Uploads every file under `content/` (pages `*.html`,
 * `data/*.json` sheets, the `config/wiring.json` multi-sheet) to the DA source
 * bus preserving paths, verifies each write byte-for-byte (GET-back + diff —
 * fails loudly on mismatch, the multi-sheet degradation risk from runbook §2),
 * then triggers the Admin preview for the uploaded paths and prints a
 * per-file PASS/FAIL summary.
 *
 * Reuses the PROVEN write path from tools/sidekick/wiring/wiring-studio.js
 * (sourceUrl / previewUrl / normalizePath / detectBackend / siteConfigUrl):
 *
 *   source bus  hlx5 (da-admin):   POST https://admin.da.live/source/{org}/{site}/{path}
 *                                  multipart/form-data, field `data` (Blob w/ content type)
 *             hlx6 (Source Bus):   POST https://api.aem.live/{org}/sites/{site}/source/{path}
 *                                  raw body + Content-Type
 *   preview     hlx5:              POST https://admin.hlx.page/preview/{org}/{site}/{branch}/*
 *             hlx6:                POST https://api.aem.live/{org}/sites/{site}/preview/
 *                                  body { paths: [normalized], forceAsync: true, forceUpdate: true }
 *
 * Backend detection follows the repo convention (wiring-studio detectBackendAsync):
 * GET https://api.aem.live/{org}/sites/{site}/config.json — a 404 (no config) is
 * Helix 5; `content.source.url` starting with api.aem.live is Helix 6. On a
 * network failure detection defaults to hlx5 (the runbook/badvision convention)
 * with a loud note.
 *
 * Zero dependencies (node >= 18, global fetch/FormData/Blob). Credential: an
 * IMS user access token (Bearer JWT) for an org member, via --token or the
 * DA_TOKEN env var — never hardcoded, never written to the repo.
 *
 * Usage:
 *   node scripts/upload-to-da.mjs --org badvision --site smb-eds-template \
 *     [--branch main] [--token <IMS JWT>] [--dry-run]
 *
 * --dry-run detects the backend (read-only GET) and prints the planned
 * uploads + endpoints. It performs NO writes (no source POST, no preview).
 *
 * Exit code: 0 only when every file uploaded AND verified AND the preview
 * triggered; 2 on usage/credential errors; 1 on any upload/verify/preview fail.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detectBackend,
  normalizePath,
  previewUrl,
  siteConfigUrl,
  sourceUrl,
} from '../tools/sidekick/wiring/wiring-studio.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTENT_DIR = join(REPO_ROOT, 'content');
const FETCH_TIMEOUT_MS = 30_000;

/* ------------------------------ CLI ------------------------------------ */

function usage() {
  console.log(`usage: node scripts/upload-to-da.mjs --org <org> --site <site> [options]

Uploads every file under content/ to the DA source bus (paths preserved),
verifies each write byte-for-byte (GET-back + diff), then triggers the Admin
preview for the uploaded paths. Reuses the proven write path from
tools/sidekick/wiring/wiring-studio.js (runbook §2 fix path).

options:
  --org <org>        DA org (e.g. badvision)                  [required]
  --site <site>      DA site / workspace                       [required]
  --branch <ref>     branch used in the hlx5 preview URL      [default: main]
  --token <jwt>      IMS user access token (Bearer). Prefer the
                     DA_TOKEN env var; a token passed here is
                     only sent in request headers, never stored.
  --dry-run          detect the backend (read-only GET) and print the
                     planned uploads + endpoints. NO writes.
  -h, --help         show this help

credential: an IMS user access token for a member of the org (runbook §2),
via --token or the DA_TOKEN environment variable. Never hardcode it.`);
}

function parseArgs(argv) {
  const opts = { org: null, site: null, branch: 'main', token: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      return v;
    };
    switch (a) {
      case '--org': opts.org = next(); break;
      case '--site': opts.site = next(); break;
      case '--branch': opts.branch = next(); break;
      case '--token': opts.token = next(); break;
      case '--dry-run': opts.dryRun = true; break;
      case '-h': case '--help': usage(); process.exit(0); break;
      default: throw new Error(`unknown option: ${a}`);
    }
  }
  return opts;
}

/* --------------------------- helpers ----------------------------------- */

/** Recursively list files under `dir` as content-relative paths, sorted. */
async function listContentFiles(dir) {
  const out = [];
  async function walk(abs, rel) {
    const entries = await readdir(abs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const relP = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(abs, e.name), relP);
      else if (e.isFile()) out.push(relP);
    }
  }
  await walk(dir, '');
  return out;
}

function contentTypeFor(daPath) {
  if (daPath.endsWith('.html')) return 'text/html';
  if (daPath.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

function isMultiSheet(text) {
  try {
    const j = JSON.parse(text);
    return Boolean(j && j[':type'] === 'multi-sheet');
  } catch { return false; }
}

function timedFetch(url, init) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

/**
 * hlx5-vs-hlx6 detection per the repo convention (wiring-studio
 * detectBackendAsync): GET the site config.json; 404 → hlx5;
 * content.source.url on api.aem.live → hlx6. Read-only. On network failure,
 * default to hlx5 (runbook §2 / badvision convention) with a loud note.
 */
async function detectBackendSafe(org, site, token) {
  const url = siteConfigUrl(org, site);
  try {
    let res = await timedFetch(url, { headers: { Accept: 'application/json' } });
    // Best-effort auth retry if the site requires it for config reads
    // (wiring-studio detectBackendAsync).
    if ((res.status === 401 || res.status === 403) && token) {
      res = await timedFetch(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      });
    }
    if (res.status === 404) return { backend: 'hlx5', note: `${url} → 404 (no config) → Helix 5` };
    if (!res.ok) return { backend: 'hlx5', note: `${url} → HTTP ${res.status} (undecidable) → defaulting to Helix 5` };
    let config = null;
    try { config = await res.json(); } catch { config = null; }
    const backend = detectBackend(config);
    return { backend, note: `${url} → ${backend}` };
  } catch (err) {
    return { backend: 'hlx5', note: `detection GET failed (${err.message}) → defaulting to Helix 5 (runbook §2 convention)` };
  }
}

/** One source-bus write (proven path: hlx5 multipart `data` field / hlx6 raw body). */
async function uploadFile(token, backend, org, site, daPath, buf) {
  const url = sourceUrl(backend, org, site, daPath);
  const type = contentTypeFor(daPath);
  const headers = { Authorization: `Bearer ${token}` };
  let init;
  if (backend === 'hlx6') {
    headers['Content-Type'] = type;
    init = { method: 'POST', headers, body: buf };
  } else {
    // hlx5 da-admin: multipart/form-data, field `data` — no manual
    // Content-Type (the runtime sets the multipart boundary).
    const fd = new FormData();
    fd.append('data', new Blob([buf], { type }));
    init = { method: 'POST', headers, body: fd };
  }
  const res = await timedFetch(url, init);
  const detail = await res.text().catch(() => '');
  if (!res.ok) throw new Error(`POST ${url} → HTTP ${res.status}${detail ? ` ${detail.slice(0, 200)}` : ''}`);
  return { url, status: res.status };
}

/** GET the just-written source doc and diff it against the local bytes. */
async function verifyByteForByte(token, backend, org, site, daPath, localBuf) {
  const url = sourceUrl(backend, org, site, daPath);
  const res = await timedFetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`verify GET ${url} → HTTP ${res.status}`);
  const remote = Buffer.from(await res.arrayBuffer());
  if (!remote.equals(localBuf)) {
    throw new Error(
      `verify GET ${url} → body differs from local file `
      + `(${remote.length} vs ${localBuf.length} bytes) — multi-sheet degradation or partial write`,
    );
  }
  return remote.length;
}

/* ------------------------------ main ------------------------------------ */

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (err) { console.error(`upload-to-da: ${err.message}\n`); usage(); return 2; }
  if (!opts.org || !opts.site) {
    console.error('upload-to-da: --org and --site are required\n');
    usage();
    return 2;
  }

  const token = opts.token || process.env.DA_TOKEN || null;
  const files = await listContentFiles(CONTENT_DIR);
  if (!files.length) {
    console.error(`upload-to-da: no files found under ${relative(REPO_ROOT, CONTENT_DIR)}/`);
    return 1;
  }

  // Read every file once — the bytes are both the upload body and the verify baseline.
  const items = [];
  for (const daPath of files) {
    const buf = await readFile(join(CONTENT_DIR, daPath));
    items.push({
      daPath,
      buf,
      type: contentTypeFor(daPath),
      multiSheet: daPath.endsWith('.json') && isMultiSheet(buf.toString('utf8')),
    });
  }

  const { backend, note } = await detectBackendSafe(opts.org, opts.site, token);
  const previewEndpoint = previewUrl(backend, opts.org, opts.site, opts.branch);
  const previewPaths = [...new Set(items.map((it) => normalizePath(it.daPath)))];

  console.log(`upload-to-da — ${opts.dryRun ? 'DRY RUN (no writes)' : 'live upload'}`);
  console.log(`  org: ${opts.org}   site: ${opts.site}   branch: ${opts.branch}`);
  console.log(`  backend: ${backend} — ${note}`);
  console.log('');

  if (opts.dryRun) {
    console.log('planned uploads (POST, DA source bus):');
    for (const it of items) {
      const url = sourceUrl(backend, opts.org, opts.site, it.daPath);
      console.log(`  ${it.daPath}${it.multiSheet ? '  [multi-sheet — byte-for-byte verify]' : ''}`);
      console.log(`    → POST ${url}  (${it.type}, ${it.buf.length} bytes)`);
    }
    console.log('');
    console.log('planned preview (Admin bulk job):');
    console.log(`  POST ${previewEndpoint}`);
    console.log(`  body: { "paths": ${JSON.stringify(previewPaths)}, "forceAsync": true, "forceUpdate": true }`);
    console.log('');
    console.log(`DRY RUN complete — ${items.length} file(s) planned, 0 writes performed `
      + '(backend detection used read-only GETs only).');
    return 0;
  }

  if (!token) {
    console.error('ERROR: a DA credential is required for a live upload.');
    console.error('Set the DA_TOKEN env var (IMS user access token) or pass --token <jwt>. See runbook §2.');
    return 2;
  }

  const results = [];
  for (const it of items) {
    const label = `${it.daPath}${it.multiSheet ? ' [multi-sheet]' : ''}`;
    try {
      const { url, status } = await uploadFile(token, backend, opts.org, opts.site, it.daPath, it.buf);
      const bytes = await verifyByteForByte(token, backend, opts.org, opts.site, it.daPath, it.buf);
      results.push({ ...it, label, ok: true, url, status, bytes });
      console.log(`PASS  ${label} → HTTP ${status} ${url} (GET-back verified, ${bytes} bytes)`);
    } catch (err) {
      results.push({ ...it, label, ok: false, error: err.message });
      console.error(`FAIL  ${label} — ${err.message}`);
    }
  }

  const okItems = results.filter((r) => r.ok);
  if (!okItems.length) {
    console.error('\nNo file uploaded successfully — skipping preview trigger.');
    return 1;
  }

  // Preview for the uploaded paths (runbook §2 step 2; triggerPreview contract:
  // Authorization + x-content-source-authorization + JSON body, forceUpdate for
  // first-time content).
  try {
    const paths = [...new Set(okItems.map((r) => normalizePath(r.daPath)))];
    const res = await timedFetch(previewEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-content-source-authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ paths, forceAsync: true, forceUpdate: true }),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw new Error(`HTTP ${res.status}${text ? ` ${text.slice(0, 200)}` : ''}`);
    let jobUrl = null;
    try { jobUrl = (JSON.parse(text).links || {}).self || null; } catch { /* no job link returned */ }
    console.log(`\nPREVIEW triggered for ${paths.length} path(s): POST ${previewEndpoint} → HTTP ${res.status}${jobUrl ? ` (job: ${jobUrl})` : ''}`);
  } catch (err) {
    console.error(`\nFAIL  preview trigger — ${err.message}`);
    return 1;
  }

  const failed = results.length - okItems.length;
  console.log(`\nSummary: ${okItems.length}/${results.length} file(s) uploaded + verified${failed ? `, ${failed} FAILED` : ''}.`);
  return failed ? 1 : 0;
}

main()
  .then((code) => { process.exit(code); })
  .catch((err) => { console.error(`upload-to-da: ${err.stack || err.message}`); process.exit(1); });