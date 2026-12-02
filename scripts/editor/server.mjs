import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv, promisify } from 'node:util';
import { publish, publishTarget } from './publish.mjs';
import { gitInfo, gitSync } from './git.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const dataPath = path.join(root, 'src/data/photos.json');
const groupsPath = path.join(root, 'src/data/album-sections.json');
const assets = path.join(root, 'public/photos');
const originals = path.join(root, 'originals');
const trash = path.join(root, '.album-editor-trash');
const port = Number(process.env.ALBUM_EDITOR_PORT || 4324);
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
let queue = Promise.resolve();
let publishEnv = process.env;
let target;
let publishing = false;
let pushing = false;

async function transaction(callback) {
  const undo = [];
  const tx = {
    async write(file, value) {
      const old = await fs.readFile(file);
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n');
        await fs.rename(temp, file);
      } finally {
        await fs.rm(temp, { force: true });
      }
      undo.push(() => fs.writeFile(file, old));
    },
    async move(from, to, optional = false) {
      await fs.mkdir(path.dirname(to), { recursive: true });
      try {
        await fs.rename(from, to);
        undo.push(() => fs.rename(to, from));
      } catch (error) {
        if (!optional || error.code !== 'ENOENT') throw error;
      }
    },
  };
  try {
    return await callback(tx);
  } catch (error) {
    for (const rollback of undo.reverse()) await rollback();
    throw error;
  }
}

function required(value, label, min = 1) {
  const text = String(value ?? '').trim();
  if (text.length < min || text.length > 120) throw new Error(`${label}需要 ${min}–120 个字。`);
  return text;
}

