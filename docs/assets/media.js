/* Getting photos, clips and recordings ready in the browser before they are uploaded. */
const LIMIT = 50 * 1024 * 1024;
export const mb = b => (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB';
const lib = p => new URL('vendor/' + p, import.meta.url).href;
const toBlob = (cv, q) => new Promise((ok, no) => cv.toBlob(b => b ? ok(b) : no(new Error('This picture could not be read.')), 'image/jpeg', q));

export function kindOf(file) {
  const n = file.name || '';
  if (/^video\//.test(file.type) || /\.(mov|mp4|m4v|webm|3gp)$/i.test(n)) return 'video';
  if (/^audio\//.test(file.type) || /\.(m4a|mp3|wav|aac|ogg|amr|caf)$/i.test(n)) return 'audio';
  if (/^image\//.test(file.type) || /\.(jpe?g|png|heic|heif|webp|gif|tiff?)$/i.test(n)) return 'photo';
  return null;
}

function script(src) {
  return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load a needed part of the site. Check your connection.')); document.head.append(s); });
}

async function decode(file) {
  try { return await createImageBitmap(file); } catch (e) { /* try the slower ways */ }
  if (/hei[cf]/i.test(file.type + file.name)) {
    if (!window.heic2any) await script(lib('heic2any.min.js'));
    const out = await window.heic2any({ blob: file, toType: 'image/jpeg', quality: .92 });
    return createImageBitmap(Array.isArray(out) ? out[0] : out);
  }
  throw new Error('This picture could not be read. A JPEG or PNG will work.');
}

function draw(src, w, h, max) {
  const s = Math.min(1, max / Math.max(w, h)), cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w * s)); cv.height = Math.max(1, Math.round(h * s));
  const x = cv.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height);
  x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, cv.width, cv.height);
  return cv;
}

async function photo(file) {
  const img = await decode(file);
  const big = draw(img, img.width, img.height, 2560), small = draw(big, big.width, big.height, 900);
  img.close && img.close();
  return { kind: 'photo', ext: 'jpg', blob: await toBlob(big, .87), thumb: await toBlob(small, .8), width: big.width, height: big.height };
}

async function poster(blob) {
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.src = URL.createObjectURL(blob);
  try {
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = no; setTimeout(no, 15000); });
    await new Promise(ok => { v.onseeked = ok; v.currentTime = Math.min(.5, (v.duration || 1) / 3); setTimeout(ok, 4000); });
    const cv = draw(v, v.videoWidth, v.videoHeight, 1280);
    return { thumb: await toBlob(cv, .82), width: v.videoWidth, height: v.videoHeight, seconds: isFinite(v.duration) ? v.duration : null };
  } finally { URL.revokeObjectURL(v.src); }
}

/* Phone clips are big and often in a format some computers can't play, so shrink to a 720p MP4 where the browser can. */
async function video(file, say) {
  let blob = file, ext = (/\.(\w+)$/.exec(file.name || '') || [, 'mp4'])[1].toLowerCase();
  try {
    say('Reading the clip…');
    const M = await import(lib('mediabunny.min.mjs'));
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    const t = await input.getPrimaryVideoTrack();
    const short = Math.min(t.displayWidth, t.displayHeight);
    if (!(t.codec === 'avc' && short <= 720 && ext === 'mp4' && file.size < LIMIT / 2)) {
      const s = Math.min(1, 720 / short), even = n => Math.round(n * s / 2) * 2;
      const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new M.BufferTarget() });
      const conv = await M.Conversion.init({ input, output, video: { codec: 'avc', width: even(t.displayWidth), height: even(t.displayHeight), fit: 'fill', bitrate: 2.8e6 }, audio: { bitrate: 128e3 }, showWarnings: false });
      if (!conv.isValid || conv.discardedTracks.length) throw new Error('cannot convert');
      conv.onProgress = p => say('Preparing the clip… ' + Math.round(p * 100) + '%');
      await conv.execute();
      blob = new Blob([output.target.buffer], { type: 'video/mp4' }); ext = 'mp4';
    }
  } catch (e) { blob = file; }
  if (blob.size > LIMIT) throw new Error(`This clip is ${mb(blob.size)}. The limit is 50 MB, so please trim it shorter and try again.`);
  let p = {}; try { p = await poster(blob); } catch (e) { /* keeps without a cover picture */ }
  return { kind: 'video', ext, blob, ...p };
}

export async function prepare(file, say) {
  const kind = kindOf(file);
  if (kind === 'photo') { say('Preparing the photo…'); return photo(file); }
  if (kind === 'video') return video(file, say);
  if (kind === 'audio') {
    if (file.size > LIMIT) throw new Error(`This recording is ${mb(file.size)}. The limit is 50 MB.`);
    return { kind, blob: file, seconds: file.seconds || null, ext: (/\.(\w+)$/.exec(file.name || '') || [, 'm4a'])[1].toLowerCase() };
  }
  throw new Error('Only photos, video clips and sound recordings can be added here.');
}

export async function recorder() {
  if (!navigator.mediaDevices || !window.MediaRecorder) throw new Error('This browser cannot record. You can still add a recording made in another app.');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { throw new Error('The microphone is blocked. Allow it for this site in your browser settings, then try again.'); }
  const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const r = new MediaRecorder(stream, { ...(type && { mimeType: type }), audioBitsPerSecond: 96000 }), parts = [], began = Date.now();
  r.ondataavailable = e => e.data.size && parts.push(e.data);
  r.start(1000);
  return {
    seconds: () => (Date.now() - began) / 1000,
    stop: () => new Promise(ok => {
      const secs = (Date.now() - began) / 1000;
      r.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        const mime = (r.mimeType || type || 'audio/mp4').split(';')[0];
        const f = new File(parts, 'recording.' + (mime.includes('webm') ? 'webm' : 'm4a'), { type: mime });
        f.seconds = secs; ok(f);
      };
      r.stop();
    })
  };
}
