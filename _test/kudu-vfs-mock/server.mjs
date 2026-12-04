#!/usr/bin/env node
import http from 'node:http';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, realpath, rename, rm, stat, lstat, unlink } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MIME_TYPES = new Map([
  ['.css', 'text/css; charset=utf-8'], ['.csv', 'text/csv; charset=utf-8'],
  ['.gif', 'image/gif'], ['.htm', 'text/html; charset=utf-8'], ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'], ['.jpeg', 'image/jpeg'], ['.jpg', 'image/jpeg'], ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.md', 'text/markdown; charset=utf-8'], ['.pdf', 'application/pdf'],
  ['.png', 'image/png'], ['.svg', 'image/svg+xml'], ['.txt', 'text/plain; charset=utf-8'], ['.webp', 'image/webp'],
  ['.xml', 'application/xml'], ['.zip', 'application/zip'],
]);

function usage() {
  return `Usage: node server.mjs --root <dir> --user <name> --password <secret> [options]\n\n` +
    `Options: --port <number> --host <address> --range on|off --delay <ms> --max-upload <bytes>\n` +
    `Credentials may instead come from KUDU_MOCK_USER and KUDU_MOCK_PASSWORD.`;
}

function parseArgs(argv) {
  const values = { port: 8090, host: '0.0.0.0', range: 'on', delay: 0, maxUpload: Infinity };
  const options = new Map([
    ['--root', 'root'], ['--user', 'user'], ['--password', 'password'], ['--port', 'port'],
    ['--host', 'host'], ['--range', 'range'], ['--delay', 'delay'], ['--max-upload', 'maxUpload'],
  ]);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--help' || argv[i] === '-h') { console.log(usage()); process.exit(0); }
    const key = options.get(argv[i]);
    if (!key || argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`Invalid or incomplete option: ${argv[i]}\n${usage()}`);
    values[key] = argv[++i];
  }
  values.user ??= process.env.KUDU_MOCK_USER;
  values.password ??= process.env.KUDU_MOCK_PASSWORD;
  if (!values.root) throw new Error(`--root is required.\n${usage()}`);
  if (!values.user || !values.password) throw new Error(`Set --user and --password or KUDU_MOCK_USER and KUDU_MOCK_PASSWORD.\n${usage()}`);
  values.port = Number(values.port);
  values.delay = Number(values.delay);
  values.maxUpload = values.maxUpload === Infinity ? Infinity : Number(values.maxUpload);
  if (!Number.isInteger(values.port) || values.port < 0 || values.port > 65535) throw new Error('--port must be between 0 and 65535');
  if (!Number.isFinite(values.delay) || values.delay < 0) throw new Error('--delay must be a non-negative number');
  if (!(values.maxUpload === Infinity || (Number.isSafeInteger(values.maxUpload) && values.maxUpload >= 0))) throw new Error('--max-upload must be a non-negative integer');
  if (!['on', 'off'].includes(values.range)) throw new Error('--range must be on or off');
  return values;
}

const config = parseArgs(process.argv.slice(2));
const root = path.resolve(config.root);
await mkdir(root, { recursive: true });
const realRoot = await realpath(root);

