export const MiB = 1024 * 1024;
export const imageAccept = 'image/jpeg,image/png,image/webp';
export const imageLimits = {
  source: {bytes: 20 * MiB, side: 8192, pixels: 32_000_000},
  profile: {bytes: 2 * MiB, side: 1200, pixels: 1200 ** 2},
  background: {bytes: 3 * MiB, side: 2304, pixels: 2304 ** 2},
  document: {bytes: 5 * MiB, side: 6000, pixels: 20_000_000},
  ad: {bytes: 10 * MiB, side: 6000, pixels: 20_000_000}
};

export class MediaError extends Error {}
const corrupt = () => new MediaError('O conteúdo do arquivo não corresponde a uma imagem válida.');
const matches = (bytes, start, signature) => {
  for (let i = 0; i < signature.length; i++) {
    if (bytes[start + i] !== signature.charCodeAt(i)) return false;
  }
  return true;
};

const crcTable = Array.from({length: 256}, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

export function crc32(bytes, seed = 0) {
  let crc = seed ^ -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ -1) >>> 0;
}

function png(bytes, view, dimensions) {
  const u32 = offset => view.getUint32(offset);
  if (bytes.length < 45 || u32(8) !== 13 || !matches(bytes, 12, 'IHDR')) throw corrupt();
  const width = u32(16), height = u32(20);
  dimensions(width, height);
  const depth = bytes[24], color = bytes[25], interlace = bytes[28];
  const depths = {0: [1,2,4,8,16], 2: [8,16], 3: [1,2,4,8], 4: [8,16], 6: [8,16]};
  if (!depths[color]?.includes(depth) || bytes[26] || bytes[27] || interlace > 1) throw corrupt();
  const data = [];
  let palette = false, endedData = false;
  for (let offset = 8, count = 0; offset + 12 <= bytes.length && count < 4096; count++) {
    const size = u32(offset), start = offset + 8, end = start + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== u32(end)) throw corrupt();
    const type = String.fromCharCode(...bytes.subarray(offset + 4, start));
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type)) throw corrupt();
    if (['acTL','fcTL','fdAT'].includes(type)) throw new MediaError('Escolha uma imagem estática, sem animação.');
    if (type === 'IEND') {
      if (size || !data.length || end + 4 !== bytes.length || (color === 3 && !palette)) throw corrupt();
      const channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color];
      return {width, height, data, bitsPerPixel: depth * channels, interlace};
    }
    if (type === 'IHDR' && offset !== 8) throw corrupt();
    if (type === 'PLTE') {
      if (palette || data.length || !size || size % 3 || size > 768) throw corrupt();
      palette = true;
    }
    if (type === 'IDAT') {
      if (endedData) throw corrupt();
      data.push(bytes.subarray(start, end));
    } else if (data.length) {
      endedData = true;
    }
    if (type[0] === type[0].toUpperCase() && !['IHDR','IDAT','PLTE'].includes(type)) throw corrupt();
    offset = end + 4;
  }
  throw corrupt();
}

function jpeg(bytes, view, dimensions) {
  let offset = 2, width = 0, height = 0, scans = 0;
  while (offset + 1 < bytes.length) {
    if (bytes[offset++] !== 255) throw corrupt();
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 217) {
      if (!width || !scans || offset !== bytes.length) throw corrupt();
      return {width, height};
    }
    if (offset + 2 > bytes.length || marker < 192 || marker === 216 || marker === 220 || (marker >= 208 && marker <= 215)) throw corrupt();
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) throw corrupt();
    if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) {
      if (width || ![192, 193, 194].includes(marker) || length < 8 || bytes[offset + 2] !== 8) throw corrupt();
      height = view.getUint16(offset + 3);
      width = view.getUint16(offset + 5);
      dimensions(width, height);
      const components = bytes[offset + 7];
      if (![1, 3, 4].includes(components) || length !== 8 + 3 * components) throw corrupt();
    }
    offset += length;
    if (marker !== 218) continue;
    if (!width || length < 8 || ++scans > 64) throw corrupt();
    while (offset + 1 < bytes.length) {
      if (bytes[offset++] !== 255) continue;
      if (bytes[offset] === 255) continue;
      if (bytes[offset] === 0 || (bytes[offset] >= 208 && bytes[offset] <= 215)) {
        offset++;
        continue;
      }
      offset--;
      break;
    }
  }
  throw corrupt();
}

