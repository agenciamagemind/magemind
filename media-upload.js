(() => {
  'use strict';
  let validator;
  const formats = () => validator ||= import('./supabase/functions/media-files/image-format.js?v=20261202-1')
    .catch(() => {
      validator = null;
      throw new Error('Não foi possível carregar a verificação da imagem. Atualize a página e tente novamente.');
    });

  async function inspect(file, purpose = 'source') {
    const {inspectImage, imageLimits} = await formats();
    return inspectImage(file, imageLimits[purpose]);
  }

  async function save(file, kind, section) {
    if (!supa.functions) throw new Error('O envio de arquivos está disponível com o armazenamento conectado.');
    const query = new URLSearchParams({kind});
    if (section) query.set('section', section);
    const {data, error} = await supa.functions.invoke('media-files?' + query, {
      body: file, headers: {'Content-Type': file.type}
    });
    if (error) {
      let details;
      try { details = await error.context?.json(); } catch {}
      throw new Error(details?.error || 'Não foi possível salvar a imagem. Confira a conexão e tente novamente.');
    }
    if (!data?.path) throw new Error('Não foi possível confirmar o envio da imagem.');
    return data;
  }

  async function forMeta(file) {
    const image = await inspect(file, 'ad');
    if (image.type !== 'image/webp') return file.slice(0, file.size, image.type);
    const url = URL.createObjectURL(file.slice(0, file.size, image.type));
    try {
      const element = new Image();
      element.src = url;
      await element.decode();
      const canvas = document.createElement('canvas');
      canvas.width = element.naturalWidth;
      canvas.height = element.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(element, 0, 0);
      const encode = (type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
      let blob = await encode('image/png');
      if (!blob || blob.size > 10 * 1024 * 1024) {
        context.globalCompositeOperation = 'destination-over';
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        blob = await encode('image/jpeg', .9);
      }
      if (!blob || blob.size > 10 * 1024 * 1024) throw new Error('Não foi possível preparar a imagem para enviar. Use um arquivo de até 10 MB.');
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  window.MagemindMedia = {inspect, save, forMeta};
})();
