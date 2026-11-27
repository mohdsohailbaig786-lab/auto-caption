// export.js - records the canvas plus the source audio with MediaRecorder (real time).
// MP4 is preferred (iPhone Safari and newer Android Chrome); WebM is the fallback.

const MP4_TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'];
const WEBM_TYPES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

export function pickType(format) {
  const want = format === 'mp4' ? MP4_TYPES : WEBM_TYPES;
  const other = format === 'mp4' ? WEBM_TYPES : MP4_TYPES;
  if (!window.MediaRecorder) return null;
  const hit = want.find((t) => MediaRecorder.isTypeSupported(t));
  if (hit) return { mime: hit, ext: hit.startsWith('video/mp4') ? 'mp4' : 'webm', fellBack: false };
  const alt = other.find((t) => MediaRecorder.isTypeSupported(t));
  if (alt) return { mime: alt, ext: alt.startsWith('video/mp4') ? 'mp4' : 'webm', fellBack: true };
  return null;
}

// opts: {canvas, el, duration, format ('mp4'|'webm'), bitrate, onProgress(p), signal,
//        drawAt(t), audioTracks (array of MediaStreamTrack, or empty for video only)}
// el is the playing media element; it drives the clock. The audio graph belongs to the page
// (app.js), so this function never closes an AudioContext.
export function exportVideo(opts) {
  const { canvas, el, duration, format, onProgress, signal } = opts;
  const type = pickType(format);
  if (!type) return Promise.reject(new Error('Is phone mein video export ka support nahi hai. SRT download karein.'));
  const fps = 30;
  const canvasStream = canvas.captureStream(fps);
  const tracks = [...canvasStream.getVideoTracks()];
  if (opts.audioTracks && opts.audioTracks.length) tracks.push(...opts.audioTracks);
  const stream = new MediaStream(tracks);
  const chunks = [];
  let rec;
  try {
    rec = new MediaRecorder(stream, { mimeType: type.mime, videoBitsPerSecond: opts.bitrate || 4000000, audioBitsPerSecond: 128000 });
  } catch (e) {
    canvasStream.getTracks().forEach((t) => t.stop());
    return Promise.reject(new Error('Recorder shuru nahi ho saka. SRT download karein.'));
  }
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };

  return new Promise((resolve, reject) => {
    let raf = 0;
    let done = false;
    let wakeLock = null;
    const cleanup = () => {
      canvasStream.getTracks().forEach((t) => t.stop());
      if (wakeLock) wakeLock.release().catch(() => {});
    };
    // finish(true): stop the recorder; onstop resolves once the last chunk is flushed.
    const finish = (ok, err) => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      try { el.pause(); } catch (_) {}
      if (!ok) {
        if (rec.state !== 'inactive') { try { rec.stop(); } catch (_) {} }
        cleanup();
        reject(err);
        return;
      }
      if (rec.state !== 'inactive') rec.stop();
    };
    if (signal) {
      if (signal.aborted) { finish(false, new Error('cancelled')); return; }
      signal.addEventListener('abort', () => finish(false, new Error('cancelled')));
    }
    rec.onerror = (e) => finish(false, new Error('Recording mein masla aaya: ' + ((e.error && e.error.name) || 'error')));
    rec.onstop = () => {
      cleanup();
      if (done && !chunks.length) return reject(new Error('Video khali nikli. Dobara koshish karein.'));
      const blob = new Blob(chunks, { type: type.mime.split(';')[0] });
      resolve({ blob, ext: type.ext, fellBack: type.fellBack, mime: type.mime });
    };
    (async () => {
      try {
        if (navigator.wakeLock && navigator.wakeLock.request) wakeLock = await navigator.wakeLock.request('screen').catch(() => null);
      } catch (_) {}
      rec.start(1000);
      el.currentTime = 0;
      opts.drawAt(0);
      try { await el.play(); } catch (e) { return finish(false, new Error('Audio chalane mein masla: ' + e.message)); }
      const tick = () => {
        if (done) return;
        const t = Math.min(el.currentTime, duration);
        opts.drawAt(t);
        if (onProgress) onProgress(Math.min(1, t / duration));
        if (el.ended || t >= duration - 0.02) { finish(true); return; }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    })();
  });
}

export function srtBlob(text) {
  return new Blob([text], { type: 'application/x-subrip' });
}
