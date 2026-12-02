export class BodyLimitError extends Error {}

export async function boundedBlob(req, maximum, message) {
  if (Number(req.headers.get('content-length')) > maximum) throw new BodyLimitError(message);
  const reader = req.body?.getReader();
  const chunks = [];
  let size = 0;
  if (reader) {
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maximum) {
          await reader.cancel().catch(() => {});
          throw new BodyLimitError(message);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  return new Blob(chunks, {type: req.headers.get('content-type') || ''});
}
