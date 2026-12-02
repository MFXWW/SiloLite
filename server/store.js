'use strict';

/**
 * 对话与图片的本地磁盘存储（由本地服务负责）。
 *
 *   data/chats.json   对话（图片只存文件 id，不存 base64）
 *   data/images/<id>  图片文件（jpg/png/webp/gif）
 *
 * 保存时会把内嵌的 data URL 自动落盘并替换为文件 id（兼容旧版 localStorage / 备份导入），
 * 并清理不再被任何消息引用的图片文件。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./config');

const IMAGES_DIR = path.join(DATA_DIR, 'images');
const CHATS_PATH = path.join(DATA_DIR, 'chats.json');

const MAX_CHATS = 500;
const MAX_MESSAGES = 3000;
const MAX_IMAGES_PER_MESSAGE = 6;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const IMAGE_ID_RE = /^[a-f0-9]{16,64}\.(?:png|jpe?g|webp|gif)$/i;

function ensureDirs() {
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
}

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/* ---------------- 图片 ---------------- */

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) return null;
  const sub = m[1].toLowerCase();
  const ext = sub === 'jpeg' || sub === 'jpg' ? '.jpg' : `.${sub}`;
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
  return { ext, buffer: buf };
}

/** 把 data URL 写成文件，返回文件名 */
function saveImageDataUrl(dataUrl) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return '';
  try {
    ensureDirs();
    const id = crypto.randomBytes(12).toString('hex') + parsed.ext;
    fs.writeFileSync(path.join(IMAGES_DIR, id), parsed.buffer);
    return id;
  } catch (e) {
    console.error('[store] 图片写入失败:', e.message);
    return '';
  }
}

function isImageId(value) {
  return typeof value === 'string' && IMAGE_ID_RE.test(value);
}

function imagePath(id) {
  return isImageId(id) ? path.join(IMAGES_DIR, id) : '';
}

/** 读磁盘图片并转回 data URL（给视觉模型用） */
function readImageDataUrl(id) {
  if (!isImageId(id)) return '';
  try {
    const buf = fs.readFileSync(path.join(IMAGES_DIR, id));
    const mime = EXT_MIME[path.extname(id).toLowerCase()] || 'application/octet-stream';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

/* ---------------- 对话 ---------------- */

function readChats() {
  try {
    const raw = fs.readFileSync(CHATS_PATH, 'utf8').replace(/^\uFEFF/, '');
    const j = JSON.parse(raw);
    if (Array.isArray(j)) return j;
    if (j && Array.isArray(j.chats)) return j.chats;
  } catch {}
  return [];
}

/** 图片引用：已有文件名直接用；旧数据里的 data URL 落盘后返回文件名 */
function normalizeImageRef(ref) {
  if (isImageId(ref)) return ref;
  if (typeof ref === 'string' && /^data:image\//i.test(ref.trim())) return saveImageDataUrl(ref);
  return '';
}

function normalizeChats(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const c of raw.slice(0, MAX_CHATS)) {
    if (!c || typeof c !== 'object' || !Array.isArray(c.messages)) continue;
    const chat = { ...c, id: String(c.id || crypto.randomBytes(8).toString('hex')) };
    const messages = [];
    for (const m of c.messages.slice(0, MAX_MESSAGES)) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      const msg = { ...m, content: typeof m.content === 'string' ? m.content : '' };
      if (m.role === 'user' && Array.isArray(m.images)) {
        const images = [];
        for (const ref of m.images.slice(0, MAX_IMAGES_PER_MESSAGE)) {
          const id = normalizeImageRef(ref);
          if (id && !images.includes(id)) images.push(id);
        }
        if (images.length) msg.images = images;
        else delete msg.images;
      } else {
        delete msg.images;
      }
      messages.push(msg);
    }
    chat.messages = messages;
    out.push(chat);
  }
  return out;
}

/** 删除没有被任何会话引用的图片文件 */
function gcImages(chats) {
  try {
    const keep = new Set();
    for (const c of chats) {
      for (const m of c.messages) {
        if (Array.isArray(m.images)) m.images.forEach((id) => keep.add(id));
      }
    }
    for (const f of fs.readdirSync(IMAGES_DIR)) {
      if (isImageId(f) && !keep.has(f)) {
        try {
          fs.unlinkSync(path.join(IMAGES_DIR, f));
        } catch {}
      }
    }
  } catch {}
}

function writeChats(raw) {
  const chats = normalizeChats(raw);
  ensureDirs();
  atomicWrite(CHATS_PATH, JSON.stringify(chats, null, 2));
  gcImages(chats);
  return chats;
}

module.exports = {
  CHATS_PATH,
  IMAGES_DIR,
  readChats,
  writeChats,
  normalizeChats,
  saveImageDataUrl,
  readImageDataUrl,
  imagePath,
  isImageId,
};
