// Everything runs in this browser tab. The video file is read locally and the
// result is built locally; nothing is sent to a server.
import { FaceLandmarker, PoseLandmarker, FilesetResolver } from './vendor/vision_bundle.mjs';
import { Muxer, ArrayBufferTarget } from './vendor/mp4-muxer.mjs';
import { estimateGaze, faceBox, FaceTracker, genderLabel, matchPosesToFaces, pickMaleToFemale } from './gaze.js';
import { drawOverlay } from './draw.js';
import { findFaces } from './detect.js';

const $ = (id) => document.getElementById(id);
const els = {
  drop: $('drop'), file: $('file'), status: $('status'), stage: $('stage'),
  canvas: $('canvas'), video: $('video'), run: $('run'), cancel: $('cancel'),
  bar: $('bar'), barFill: $('barFill'), progressText: $('progressText'),
  result: $('result'), resultVideo: $('resultVideo'), download: $('download'),
  pairMode: $('pairMode'), faces: $('faces'), fps: $('fps'), options: $('options'), again: $('again'),
};

const MAX_SIDE = 1920;
let landmarker = null;
let poseLandmarker = null;
let genderApi = null;
let loadedFile = null;
let objectUrl = null;
let resultUrl = null;
let busy = false;
let rtAudio = null;
let lastBlob = null;
let lastName = '';
let cancelled = false;
const tracker = new FaceTracker();
const srcCanvas = document.createElement('canvas');
const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: false });
const cropCanvas = document.createElement('canvas');
cropCanvas.width = cropCanvas.height = 128;
const cropCtx = cropCanvas.getContext('2d');
const ctx = els.canvas.getContext('2d');

function setStatus(msg, kind = '') {
  els.status.textContent = msg;
  els.status.dataset.kind = kind;
}

function opts() {
  const o = { pairMode: els.pairMode ? els.pairMode.value : 'm2f' };
  for (const el of els.options.querySelectorAll('input[type=checkbox]')) o[el.name] = el.checked;
  return o;
}

