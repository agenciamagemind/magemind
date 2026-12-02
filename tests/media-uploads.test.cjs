const assert = require('node:assert/strict');
const {test} = require('node:test');
const {png, zip} = require('./upload-fixtures.cjs');
const image = import('../supabase/functions/media-files/image-format.js');
const imageHandler = import('../supabase/functions/media-files/handler.mjs');
const documentFormat = import('../supabase/functions/document-files/document-format.mjs');

test('static JPEG and WebP remain supported alongside valid Full HD PNG', async () => {
  const {imageLimits, inspectImage, crc32} = await image;
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAGAAwDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCeABZP/9k=', 'base64');
  const webp = Buffer.from('UklGRjIAAABXRUJQVlA4ICYAAAAwAQCdASoMAAYAAUAmJaAAA3AA/vdY7//9QZ//qDP/9QZ+ngAAAA==', 'base64');
  const fixtures = [[jpeg, 'image/jpeg', 12, 6], [webp, 'image/webp', 12, 6], [png(1920,1080,crc32), 'image/png', 1920, 1080]];
  for (const [data, type, width, height] of fixtures) {
    const result = await inspectImage(new Blob([data], {type}), imageLimits.background, {verifyPixels: true});
    assert.deepEqual([result.type, result.width, result.height], [type, width, height]);
  }
  await assert.rejects(inspectImage(new Blob([webp], {type:'image/png'}), imageLimits.source), /não corresponde/);
});

test('image limits reject oversize, disproportionate, malformed and mismatched content', async () => {
  const {imageLimits, inspectImage, crc32, MiB} = await image;
  const options = {verifyPixels: true};
  for (const [bytes, error] of [
    [Buffer.alloc(2 * MiB + 1), /2 MB/],
    [png(50000, 50, crc32, {pixelData: false}), /1200 px/],
    [png(1, 1, crc32, {extra: 4096}), /não corresponde/],
    [png(1, 1, crc32).subarray(0, -1), /não corresponde/],
    [Buffer.concat([png(1, 1, crc32), Buffer.from('extra')]), /não corresponde/],
    [Buffer.from('Not image data'), /não corresponde/]
  ]) {
    await assert.rejects(inspectImage(new Blob([bytes], {type:'image/png'}), imageLimits.profile, options), error);
  }
  await assert.rejects(inspectImage(new Blob([png(8192, 8000, crc32, {pixelData:false})]), imageLimits.source), /32 megapixels/);
});

test('validates document data and limits decompressed Office contents', async () => {
  const {validateDocument} = await documentFormat;
  const {crc32} = await image;
  const manifest = '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const docx = {'[Content_Types].xml':manifest, 'word/document.xml':'<w:document/>'};
  const file = (contents, name) => new File([contents], name);
  assert.equal(await validateDocument(file('%PDF-1.7\n1 0 obj\nendobj\n%%EOF\n','document.pdf')), 'application/pdf');
  assert.equal(await validateDocument(file('código,quantidade\nABC,1\n','dados.csv')), 'text/csv');
  assert.match(await validateDocument(file(zip(docx,crc32), 'report.docx')), /wordprocessingml\.document$/);
  await assert.rejects(validateDocument(file(zip({...docx, 'word/vbaProject.bin':'bytes'},crc32), 'bad.docx')), /inválido/);
  await assert.rejects(validateDocument(file(zip({...docx, 'word/document.xml':' '.repeat(16 * 1024 * 1024 + 1)},crc32), 'large.docx')), /inválido/);
  await assert.rejects(validateDocument(file('not a PDF','report.pdf')), /inválido/);
  await assert.rejects(validateDocument(file(zip(docx,crc32), 'report.xlsx')), /inválido/);
  await assert.rejects(validateDocument(file(png(50_000, 1, crc32, {pixelData:false}),'large.png')), /6000 px/);
});

test('authenticated image handler only writes validated data to a path owned by the session', async () => {
  const {handleImageRequest} = await imageHandler;
  const {crc32} = await image;
  const user = 'a667cae1-0a55-4650-9f0f-d21a68e10d45';
  const origin = 'https://app.example.test';
  let allowed = true, uploads = 0, active = true;
  const config = {origin, anonKey:'anon', serviceKey:'server', createClient(_url, key) {
    return key === 'anon' ? {
      auth:{getUser:async () => ({data:{user:{id:user}}})}, rpc:async () => ({data:active})
    } : {
      rpc:async () => ({data:[{allowed}]}),
      storage:{from(bucket) {
        assert.equal(bucket, 'dashboard-backgrounds');
        return {list:async folder => {
          assert.equal(folder, user + '/dashboard');
          return {data:[]};
        }, upload:async (path, blob, options) => {
          uploads++;
          assert.ok(path.startsWith(user + '/dashboard/'));
          assert.equal(blob.type, 'image/png');
          assert.equal(options.upsert, false);
          return {};
        }};
      }}
    };
  }};
  const post=(body, {query='kind=background&section=dashboard', authorization='Bearer fixture', length}={}) => {
    const headers={'Content-Type':'image/png',origin};
    if (authorization) headers.authorization=authorization;
    if (length) headers['Content-Length']=length;
    const req=new Request('https://edge.example.test/media-files?'+query,{method:'POST',headers,body});
    return handleImageRequest(req,config);
  };
  const fullHd=png(1920,1080,crc32);
  assert.equal((await post(fullHd,{authorization:null})).status,401);
  assert.equal((await post(fullHd,{query:'kind=background&section=other'})).status,400);
  assert.equal((await post('not a PNG')).status,400);
  assert.equal((await post(fullHd,{length:4*1024*1024})).status,413);
  active=false;
  assert.equal((await post(fullHd)).status,403);
  active=true;
  allowed=false;
  assert.equal((await post(fullHd)).status,429);
  assert.equal(uploads,0);
  allowed=true;
  const response=await post(fullHd);
  assert.equal(response.status,200);
  assert.equal((await response.json()).width,1920);
  assert.equal(uploads,1);
});