const wait = (ms) => ms ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
const inside = (candidate) => {
  const relative = path.relative(realRoot, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

function resolvePath(decoded) {
  const relative = decoded.replaceAll(/[\\/]/g, path.sep).replace(/^[\\/]+/, '');
  const candidate = path.resolve(realRoot, relative);
  if (!inside(candidate)) throw Object.assign(new Error('Path escapes the configured root'), { status: 400 });
  return candidate;
}

async function assertExistingInside(candidate) {
  const physical = await realpath(candidate);
  if (!inside(physical)) throw Object.assign(new Error('Path escapes the configured root'), { status: 400 });
  return physical;
}

async function assertParentInside(candidate) {
  const parent = await assertExistingInside(path.dirname(candidate));
  if (!(await stat(parent)).isDirectory()) throw Object.assign(new Error('Parent is not a directory'), { status: 409 });
  return parent;
}

async function ensureParentDirectories(candidate) {
  let existing = path.dirname(candidate);
  while (true) {
    try {
      const physical = await assertExistingInside(existing);
      if (!(await stat(physical)).isDirectory()) throw Object.assign(new Error('Parent is not a directory'), { status: 409 });
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
  await mkdir(path.dirname(candidate), { recursive: true });
  await assertParentInside(candidate);
}

function etag(info) {
  return `"${Math.trunc(info.mtimeMs).toString(16)}-${info.size.toString(16)}"`;
}

function contentType(candidate) {
  return MIME_TYPES.get(path.extname(candidate).toLowerCase()) ?? 'application/octet-stream';
}

function json(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...headers });
  res.end(body);
}

function sameSecret(actual, expected) {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function authorized(req) {
  const header = req.headers.authorization ?? '';
  if (/^Bearer\s/i.test(header)) return false;
  const match = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if (!match) return false;
  let decoded;
  try { decoded = Buffer.from(match[1], 'base64').toString('utf8'); } catch { return false; }
  const split = decoded.indexOf(':');
  if (split < 0) return false;
  return sameSecret(decoded.slice(0, split), config.user) && sameSecret(decoded.slice(split + 1), config.password);
}

async function respond(req, res, status, body, headers = {}) {
  await wait(config.delay);
  const outgoing = { ...headers };
  if (body !== undefined) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    outgoing['Content-Length'] ??= data.length;
    res.writeHead(status, outgoing);
    res.end(req.method === 'HEAD' ? undefined : data);
  } else {
    res.writeHead(status, outgoing);
    res.end();
  }
}

function vfsRoute(req) {
  const rawPath = (req.url ?? '/').split('?', 1)[0];
  const prefix = '/api/vfs/';
  if (!rawPath.startsWith(prefix) && rawPath !== '/api/vfs') throw Object.assign(new Error('Not found'), { status: 404 });
  let decoded;
  try { decoded = decodeURIComponent(rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : ''); }
  catch { throw Object.assign(new Error('Malformed URL path'), { status: 400 }); }
  if (decoded.includes('\0')) throw Object.assign(new Error('Invalid path'), { status: 400 });
  return { decoded, folderHint: decoded.endsWith('/') };
}

function hrefFor(req, childPath, isDirectory) {
  const relative = path.relative(realRoot, childPath).split(path.sep).filter(Boolean).map(encodeURIComponent).join('/');
  const suffix = isDirectory ? '/' : '';
  return `http://${req.headers.host ?? `${config.host}:${config.port}`}/api/vfs/${relative}${suffix}`;
}

async function listDirectory(req, res, directory) {
  const physical = await assertExistingInside(directory);
  const info = await stat(physical);
  if (!info.isDirectory()) return respond(req, res, 404, 'Not found');
  const names = await readdir(physical);
  const entries = [];
  for (const name of names) {
    const child = path.join(physical, name);
    const childInfo = await lstat(child);
    if (childInfo.isSymbolicLink()) continue;
    const isDirectory = childInfo.isDirectory();
    entries.push({
      name,
      size: childInfo.size,
      mtime: childInfo.mtime.toISOString(),
      crtime: childInfo.birthtime.toISOString(),
      mime: isDirectory ? 'inode/directory' : contentType(child),
      href: hrefFor(req, child, isDirectory),
      path: child,
    });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return respond(req, res, 200, JSON.stringify(entries), { 'Content-Type': 'application/json; charset=utf-8' });
}

async function getFile(req, res, file, method) {
  const physical = await assertExistingInside(file);
  const info = await stat(physical);
  if (info.isDirectory()) return listDirectory(req, res, physical);
  if (!info.isFile()) return respond(req, res, 404, 'Not found');
  const tag = etag(info);
  const headers = { 'Content-Type': contentType(physical), 'Content-Length': info.size, ETag: tag, 'Last-Modified': info.mtime.toUTCString(), 'Accept-Ranges': config.range === 'on' ? 'bytes' : 'none' };
  let start = 0;
  let end = info.size - 1;
  let status = 200;
  const rangeHeader = config.range === 'on' ? req.headers.range : undefined;
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match || (!match[1] && !match[2]) || info.size === 0) {
      return respond(req, res, 416, undefined, { 'Content-Range': `bytes */${info.size}`, ETag: tag });
    }
    if (!match[1]) {
      const suffix = Number(match[2]);
      if (!suffix) return respond(req, res, 416, undefined, { 'Content-Range': `bytes */${info.size}`, ETag: tag });
      start = Math.max(0, info.size - suffix);
    } else {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), info.size - 1);
    }
    if (!Number.isSafeInteger(start) || start >= info.size || end < start) return respond(req, res, 416, undefined, { 'Content-Range': `bytes */${info.size}`, ETag: tag });
    status = 206;
    headers['Content-Length'] = end - start + 1;
    headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
  }
  await wait(config.delay);
  res.writeHead(status, headers);
  if (method === 'HEAD') return res.end();
  const stream = createReadStream(physical, { start, end });
  stream.on('error', (error) => { if (!res.headersSent) json(res, 500, { error: error.message }); else res.destroy(error); });
  stream.pipe(res);
}