async function loadFaceModel(fileset, numFaces) {
  const base = {
    baseOptions: { modelAssetPath: './models/face_landmarker.task', delegate: 'GPU' },
    runningMode: 'IMAGE',
    numFaces,
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
  try {
    return await FaceLandmarker.createFromOptions(fileset, base);
  } catch (e) {
    console.warn('Face GPU delegate failed, using CPU', e);
    base.baseOptions.delegate = 'CPU';
    return await FaceLandmarker.createFromOptions(fileset, base);
  }
}

async function loadPoseModel(fileset, numPoses) {
  const base = {
    baseOptions: { modelAssetPath: './models/pose_landmarker_lite.task', delegate: 'GPU' },
    runningMode: 'VIDEO',
    numPoses,
    minPoseDetectionConfidence: 0.45,
    minPosePresenceConfidence: 0.45,
    minTrackingConfidence: 0.45,
  };
  try {
    return await PoseLandmarker.createFromOptions(fileset, base);
  } catch (e) {
    console.warn('Pose GPU delegate failed, using CPU', e);
    base.baseOptions.delegate = 'CPU';
    return await PoseLandmarker.createFromOptions(fileset, base);
  }
}

let genderFailed = false;
async function ensureGenderModel() {
  if (genderApi || genderFailed) return genderApi;
  try {
    const api = await import('./vendor/face-api.esm.js');
    try {
      await api.tf.setBackend('webgl');
      await api.tf.ready();
    } catch {
      await api.tf.setBackend('cpu');
      await api.tf.ready();
    }
    await api.nets.ageGenderNet.loadFromUri('./models/faceapi');
    genderApi = api;
    return api;
  } catch (e) {
    console.warn('Gender model failed to load, continuing without it', e);
    genderFailed = true;
    return null;
  }
}

let modelFaces = 0;
let sharedFileset = null;
async function ensureModel() {
  const n = Number(els.faces.value);
  const needPoses = Math.max(2, n);
  if (landmarker && poseLandmarker && modelFaces === n) {
    await ensureGenderModel();
    return landmarker;
  }
  if (landmarker) landmarker.close();
  if (poseLandmarker) poseLandmarker.close();
  setStatus('Loading on-device face, pose & gender models (about 25 MB, once)…');
  if (!sharedFileset) sharedFileset = await FilesetResolver.forVisionTasks('./vendor/wasm');
  landmarker = await loadFaceModel(sharedFileset, n);
  try {
    poseLandmarker = await loadPoseModel(sharedFileset, needPoses);
  } catch (e) {
    console.warn('Pose model failed to load, using face fallback boxes', e);
    poseLandmarker = null;
  }
  await ensureGenderModel();
  lastTs = 0;
  modelFaces = n;
  return landmarker;
}

function classifyFaceGender(face) {
  if (!genderApi) return Promise.resolve(null);
  const b = face.box;
  const sw = srcCanvas.width, sh = srcCanvas.height;
  // Slightly padded square crop gives the gender CNN hair, jaw & forehead context.
  const side = Math.max(b.w, b.h) * 1.45;
  const sx = Math.max(0, Math.min(sw - 1, b.cx - side / 2));
  const sy = Math.max(0, Math.min(sh - 1, b.cy - side / 2));
  const cw = Math.max(1, Math.min(sw - sx, side));
  const ch = Math.max(1, Math.min(sh - sy, side));
  cropCtx.clearRect(0, 0, 128, 128);
  cropCtx.drawImage(srcCanvas, sx, sy, cw, ch, 0, 0, 128, 128);
  return genderApi.nets.ageGenderNet.predictAgeAndGender(cropCanvas).then(
    (res) => (res ? (res.gender === 'male' ? res.genderProbability : 1 - res.genderProbability) : null),
    () => null
  );
}

function outputSize(vw, vh) {
  const k = Math.min(1, MAX_SIDE / Math.max(vw, vh));
  const even = (v) => Math.max(2, Math.round((v * k) / 2) * 2);
  return { w: even(vw), h: even(vh) };
}

let lastTs = 0;
let lastBoxes = [];
let frameNo = 0;
const faceCrop = document.createElement('canvas');
function resetTracking() {
  tracker.reset();
  lastBoxes = [];
  frameNo = 0;
}

async function detectAndDraw(timeSec) {
  const w = els.canvas.width, h = els.canvas.height;
  srcCtx.drawImage(els.video, 0, 0, w, h);
  // detectForVideo needs strictly increasing timestamps.
  // Seeking backwards would break that, so use our own steady clock.
  lastTs += 33;
  const ts = lastTs;
  const poseRes = poseLandmarker ? poseLandmarker.detectForVideo(srcCanvas, ts) : null;
  const poses = poseRes?.landmarks || [];

  // Search the whole picture twice a second, or whenever no face is being followed.
  const scan = !lastBoxes.length || frameNo++ % 15 === 0;
  const faces = findFaces(srcCanvas, faceCrop, landmarker, poses, Number(els.faces.value), lastBoxes, scan)
    .map(({ lm, matrix, shapes }) => ({ lm, box: faceBox(lm, w, h), gaze: estimateGaze(lm, matrix, shapes, w, h) }));
  lastBoxes = faces.map((f) => f.box);

  let tracked = tracker.update(faces);
  if (genderApi && tracked.length) {
    let updated = false;
    for (const f of tracked) {
      if (f.needsGender) {
        const pMale = await classifyFaceGender(f);
        if (typeof pMale === 'number') {
          tracker.updateGender(f.id, pMale);
          updated = true;
        }
      }
    }
    if (updated) {
      // Refresh gender labels on the returned face objects without advancing frame count.
      for (const f of tracked) {
        const t = tracker.tracks.find((tr) => tr.id === f.id);
        if (t) {
          f.pMale = t.pMale;
          f.gender = genderLabel(t.pMale);
          f.genderSamples = t.genderSamples;
        }
      }
    }
  }

  const o = opts();
  const { bodies, faceToBody, unmatchedBodies } = matchPosesToFaces(tracked, poses, w, h);
  const extra = o.pairMode === 'm2f'
    ? pickMaleToFemale(tracked, faceToBody, unmatchedBodies)
    : { sources: tracked, targets: bodies, pairNote: `${bodies.length} BOD${bodies.length === 1 ? 'Y' : 'IES'}` };

  ctx.drawImage(srcCanvas, 0, 0);
  drawOverlay(ctx, srcCanvas, tracked, o, timeSec, extra);
  return tracked.length;
}

function waitEvent(target, name, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { target.removeEventListener(name, on); reject(new Error(`Timed out waiting for ${name}`)); }, timeoutMs);
    function on() { clearTimeout(t); resolve(); }
    target.addEventListener(name, on, { once: true });
  });
}

