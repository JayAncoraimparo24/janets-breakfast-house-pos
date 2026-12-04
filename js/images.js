'use strict';
/* Product photos and QR codes, resized and stored as Blobs in IndexedDB */
const Images = {
  TYPES: ['image/jpeg','image/png','image/webp'],
  MAX_UPLOAD: 10 * 1024 * 1024,
  ACCEPT: '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp',
  urls: [],

  /* Object URLs live until the next page render */
  url(blob) { const u = URL.createObjectURL(blob); Images.urls.push(u); return u; },
  release() { Images.urls.forEach(u => URL.revokeObjectURL(u)); Images.urls = []; },
  async map() { return new Map((await DB.all('images')).map(r => [r.productId, r.blob])); },
  tag: (blob, alt) => blob ? `<img src="${Images.url(blob)}" alt="${esc(alt)}">` : icon('image'),

  async load(file) {
    if (!Images.TYPES.includes(file.type)) throw new Error('Only JPG, PNG or WebP images are allowed.');
    if (file.size > Images.MAX_UPLOAD) throw new Error('Image is too large (max 10 MB).');
    try { return await createImageBitmap(file); }
    catch { throw new Error('This image file is damaged.'); }
  },

  draw(bitmap, sx, sy, sw, sh, width, height, type, quality) {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, width, height);
    g.drawImage(bitmap, sx, sy, sw, sh, 0, 0, width, height);
    return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not process this image.')), type, quality));
  },

  /* Food photo: center-crop to 4:3, at most 800x600 */
  async food(file) {
    const b = await Images.load(file);
    const sw = Math.min(b.width, b.height * 4 / 3), sh = sw * 3 / 4;
    const width = Math.max(4, Math.round(Math.min(800, sw)));
    return Images.draw(b, (b.width - sw) / 2, (b.height - sh) / 2, sw, sh, width, Math.round(width * 3 / 4), 'image/webp', .8);
  },

  /* Payment receipt: whole picture kept, small enough to store many */
  async proof(file) {
    const b = await Images.load(file);
    const scale = Math.min(1, 1200 / Math.max(b.width, b.height));
    return Images.draw(b, 0, 0, b.width, b.height, Math.round(b.width * scale), Math.round(b.height * scale), 'image/jpeg', .75);
  },

  /* Camera and gallery buttons. onPick receives the compressed picture. */
  proofButtons: () => `<div class="row">
    <label class="btn">${icon('camera')}Take photo<input type="file" data-proof accept="image/*" capture="environment" hidden></label>
    <label class="btn">${icon('upload')}Choose picture<input type="file" data-proof accept="${Images.ACCEPT}" hidden></label></div>`,
  onProof(root, onPick, onError) {
    root.querySelectorAll('[data-proof]').forEach(input => input.onchange = async () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      try { await onPick(await Images.proof(file)); }
      catch (error) { onError(error); }
    });
  },

  /* QR code: never cropped, lossless so it stays scannable */
  async qr(file) {
    const b = await Images.load(file);
    const scale = Math.min(1, 1200 / Math.max(b.width, b.height));
    return Images.draw(b, 0, 0, b.width, b.height, Math.round(b.width * scale), Math.round(b.height * scale), 'image/png');
  }
};
