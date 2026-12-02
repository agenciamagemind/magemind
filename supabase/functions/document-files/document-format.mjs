import {crc32, imageLimits, inspectImage, MediaError, MiB} from '../media-files/image-format.js';

const defaultError = 'Arquivo inválido. Use PDF, JPG, PNG, WebP, TXT, CSV, DOCX, XLSX ou PPTX.';
const invalid = () => new MediaError(defaultError);
const office = {
  docx: ['wordprocessingml.document', 'word/document.xml'],
  xlsx: ['spreadsheetml.sheet', 'xl/workbook.xml'],
  pptx: ['presentationml.presentation', 'ppt/presentation.xml']
};
const officePrefix = 'application/vnd.openxmlformats-officedocument.';
const utf8 = new TextDecoder('utf-8', {fatal: true});
const mimeByExtension = {
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp'
};

async function readZipEntry(bytes, entry, keep) {
  let size = 0, crc = 0;
  const decoded = keep ? new Uint8Array(entry.size) : null;
  const reader = new Blob([bytes]).stream()
    .pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (size + value.length > entry.size) throw invalid();
      decoded?.set(value, size);
      crc = crc32(value, crc);
      size += value.length;
    }
    if (size !== entry.size || crc !== entry.crc) throw invalid();
    return decoded;
  } catch {
    await reader.cancel().catch(() => {});
    throw invalid();
  } finally {
    reader.releaseLock();
  }
}

async function validateOffice(bytes, extension) {
  const view = new DataView(bytes.buffer);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557)) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
    end--;
  }
  if (end < Math.max(0, bytes.length - 65557) || u32(0) !== 0x04034b50) throw invalid();
  const count = u16(end + 10), directory = u32(end + 16);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || !count || count > 1024 || directory + u32(end + 12) !== end) throw invalid();

  const entries = new Map();
  let offset = directory, total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) throw invalid();
    const flag = u16(offset + 8), method = u16(offset + 10);
    const crc = u32(offset + 16), length = u32(offset + 20), size = u32(offset + 24);
    const nameLength = u16(offset + 28), local = u32(offset + 42);
    const next = offset + 46 + nameLength + u16(offset + 30) + u16(offset + 32);
    total += size;
    if (next > end || !nameLength || nameLength > 300 || (flag & ~0x080e) || ![0, 8].includes(method) ||
        u16(offset + 34) || local + 30 > directory || total > 40 * MiB || size > 16 * MiB) throw invalid();
    const name = utf8.decode(bytes.subarray(offset + 46, offset + 46 + nameLength)).toLowerCase();
    if (!/^[a-z0-9_.%[\]/ -]+$/i.test(name) || name.startsWith('/') || name.includes('//') ||
        name.split('/').some(part => part === '..' || part === '.') || entries.has(name) ||
        /vbaproject|(?:^|\/)(?:activex|embeddings)(?:\/|$)/.test(name)) throw invalid();
    if (u32(local) !== 0x04034b50 || u16(local + 6) !== flag || u16(local + 8) !== method ||
        u16(local + 26) !== nameLength) throw invalid();
    const start = local + 30 + nameLength + u16(local + 28), stop = start + length;
    if (stop > directory || utf8.decode(bytes.subarray(local + 30, local + 30 + nameLength)).toLowerCase() !== name) throw invalid();
    let localEnd = stop;
    if (flag & 8) {
      if (stop + 12 > directory) throw invalid();
      const info = stop + (u32(stop) === 0x08074b50 ? 4 : 0);
      if (info + 12 > directory || u32(info) !== crc || u32(info + 4) !== length || u32(info + 8) !== size) throw invalid();
      localEnd = info + 12;
    } else if (u32(local + 14) !== crc || u32(local + 18) !== length || u32(local + 22) !== size) {
      throw invalid();
    }
    entries.set(name, {local, localEnd, start, stop, method, size, crc});
    offset = next;
  }
  const [family, mainPath] = office[extension];
  if (offset !== end || !entries.has(mainPath) || !entries.has('[content_types].xml')) throw invalid();
  let previous = 0;
  for (const entry of [...entries.values()].sort((a, b) => a.local - b.local)) {
    if (entry.local !== previous) throw invalid();
    previous = entry.localEnd;
  }
  if (previous !== directory) throw invalid();

  for (const [name, entry] of entries) {
    const manifest = name === '[content_types].xml';
    if (manifest && entry.size > MiB) throw invalid();
    const payload = bytes.subarray(entry.start, entry.stop);
    let content;
    if (entry.method === 0) {
      if (payload.length !== entry.size || crc32(payload) !== entry.crc) throw invalid();
      content = payload;
    } else {
      content = await readZipEntry(payload, entry, manifest);
    }
    if (manifest) {
      const xml = utf8.decode(content);
      if (!xml.includes(officePrefix + family + '.main+xml') || /<!DOCTYPE|<!ENTITY|macroenabled|vbaproject|activex|oleobject/i.test(xml)) throw invalid();
    }
  }
  return officePrefix + family;
}

export async function validateDocument(file) {
  const extension = String(file.name).split('.').at(-1).toLowerCase();
  const mime = mimeByExtension[extension];
  if (mime?.startsWith('image/')) {
    const image = await inspectImage(file, imageLimits.document, {verifyPixels: true});
    if (image.type !== mime) throw invalid();
    return image.type;
  }
  if (!mime && !Object.hasOwn(office, extension)) throw invalid();
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    if (extension === 'pdf') {
      const text = new TextDecoder();
      if (!/^%PDF-[12]\.\d(?:\r|\n)/.test(text.decode(bytes.subarray(0, 9))) ||
          !/%%EOF[\x00\t\r\n\f ]*$/.test(text.decode(bytes.subarray(-1024)))) throw invalid();
    } else if (mime?.startsWith('text/')) {
      const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
        : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
      if (/[\x00-\x08\x0b\x0e-\x1f]/.test(new TextDecoder(encoding, {fatal: true}).decode(bytes))) throw invalid();
    } else {
      return await validateOffice(bytes, extension);
    }
  } catch (error) {
    if (error instanceof MediaError) throw error;
    throw invalid();
  }
  return mime;
}