async function seek(t) {
  const v = els.video;
  if (Math.abs(v.currentTime - t) < 1e-4 && v.readyState >= 2) return;
  // The video element is hidden, so wait for 'seeked' (frame callbacks may
  // never fire for an element that isn't on screen).
  const seeked = waitEvent(v, 'seeked');
  v.currentTime = t;
  await seeked;
}

async function openFile(file) {
  if (busy) return;
  const looksLikeVideo = file && (file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|ogv|avi)$/i.test(file.name));
  if (!looksLikeVideo) {
    setStatus('That file doesn’t look like a video. Try an MP4, MOV or WebM.', 'error');
    return;
  }
  loadedFile = file;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(file);
  els.result.hidden = true;
  const v = els.video;
  v.src = objectUrl;
  v.muted = true;
  v.playsInline = true;
  try {
    await waitEvent(v, 'loadeddata', 20000);
  } catch {
    setStatus('This browser can’t decode that video. MP4 (H.264) works almost everywhere.', 'error');
    return;
  }
  if (!Number.isFinite(v.duration)) {
    // Some WebM files (screen recordings) don't store their length up front.
    try { await seek(1e9); } catch { /* ignore */ }
    if (!Number.isFinite(v.duration) || v.duration <= 0) {
      setStatus('Couldn’t read how long this video is. Try converting it to MP4 first.', 'error');
      return;
    }
  }
  const { w, h } = outputSize(v.videoWidth, v.videoHeight);
  els.canvas.width = srcCanvas.width = w;
  els.canvas.height = srcCanvas.height = h;
  els.stage.hidden = false;
  els.run.disabled = true;
  try {
    await ensureModel();
    resetTracking();
    const t0 = Math.min(0.5, v.duration / 2 || 0);
    await seek(t0);
    const n = await detectAndDraw(t0);
    const mins = v.duration / 60;
    setStatus(`${file.name} · ${fmtDur(v.duration)} · ${w}×${h}. ${n ? `Found ${n} face${n > 1 ? 's' : ''} in this frame.` : 'No face in this frame yet, it may appear later.'}${mins > 5 ? ' Long videos take a while and need plenty of memory.' : ''}`);
    els.run.disabled = false;
  } catch (e) {
    console.error(e);
    setStatus(`Couldn’t start the face model: ${e.message}`, 'error');
  }
}