function webp(bytes, view, dimensions) {
  const u32 = offset => view.getUint32(offset, true);
  const u24 = offset => bytes[offset] + 256 * bytes[offset + 1] + 65536 * bytes[offset + 2];
  if (bytes.length < 20 || u32(4) + 8 !== bytes.length) throw corrupt();
  let width, height, canvas;
  for (let offset = 12, count = 0; offset < bytes.length && count < 128; count++) {
    if (offset + 8 > bytes.length) throw corrupt();
    const length = u32(offset + 4), start = offset + 8, end = start + length;
    if (end + (length & 1) > bytes.length) throw corrupt();
    if (matches(bytes, offset, 'ANIM') || matches(bytes, offset, 'ANMF')) {
      throw new MediaError('Escolha uma imagem estática, sem animação.');
    }
    if (matches(bytes, offset, 'VP8X')) {
      if (offset !== 12 || length !== 10) throw corrupt();
      if (bytes[start] & 2) throw new MediaError('Escolha uma imagem estática, sem animação.');
      canvas = [u24(start + 4) + 1, u24(start + 7) + 1];
      dimensions(...canvas);
    }
    if (matches(bytes, offset, 'VP8 ')) {
      if (width || length < 11 || (bytes[start] & 1) || !matches(bytes, start + 3, '\x9d\x01\x2a')) throw corrupt();
      width = view.getUint16(start + 6, true) & 0x3fff;
      height = view.getUint16(start + 8, true) & 0x3fff;
      dimensions(width, height);
    }
    if (matches(bytes, offset, 'VP8L')) {
      if (width || length < 6 || bytes[start] !== 47) throw corrupt();
      const coded = u32(start + 1);
      if (coded >>> 29) throw corrupt();
      width = (coded & 0x3fff) + 1;
      height = ((coded >>> 14) & 0x3fff) + 1;
      dimensions(width, height);
    }
    offset = end + (length & 1);
    if (offset === bytes.length && width && (!canvas || (width === canvas[0] && height === canvas[1]))) return {width, height};
  }
  throw corrupt();
}

async function inspect(file, limits) {
  if (!file || typeof file.arrayBuffer !== 'function' || !file.size) throw new MediaError('Escolha uma imagem JPG, PNG ou WebP.');
  if (file.size > limits.bytes) throw new MediaError(`A imagem deve ter até ${limits.bytes / MiB} MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const dimensions = (width, height) => {
    if (!width || !height) throw corrupt();
    if (width > limits.side || height > limits.side || width * height > limits.pixels) {
      throw new MediaError(`Use uma imagem de até ${limits.side} px por lado e ${Math.round(limits.pixels / 1e5) / 10} megapixels.`);
    }
  };
  let type, extension, read;
  if (matches(bytes, 0, '\x89PNG\r\n\x1a\n')) [type, extension, read] = ['image/png', 'png', png];
  else if (matches(bytes, 0, '\xff\xd8\xff')) [type, extension, read] = ['image/jpeg', 'jpg', jpeg];
  else if (matches(bytes, 0, 'RIFF') && matches(bytes, 8, 'WEBP')) [type, extension, read] = ['image/webp', 'webp', webp];
  else throw new MediaError('O conteúdo do arquivo não corresponde a uma imagem JPG, PNG ou WebP.');
  if (file.type && file.type !== 'application/octet-stream' && file.type !== type) throw corrupt();
  return {type, extension, ...read(bytes, view, dimensions)};
}

export async function inspectImage(file, limits, {verifyPixels = false} = {}) {
  const {data, bitsPerPixel, interlace, ...image} = await inspect(file, limits);
  if (!verifyPixels || !data) return image;
  const passes = interlace ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
  let expected = 0;
  for (const [x, y, stepX, stepY] of passes) {
    const columns = Math.ceil((image.width - x) / stepX);
    const rows = Math.ceil((image.height - y) / stepY);
    if (columns > 0 && rows > 0) expected += rows * (1 + Math.ceil(columns * bitsPerPixel / 8));
  }
  const reader = new Blob(data).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  try {
    let size = 0;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > expected) throw corrupt();
    }
    if (size !== expected) throw corrupt();
  } catch {
    await reader.cancel().catch(() => {});
    throw corrupt();
  } finally {
    reader.releaseLock();
  }
  return image;
}
