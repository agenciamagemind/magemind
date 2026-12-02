import {imageLimits, inspectImage, MediaError, MiB} from './image-format.js';
import {BodyLimitError, boundedBlob} from './request-body.mjs';

const sections = new Set(['dashboard', 'demands', 'campaigns', 'orders', 'affiliates']);

export async function handleImageRequest(req, config) {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'Access-Control-Allow-Origin': config.origin,
    'Access-Control-Allow-Headers': 'authorization,apikey,content-type,x-client-info',
    'Access-Control-Allow-Methods': 'POST,OPTIONS'
  };
  const reply = (data, status = 200) => new Response(status === 204 ? null : JSON.stringify(data), {status, headers});
  try {
    const origin = req.headers.get('origin');
    if (origin && origin !== config.origin) return reply({error: 'Origem não autorizada.'}, 403);
    if (req.method === 'OPTIONS') return reply(null, 204);
    if (req.method !== 'POST') return reply({error: 'Método não permitido.'}, 405);
    const authorization = req.headers.get('authorization') || '';
    if (!authorization.startsWith('Bearer ')) return reply({error: 'Sessão expirada. Entre novamente.'}, 401);
    const {searchParams} = new URL(req.url);
    const kind = searchParams.get('kind'), section = searchParams.get('section');
    if (kind !== 'profile' && (kind !== 'background' || !sections.has(section))) {
      return reply({error: 'Destino de imagem inválido.'}, 400);
    }
    const userClient = config.createClient(config.url, config.anonKey, {
      global: {headers: {Authorization: authorization}}, auth: {persistSession: false}
    });
    const {data: auth, error: authError} = await userClient.auth.getUser();
    if (authError || !auth?.user) return reply({error: 'Sessão expirada. Entre novamente.'}, 401);
    const {data: active, error: activeError} = await userClient.rpc('is_active_user');
    if (activeError) throw activeError;
    if (active !== true) return reply({error: 'Sua conta não pode enviar imagens.'}, 403);

    const admin = config.createClient(config.url, config.serviceKey, {auth: {persistSession: false}});
    const {data: rate, error: rateError} = await admin.rpc('consume_security_rate_limit', {
      p_bucket_key: 'media-image-upload:' + auth.user.id, p_limit: 12, p_window_seconds: 60
    });
    if (rateError) throw rateError;
    if (!rate?.[0]?.allowed) return reply({error: 'Muitos envios seguidos. Aguarde um minuto e tente novamente.'}, 429);

    const file = await boundedBlob(req, imageLimits[kind].bytes, `A imagem otimizada deve ter até ${imageLimits[kind].bytes / MiB} MB.`);
    const image = await inspectImage(file, imageLimits[kind], {verifyPixels: true});
    const bucket = admin.storage.from(kind === 'profile' ? 'profile-images' : 'dashboard-backgrounds');
    const folder = kind === 'profile' ? auth.user.id : `${auth.user.id}/${section}`;
    const {data: existing, error: listError} = await bucket.list(folder, {limit: 24});
    if (listError) throw listError;
    if (existing?.length >= 24) return reply({error: 'O armazenamento de imagens deste local atingiu o limite.'}, 409);
    const id = crypto.randomUUID();
    const path = kind === 'profile'
      ? `${folder}/avatar-${id}.${image.extension}`
      : `${folder}/${id}.${image.extension}`;
    const {error: uploadError} = await bucket.upload(path, file.slice(0, file.size, image.type), {
      contentType: image.type, cacheControl: '31536000', upsert: false
    });
    if (uploadError) throw uploadError;
    return reply({path, width: image.width, height: image.height});
  } catch (error) {
    if (error instanceof BodyLimitError) return reply({error: error.message}, 413);
    if (error instanceof MediaError) return reply({error: error.message}, 400);
    console.error('media-files upload failed', error?.code || error?.status || 'unknown');
    return reply({error: 'Não foi possível salvar a imagem. Tente novamente.'}, 503);
  }
}