function fmtDur(s) {
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

// ---------- Export path 1: WebCodecs (frame accurate, any speed) ----------

async function pickVideoCodec(w, h, fps) {
  const bitrate = Math.round(Math.min(16e6, Math.max(2e6, w * h * fps * 0.12)));
  const candidates = [
    { muxer: 'avc', codec: w * h > 1920 * 1088 ? 'avc1.640033' : 'avc1.640028', extra: { avc: { format: 'avc' } } },
    { muxer: 'avc', codec: 'avc1.42E033', extra: { avc: { format: 'avc' } } },
    { muxer: 'vp9', codec: 'vp09.00.40.08', extra: {} },
    { muxer: 'av1', codec: 'av01.0.08M.08', extra: {} },
  ];
  for (const c of candidates) {
    const config = { codec: c.codec, width: w, height: h, bitrate, framerate: fps, ...c.extra };
    try {
      const s = await VideoEncoder.isConfigSupported(config);
      if (s.supported) return { muxer: c.muxer, config };
    } catch { /* try next */ }
  }
  return null;
}

async function decodeAudio(file) {
  try {
    const buf = await file.arrayBuffer();
    const ac = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
    const audio = await ac.decodeAudioData(buf);
    ac.close();
    return audio;
  } catch (e) {
    console.info('No audio track decoded', e);
    return null;
  }
}

async function pickAudioCodec(channels) {
  for (const c of [{ muxer: 'aac', codec: 'mp4a.40.2' }, { muxer: 'opus', codec: 'opus' }]) {
    const config = { codec: c.codec, sampleRate: 48000, numberOfChannels: channels, bitrate: 128000 };
    try {
      const s = await AudioEncoder.isConfigSupported(config);
      if (s.supported) return { muxer: c.muxer, config };
    } catch { /* next */ }
  }
  return null;
}

async function exportWebCodecs(fps) {
  const v = els.video;
  const w = els.canvas.width, h = els.canvas.height;
  const vc = await pickVideoCodec(w, h, fps);
  if (!vc) return null;

  setStatus('Reading the audio…');
  const audio = typeof AudioEncoder !== 'undefined' ? await decodeAudio(loadedFile) : null;
  const channels = audio ? Math.min(2, audio.numberOfChannels) : 0;
  const ac = audio ? await pickAudioCodec(channels) : null;

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: vc.muxer, width: w, height: h, frameRate: fps },
    audio: ac ? { codec: ac.muxer, numberOfChannels: channels, sampleRate: 48000 } : undefined,
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let encErr = null;
  const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => { encErr = e; } });
  venc.configure(vc.config);

  const total = Math.max(1, Math.floor(v.duration * fps));
  resetTracking();
  const started = performance.now();
  for (let i = 0; i < total; i++) {
    if (cancelled) break;
    if (encErr) throw encErr;
    const t = Math.min(v.duration - 0.001, (i + 0.5) / fps);
    await seek(t);
    await detectAndDraw(t);
    const frame = new VideoFrame(els.canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    venc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    while (venc.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 5));
    if (i % 3 === 0) progress(i + 1, total, started);
  }
  await venc.flush();
  venc.close();
  if (cancelled) return 'cancelled';

  if (ac && audio) {
    setStatus('Adding the original audio…');
    let aErr = null;
    const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: (e) => { aErr = e; } });
    aenc.configure(ac.config);
    const block = 4800;
    const end = Math.min(audio.length, Math.round((total / fps) * 48000));
    for (let s = 0; s < end; s += block) {
      if (aErr) throw aErr;
      const n = Math.min(block, end - s);
      const data = new Float32Array(n * channels);
      for (let c = 0; c < channels; c++) data.set(audio.getChannelData(c).subarray(s, s + n), c * n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: channels, timestamp: Math.round((s / 48000) * 1e6), data });
      aenc.encode(ad);
      ad.close();
      while (aenc.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 2));
    }
    await aenc.flush();
    aenc.close();
  }
  muxer.finalize();
  return { blob: new Blob([target.buffer], { type: 'video/mp4' }), ext: 'mp4', note: ac || !audio ? '' : ' The audio couldn’t be encoded in this browser, so the video is silent.' };
}

// ---------- Export path 2: MediaRecorder in real time (fallback) ----------

function recorderType() {
  const types = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
}

async function exportRealtime(fps) {
  const v = els.video;
  const type = recorderType();
  if (!type) throw new Error('This browser can’t record video. Try Chrome, Edge or Safari.');
  const stream = els.canvas.captureStream(fps);
  try {
    // An element can only be wired to Web Audio once, so keep the nodes.
    if (!rtAudio) {
      const ac = new AudioContext();
      const node = ac.createMediaElementSource(v);
      const dest = ac.createMediaStreamDestination();
      node.connect(dest);
      rtAudio = { ac, dest };
    }
    await rtAudio.ac.resume();
    rtAudio.dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
  } catch (e) { console.info('Recording without audio', e); }
  const chunks = [];
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8e6 });
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise((r) => (rec.onstop = r));
  resetTracking();
  await seek(0);
  v.muted = false;
  rec.start(500);
  const started = performance.now();
  await new Promise((resolve) => {
    const step = async () => {
      if (cancelled || v.ended) return resolve();
      await detectAndDraw(v.currentTime);
      progress(v.currentTime, v.duration, started);
      requestAnimationFrame(step);
    };
    v.onended = resolve;
    v.play().then(step, resolve);
  });
  v.pause();
  v.muted = true;
  rec.stop();
  await stopped;
  if (cancelled) return 'cancelled';
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  return { blob: new Blob(chunks, { type: type.split(';')[0] }), ext, note: ' This browser recorded in real time, so the overlay can lag a little on slow devices.' };
}

