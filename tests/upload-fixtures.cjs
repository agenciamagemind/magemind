const {deflateSync, deflateRawSync} = require('node:zlib');

function png(width, height, crc32, {extra = 0, pixelData = true} = {}) {
  function chunk(type, payload) {
    const body = Buffer.concat([Buffer.from(type), payload]);
    const size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(payload.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, crc]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const data = Buffer.alloc(pixelData ? height * (width + 1) + extra : 1);
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))
  ]);
}

function zip(files, crc32) {
  const local = [], directory = [];
  let offset = 0, directoryLength = 0;
  for (const [name, text] of Object.entries(files)) {
    const filename = Buffer.from(name), raw = Buffer.from(text), data = deflateRawSync(raw);
    const h = Buffer.alloc(30), d = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(raw), 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(raw.length, 22);
    h.writeUInt16LE(filename.length, 26);
    d.writeUInt32LE(0x02014b50);
    d.writeUInt16LE(8, 10);
    d.writeUInt32LE(crc32(raw), 16);
    d.writeUInt32LE(data.length, 20);
    d.writeUInt32LE(raw.length, 24);
    d.writeUInt16LE(filename.length, 28);
    d.writeUInt32LE(offset, 42);
    local.push(h, filename, data);
    directory.push(d, filename);
    offset += h.length + filename.length + data.length;
    directoryLength += d.length + filename.length;
  }
  const end = Buffer.alloc(22), count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directoryLength, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...directory, end]);
}

function video(width, height) {
  function box(type, ...payload) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + payload.reduce((size, value) => size + value.length, 0));
    header.write(type, 4, 'ascii');
    return Buffer.concat([header, ...payload]);
  }
  const track = Buffer.alloc(84), handler = Buffer.alloc(24);
  track.writeUInt32BE(width * 65536, 76);
  track.writeUInt32BE(height * 65536, 80);
  handler.write('vide', 8, 'ascii');
  return Buffer.concat([
    box('ftyp', Buffer.from('mp42\0\0\0\0mp42')),
    box('moov', box('trak', box('tkhd', track), box('mdia', box('hdlr', handler)))),
    box('mdat', Buffer.of(1))
  ]);
}

module.exports = {png, zip, video};