async function ingest(request, category, data, groups) {
  const ext = path.extname(String(request.filename)).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp', '.tiff', '.tif'].includes(ext)) throw new Error('请选择 JPG、PNG、WebP 或 TIFF 图片。');
  const bytes = Buffer.from(String(request.image ?? ''), 'base64');
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('单张照片必须小于 20 MB。');
  const stem = randomUUID();
  const filename = stem + (ext === '.tif' ? '.tiff' : ext);
  const staging = path.join(root, '.album-editor-staging');
  await fs.mkdir(staging, { recursive: true, mode: 0o700 });
  const scratch = await fs.mkdtemp(path.join(staging, 'upload-'));
  try {
    const source = path.join(scratch, 'originals', category, filename);
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.mkdir(path.join(scratch, 'src/data'), { recursive: true });
    await fs.mkdir(path.join(scratch, 'scripts'));
    await fs.symlink(path.join(root, 'node_modules'), path.join(scratch, 'node_modules'), 'dir');
    for (const script of ['process-photos.mjs', 'validate-photos.mjs']) {
      await fs.copyFile(path.join(root, 'scripts', script), path.join(scratch, 'scripts', script));
    }
    await fs.writeFile(path.join(scratch, 'src/data/photos.json'), JSON.stringify({ categories: data.categories, photos: [] }));
    await fs.writeFile(source, bytes, { mode: 0o600 });
    await run('exiftool', ['-overwrite_original', '-all=', '-tagsFromFile', '@', '-DateTimeOriginal', '-CreateDate', '-Orientation', '-ICC_Profile', source]);
    await run(process.execPath, [path.join(scratch, 'scripts/process-photos.mjs')], { timeout: 120000 });
    const generated = await readJson(path.join(scratch, 'src/data/photos.json'));
    if (generated.photos.length !== 1) throw new Error('无法读取这张图片。');
    const photo = generated.photos[0];
    applyPhoto(photo, request, groups);
    data.photos.push(photo);
    await transaction(async (tx) => {
      await tx.move(source, path.join(originals, category, filename));
      await tx.move(path.join(scratch, 'public/photos', category, stem), path.join(assets, category, stem));
      await tx.write(dataPath, data);
      await tx.write(groupsPath, groups);
      await validateLibrary();
    });
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

function applyPhoto(photo, request, groups) {
  photo.title = required(request.title, '标题');
  photo.alt = required(request.alt, '画面描述', 4);
  photo.description = String(request.description ?? '').trim().slice(0, 5000);
  const options = groups[photo.category] ?? [];
  const group = options.find(({ id }) => id === request.group);
  if (request.group && !group) throw new Error('这个分组已不存在。');
  for (const section of options) {
    if (section !== group) section.photoIds = section.photoIds.filter((id) => id !== photo.id);
  }
  if (group && !group.photoIds.includes(photo.id)) group.photoIds.push(photo.id);
}

export async function mutate(request) {
  const [data, groups] = await Promise.all([readJson(dataPath), readJson(groupsPath)]);
  const { action, category } = request;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(category) || !data.categories.some(({ slug }) => slug === category)) throw new Error('请选择有效的相册。');
  if (action === 'upload') return ingest(request, category, data, groups);
  if (action === 'group' || action === 'remove-group') {
    const sections = groups[category] ??= [];
    const group = sections.find(({ id }) => id === request.id);
    if (request.id && !group) throw new Error('这个分组已不存在。');
    if (action === 'remove-group') {
      if (!group) throw new Error('请选择分组。');
      groups[category] = sections.filter((section) => section !== group);
    } else {
      const fields = {
        title: required(request.title, '分组标题'),
        description: String(request.description ?? '').trim().slice(0, 5000),
        reflection: String(request.reflection ?? '').trim().slice(0, 5000),
      };
      if (group) Object.assign(group, fields);
      else sections.push({ id: randomUUID(), ...fields, photoIds: [] });
    }
    return transaction((tx) => tx.write(groupsPath, groups));
  }
  const photo = data.photos.find(({ category: slug, id }) => slug === category && id === request.id);
  if (!photo) throw new Error('这张照片已不存在。');
  if (action === 'edit') {
    applyPhoto(photo, request, groups);
    return transaction(async (tx) => {
      await tx.write(dataPath, data);
      await tx.write(groupsPath, groups);
      await validateLibrary();
    });
  }
  if (action !== 'remove') throw new Error('未知操作。');
  const stem = photo.id.slice(category.length + 1);
  if (!stem || stem === '.' || stem === '..' || path.basename(stem) !== stem || !photo.filename || path.basename(photo.filename) !== photo.filename) throw new Error('照片的存储路径有误。');
  const archive = path.join(trash, randomUUID());
  data.photos = data.photos.filter((entry) => entry !== photo);
  for (const group of groups[category] ?? []) group.photoIds = group.photoIds.filter((id) => id !== photo.id);
  return transaction(async (tx) => {
    await tx.move(path.join(originals, category, photo.filename), path.join(archive, 'original', photo.filename), true);
    await tx.move(path.join(assets, category, stem), path.join(archive, 'images'), true);
    await fs.writeFile(path.join(archive, 'record.json'), JSON.stringify(photo, null, 2));
    await tx.write(dataPath, data);
    await tx.write(groupsPath, groups);
  });
}

async function validateLibrary() {
  await run(process.execPath, [path.join(root, 'scripts/validate-photos.mjs')]);
}

async function body(req) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 28 * 1024 * 1024) throw new Error('请求太大。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function start() {
  try {
    const local = parseEnv(await fs.readFile(path.join(root, '.env'), 'utf8'));
    const keys = ['ALBUM_PAGES_PROJECT', 'ALBUM_PAGES_BRANCH', 'ALBUM_PUBLIC_URL', 'ALBUM_WRANGLER'];
    publishEnv = { ...Object.fromEntries(keys.map((key) => [key, local[key]])), ...process.env };
    for (const key of keys) if (publishEnv[key] === undefined) delete publishEnv[key];
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  target = publishTarget(publishEnv);
  const page = await fs.readFile(new URL('./index.html', import.meta.url));
  const client = await fs.readFile(new URL('./client.js', import.meta.url));
  createServer(async (req, res) => {
    const send = (status, type, content) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob:; frame-ancestors 'none'" });
      res.end(content);
    };
    const json = (status, value) => send(status, 'application/json; charset=utf-8', JSON.stringify(value));
    if (req.headers.host !== host) return json(403, { error: '请通过本机编辑器打开。' });
    try {
      if (req.method === 'GET') {
        if (req.url === '/') return send(200, 'text/html; charset=utf-8', page);
        if (req.url === '/client.js') return send(200, 'text/javascript; charset=utf-8', client);
        if (req.url === '/api/publish') return json(200, { target, publishing });
        if (req.url === '/api/git') {
          await queue;
          return json(200, { ...(await gitInfo(root)), pushing });
        }
        if (req.url === '/api/library') {
          await queue;
          const [data, groups] = await Promise.all([readJson(dataPath), readJson(groupsPath)]);
          return json(200, { ...data, groups });
        }
        const image = /^\/photos\/([a-z0-9-]+)\/([^/]+)\/(w(?:400|800|1600)\.(avif|webp))$/.exec(req.url);
        if (image) {
          const [, category, part, file, format] = image;
          const stem = decodeURIComponent(part);
          if (stem !== '.' && stem !== '..' && path.basename(stem) === stem) {
            return send(200, `image/${format}`, await fs.readFile(path.join(assets, category, stem, file)));
          }
        }
      }
      if (req.method === 'POST' && req.url === '/api/publish') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        const request = await body(req);
        if (!target || request?.confirm !== target.project) return json(400, { error: '请确认已配置的 Pages 项目。' });
        if (publishing) return json(409, { error: '已有发布任务正在执行。' });
        publishing = true;
        const work = queue.then(() => publish(root, target, { env: publishEnv }));
        queue = work.catch(() => {});
        try {
          return json(200, await work);
        } finally {
          publishing = false;
        }
      }
      if (req.method === 'POST' && req.url === '/api/git') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        const request = await body(req);
        if (publishing) return json(409, { error: '正在发布，请等发布结束后再推送。' });
        if (pushing) return json(409, { error: '已有推送任务正在执行。' });
        pushing = true;
        const work = queue.then(() => gitSync(root, { message: request?.message, env: publishEnv }));
        queue = work.catch(() => {});
        try {
          return json(200, await work);
        } finally {
          pushing = false;
        }
      }
      if (req.method === 'POST' && req.url === '/api/library') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(403, { error: '请从编辑器页面提交。' });
        const request = await body(req);
        if (publishing) return json(409, { error: '正在发布，请等发布结束后保存。' });
        const work = queue.then(() => mutate(request));
        queue = work.catch(() => {});
        await work;
        return json(200, { ok: true });
      }
      return json(404, { error: '页面不存在。' });
    } catch (error) {
      const message = error.stderr ? '照片处理失败，请确认图片格式和本机 ExifTool。' : error.message;
      return json(400, { error: message });
    }
  }).listen(port, '127.0.0.1', () => {
    console.log(`相册编辑器：${origin}/`);
    if (process.platform === 'darwin' && process.env.ALBUM_EDITOR_OPEN === '1') execFile('open', [`${origin}/`], () => {});
  });

}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) await start();