function progress(done, total, started) {
  const p = Math.min(1, done / total);
  els.barFill.style.width = `${(p * 100).toFixed(1)}%`;
  const el = (performance.now() - started) / 1000;
  const left = p > 0.02 ? el / p - el : NaN;
  els.progressText.textContent = `${Math.round(p * 100)}%${Number.isFinite(left) ? ` · about ${fmtDur(left)} left` : ''}`;
}

async function run() {
  if (!loadedFile || busy) return;
  busy = true; cancelled = false;
  els.run.disabled = true; els.cancel.hidden = false; els.bar.hidden = false;
  els.result.hidden = true; els.drop.classList.add('locked');
  els.options.querySelectorAll('input,select').forEach((e) => (e.disabled = true));
  const fps = Number(els.fps.value);
  try {
    await ensureModel();
    setStatus('Tracking gaze frame by frame. Keep this tab open.');
    let out = null;
    if (typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined') out = await exportWebCodecs(fps);
    if (!out) out = await exportRealtime(fps);
    if (out === 'cancelled') { setStatus('Stopped. Nothing was saved.'); return; }
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = URL.createObjectURL(out.blob);
    els.resultVideo.src = resultUrl;
    const base = loadedFile.name.replace(/\.[^.]+$/, '');
    lastBlob = out.blob;
    lastName = `${base}-gaze.${out.ext}`;
    els.download.href = resultUrl;
    els.download.download = `${base}-gaze.${out.ext}`;
    els.download.textContent = `Download ${out.ext.toUpperCase()} (${(out.blob.size / 1e6).toFixed(1)} MB)`;
    els.result.hidden = false;
    setStatus(`Done.${out.note}`, 'ok');
    els.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    console.error(e);
    setStatus(`Something went wrong: ${e.message}`, 'error');
  } finally {
    busy = false;
    els.run.disabled = false; els.cancel.hidden = true; els.bar.hidden = true;
    els.drop.classList.remove('locked');
    els.options.querySelectorAll('input,select').forEach((e) => (e.disabled = false));
  }
}

// ---------- Wiring ----------

els.file.addEventListener('change', () => openFile(els.file.files[0]));
els.drop.addEventListener('click', () => !busy && els.file.click());
els.drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); !busy && els.file.click(); } });
['dragenter', 'dragover'].forEach((n) => els.drop.addEventListener(n, (e) => { e.preventDefault(); els.drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((n) => els.drop.addEventListener(n, (e) => { e.preventDefault(); els.drop.classList.remove('over'); }));
els.drop.addEventListener('drop', (e) => openFile(e.dataTransfer.files[0]));
els.run.addEventListener('click', run);
// Inside a claude.ai preview the frame can't start downloads itself, so ask
// the host to save the file. On a normal site the link downloads as usual.
els.download.addEventListener('click', async (e) => {
  if (!window.claude?.use || !lastBlob) return;
  e.preventDefault();
  try {
    const d = await window.claude.use('downloads');
    if (!d) { setStatus('Saving isn’t available in this preview. Play the video above instead.', 'error'); return; }
    await d.save({ filename: lastName, data: lastBlob });
    setStatus('Saved.', 'ok');
  } catch (err) {
    if (err?.code !== 'declined') setStatus(`Couldn’t save the file: ${err?.message || err?.code || err}`, 'error');
  }
});
els.cancel.addEventListener('click', () => { cancelled = true; });
els.again.addEventListener('click', () => { els.file.value = ''; els.file.click(); });
els.options.addEventListener('change', async (e) => {
  if (busy || !loadedFile) return;
  if (e.target === els.faces) await ensureModel();
  resetTracking();
  // Redraw the current frame with the new settings.
  try { await seek(els.video.currentTime + 0.0005); await detectAndDraw(els.video.currentTime); setStatus('Preview updated.'); } catch { /* ignore */ }
});

if (typeof VideoEncoder === 'undefined' && !window.MediaRecorder) {
  setStatus('This browser can’t make videos. Try a recent Chrome, Edge or Safari.', 'error');
}