async function matchExistingFile(req, file) {
  let info;
  try {
    await assertExistingInside(file);
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!info.isFile()) throw Object.assign(new Error('Expected a file'), { status: 409 });
  const current = etag(info);
  const condition = req.headers['if-match'];
  if (!condition || (condition !== '*' && condition !== current)) throw Object.assign(new Error('If-Match required or does not match'), { status: 412 });
  return current;
}

async function putFile(req, res, file) {
  const currentTag = await matchExistingFile(req, file);
  if (req.headers['content-length'] !== undefined && Number(req.headers['content-length']) > config.maxUpload) {
    req.resume();
    return respond(req, res, 413, 'Upload too large');
  }
  await ensureParentDirectories(file);
  const temporary = path.join(path.dirname(file), `.kudu-vfs-mock-${randomUUID()}.tmp`);
  let bytes = 0;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > config.maxUpload) callback(Object.assign(new Error('Upload too large'), { status: 413 }));
      else callback(null, chunk);
    },
  });
  try {
    await pipeline(req, limiter, createWriteStream(temporary, { flags: 'wx' }));
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    if (error.status === 413 || bytes > config.maxUpload) {
      return respond(req, res, 413, 'Upload too large');
    }
    throw error;
  }
  const info = await stat(file);
  return respond(req, res, currentTag ? 204 : 201, undefined, { ETag: etag(info) });
}

async function putFolder(req, res, folder) {
  try {
    const physical = await assertExistingInside(folder);
    if (!(await stat(physical)).isDirectory()) return respond(req, res, 409, 'A file already exists at this path');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await ensureParentDirectories(folder);
  await mkdir(folder, { recursive: true });
  return respond(req, res, 201, undefined);
}

async function requireEmptyBody(req) {
  let empty = true;
  for await (const chunk of req) if (chunk.length) empty = false;
  return empty;
}

async function deleteFile(req, res, file) {
  await matchExistingFile(req, file);
  await unlink(file);
  return respond(req, res, 200, undefined);
}

async function deleteFolder(req, res, folder, url) {
  const physical = await assertExistingInside(folder);
  if (physical === realRoot) return respond(req, res, 409, 'The configured root cannot be deleted');
  if (!(await stat(physical)).isDirectory()) return respond(req, res, 404, 'Not found');
  const recursive = new URL(url, 'http://kudu-mock').searchParams.get('recursive') === 'true';
  if (!recursive && (await readdir(physical)).length > 0) return respond(req, res, 409, 'Folder is not empty');
  await rm(physical, { recursive, force: false });
  return respond(req, res, 200, undefined);
}

async function handle(req, res) {
  if (!authorized(req)) return respond(req, res, 401, 'Unauthorized', { 'WWW-Authenticate': 'Basic realm="kudu-mock"', 'Content-Type': 'text/plain; charset=utf-8' });
  if (!['GET', 'HEAD', 'PUT', 'DELETE'].includes(req.method)) return respond(req, res, 405, 'Method not allowed', { Allow: 'GET, HEAD, PUT, DELETE' });
  const { decoded, folderHint } = vfsRoute(req);
  const target = resolvePath(decoded);
  if (req.method === 'GET' || req.method === 'HEAD') return getFile(req, res, target, req.method);
  if (req.method === 'PUT') {
    if (folderHint) {
      if (!(await requireEmptyBody(req))) return respond(req, res, 400, 'Folder PUT body must be empty');
      return putFolder(req, res, target);
    }
    return putFile(req, res, target);
  }
  if (folderHint) return deleteFolder(req, res, target, req.url ?? '/');
  return deleteFile(req, res, target);
}

const server = http.createServer(async (req, res) => {
  const started = performance.now();
  const logPath = (req.url ?? '/').split('?', 1)[0];
  res.on('finish', () => console.log(`${req.method} ${logPath} ${res.statusCode} ${(performance.now() - started).toFixed(1)}ms`));
  try {
    await handle(req, res);
  } catch (error) {
    const status = error.status ?? (error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : error.code === 'EEXIST' || error.code === 'ENOTEMPTY' ? 409 : 500);
    if (res.headersSent) return res.destroy(error);
    await respond(req, res, status, status >= 500 ? 'Internal server error' : error.message, { 'Content-Type': 'text/plain; charset=utf-8' });
  }
});

server.listen(config.port, config.host, () => {
  const address = server.address();
  console.log(`Kudu VFS mock listening at http://${config.host}:${address.port}/api/vfs/ (root: ${realRoot})`);
});
