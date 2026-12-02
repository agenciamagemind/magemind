import {MetaInputError} from './meta-management.mjs';

function invalid() {
  return new MetaInputError('O conteúdo do arquivo não corresponde a um vídeo MP4 ou MOV.');
}

function boxes(bytes, view, start, end) {
  const result = [];
  for (let offset = start; offset < end;) {
    if (offset + 8 > end || result.length >= 4096) throw invalid();
    let size = view.getUint32(offset), header = 8;
    if (size === 1) {
      if (offset + 16 > end || view.getUint32(offset + 8)) throw invalid();
      size = view.getUint32(offset + 12);
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (size < header || offset + size > end) throw invalid();
    result.push({type, start: offset + header, end: offset + size});
    offset += size;
  }
  return result;
}

export async function verifyVideo(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer);
  const children = box => boxes(bytes, view, box.start, box.end);
  const movie = children({start: 0, end: bytes.length});
  const headers = movie.filter(box => box.type === 'moov');
  if (headers.length !== 1 || !movie.some(box => box.type === 'mdat' && box.start < box.end)) throw invalid();
  const tracks = children(headers[0]).filter(box => box.type === 'trak');
  let videos = 0;
  for (const track of tracks) {
    const attributes = children(track);
    const media = attributes.find(box => box.type === 'mdia');
    const handler = media && children(media).find(box => box.type === 'hdlr');
    if (!handler || handler.end - handler.start < 12) throw invalid();
    if (view.getUint32(handler.start + 8) !== 0x76696465) continue;
    const header = attributes.find(box => box.type === 'tkhd');
    if (!header || header.end - header.start < (bytes[header.start] === 1 ? 96 : 84) || bytes[header.start] > 1) throw invalid();
    const width = view.getUint32(header.end - 8) / 65536;
    const height = view.getUint32(header.end - 4) / 65536;
    if (!width || !height) throw invalid();
    if (width > 4096 || height > 4096 || width * height > 4096 * 4096) {
      throw new MetaInputError('Use um vídeo de até 4096 px por lado.');
    }
    videos++;
  }
  if (!videos) throw invalid();
}
