// Draws the gaze overlay on a canvas that already holds the video frame.
import {
  LM,
  TUNING,
  DEG,
  dirFromAngles,
  lookLabel,
  lookingAt,
  rayToEdge,
  angleToBodyDeg,
} from './gaze.js';

const CYAN = '0, 224, 255';
const HIT = '255, 110, 88';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

function fmtDeg(v) {
  const s = v >= 0 ? '+' : '-';
  return `${s}${Math.abs(v).toFixed(1)}°`;
}

export function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

function panel(ctx, x, y, w, h, S, rgb = CYAN) {
  ctx.save();
  ctx.fillStyle = 'rgba(8, 12, 18, 0.78)';
  ctx.strokeStyle = `rgba(${rgb}, 0.6)`;
  ctx.lineWidth = Math.max(1, S);
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.restore();
}

function px(lm, i, w, h) {
  return { x: lm[i].x * w, y: lm[i].y * h };
}

function faceRoleLabel(f) {
  if (f.gender === 'male') return 'MAN';
  if (f.gender === 'female') return 'WOMAN';
  return `FACE ${f.id}`;
}

function drawBodyOutline(ctx, body, S, isHit) {
  const rgb = isHit ? HIT : '255, 190, 120';
  ctx.save();
  if (body.torsoQuad && body.torsoQuad.length >= 3) {
    ctx.beginPath();
    body.torsoQuad.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.fillStyle = `rgba(${rgb}, ${isHit ? 0.14 : 0.06})`;
    ctx.strokeStyle = `rgba(${rgb}, ${isHit ? 0.78 : 0.38})`;
    ctx.lineWidth = Math.max(1, (isHit ? 1.8 : 1.2) * S);
    ctx.fill();
    ctx.stroke();
  }
  ctx.strokeStyle = `rgba(${rgb}, ${isHit ? 0.6 : 0.28})`;
  ctx.lineWidth = Math.max(1, 1.2 * S);
  for (const c of body.capsules) {
    if (c.a.x === c.b.x && c.a.y === c.b.y) {
      ctx.beginPath();
      ctx.arc(c.a.x, c.a.y, c.r, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(c.a.x, c.a.y);
      ctx.lineTo(c.b.x, c.b.y);
      ctx.stroke();
    }
  }
  if (body.faceId === null && body.head) {
    const fs = Math.round(10 * S);
    const label = body.label || 'TARGET';
    ctx.font = `600 ${fs}px ${MONO}`;
    const tw = ctx.measureText(label).width;
    const pad = 4 * S;
    const x = body.box.cx - tw / 2 - pad;
    const y = Math.max(4, body.box.y - fs - pad * 2.5);
    panel(ctx, x, y, tw + pad * 2, fs + pad * 2, S, rgb);
    ctx.fillStyle = `rgba(${rgb}, 1)`;
    ctx.textBaseline = 'top';
    ctx.fillText(label, x + pad, y + pad);
  }
  ctx.restore();
}

function drawHitReticle(ctx, hit, w, h, S) {
  const { point, body } = hit;
  ctx.save();
  // Outer pulsing-style ring & crosshair.
  const r = 13 * S;
  ctx.fillStyle = `rgba(${HIT}, 0.22)`;
  ctx.beginPath();
  ctx.arc(point.x, point.y, r * 1.4, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = `rgba(${HIT}, 0.98)`;
  ctx.lineWidth = Math.max(1.5, 2 * S);
  ctx.beginPath();
  ctx.arc(point.x, point.y, r, 0, Math.PI * 2);
  ctx.stroke();

  const cr = 18 * S;
  ctx.beginPath();
  ctx.moveTo(point.x - cr, point.y); ctx.lineTo(point.x - r * 0.45, point.y);
  ctx.moveTo(point.x + r * 0.45, point.y); ctx.lineTo(point.x + cr, point.y);
  ctx.moveTo(point.x, point.y - cr); ctx.lineTo(point.x, point.y - r * 0.45);
  ctx.moveTo(point.x, point.y + r * 0.45); ctx.lineTo(point.x, point.y + cr);
  ctx.stroke();

  ctx.fillStyle = `rgba(255, 255, 255, 0.95)`;
  ctx.beginPath();
  ctx.arc(point.x, point.y, 3.2 * S, 0, Math.PI * 2);
  ctx.fill();

  // Hit badge near the reticle.
  const text = `LOOKING AT ${body.label}`;
  const fs = Math.round(11 * S);
  ctx.font = `700 ${fs}px ${MONO}`;
  const tw = ctx.measureText(text).width;
  const pad = 5 * S;
  let bx = point.x + 20 * S;
  let by = point.y - (fs + pad * 2) / 2;
  if (bx + tw + pad * 2 > w - 6) bx = point.x - tw - pad * 2 - 20 * S;
  bx = Math.max(6, Math.min(w - tw - pad * 2 - 6, bx));
  by = Math.max(6, Math.min(h - fs - pad * 2 - 6, by));
  panel(ctx, bx, by, tw + pad * 2, fs + pad * 2, S, HIT);
  ctx.fillStyle = `rgba(${HIT}, 1)`;
  ctx.textBaseline = 'top';
  ctx.fillText(text, bx + pad, by + pad);
  ctx.restore();
}

function drawRay(ctx, f, w, h, S, targets = [], extendToEdge = false) {
  const { lm, box } = f;
  const r = px(lm, LM.rightIris, w, h);
  const l = px(lm, LM.leftIris, w, h);
  const o = { x: (r.x + l.x) / 2, y: (r.y + l.y) / 2 };
  const d = dirFromAngles(f.yaw, f.pitch);
  const planar = Math.hypot(d.x, d.y);

  // Iris rings.
  const ir = Math.max(2 * S, Math.hypot(lm[469].x * w - r.x, lm[469].y * h - r.y));
  ctx.save();
  ctx.strokeStyle = `rgba(${CYAN}, 0.95)`;
  ctx.lineWidth = Math.max(1, 1.4 * S);
  for (const p of [r, l]) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, ir, 0, Math.PI * 2);
    ctx.stroke();
  }

  const offCamera = Math.acos(Math.min(1, Math.max(-1, d.z))) * DEG;
  if (offCamera < TUNING.atCameraDeg || planar < 1e-4) {
    // Looking (nearly) into the camera: show a target ring instead of a ray.
    ctx.beginPath();
    ctx.arc(o.x, o.y, box.w * 0.18, 0, Math.PI * 2);
    ctx.setLineDash([4 * S, 4 * S]);
    ctx.stroke();
    ctx.restore();
    return { origin: o, hit: null, missDeg: null };
  }

  const ux = d.x / planar, uy = -d.y / planar; // image space, y down
  const dir2 = { x: ux, y: uy };
  const candidateTargets = targets.filter((t) => t.faceId !== f.id);
  const hit = lookingAt(o, dir2, candidateTargets);

  let len;
  let ex, ey;
  if (hit) {
    len = hit.t;
    ex = hit.point.x;
    ey = hit.point.y;
  } else if (extendToEdge) {
    const edge = rayToEdge(o, dir2, w, h);
    len = edge.t;
    ex = edge.x;
    ey = edge.y;
  } else {
    len = box.w * 2.6 * planar;
    ex = o.x + ux * len;
    ey = o.y + uy * len;
  }

  const color = hit ? HIT : CYAN;
  const ang = hit ? Math.atan2(ey - o.y, ex - o.x) : Math.atan2(uy, ux);
  const spread = hit ? 0.065 : 0.1; // tighter lock-on cone when hitting a target body
  ctx.fillStyle = `rgba(${color}, ${hit ? 0.24 : 0.2})`;
  ctx.beginPath();
  ctx.moveTo(o.x, o.y);
  ctx.lineTo(o.x + Math.cos(ang - spread) * len, o.y + Math.sin(ang - spread) * len);
  ctx.lineTo(o.x + Math.cos(ang + spread) * len, o.y + Math.sin(ang + spread) * len);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = `rgba(${color}, 0.96)`;
  ctx.lineWidth = Math.max(1.5, (hit ? 2.6 : 2.2) * S);
  ctx.beginPath();
  ctx.moveTo(o.x, o.y);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  // Thin rays from each eye converging toward the hit point or ray end.
  ctx.lineWidth = Math.max(1, 1.1 * S);
  ctx.strokeStyle = `rgba(${color}, 0.68)`;
  for (const p of [r, l]) {
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    if (hit) ctx.lineTo(ex, ey);
    else ctx.lineTo(p.x + ux * len * 0.85, p.y + uy * len * 0.85);
    ctx.stroke();
  }

  if (!hit) {
    ctx.fillStyle = `rgba(${color}, 1)`;
    ctx.beginPath();
    ctx.arc(ex, ey, 3.2 * S, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  let missDeg = null;
  if (!hit && candidateTargets.length) {
    missDeg = Math.min(...candidateTargets.map((b) => angleToBodyDeg(o, dir2, b)));
  }
  return { origin: o, hit, missDeg };
}

function drawTag(ctx, f, w, h, S, isTarget = false) {
  const { box } = f;
  const role = faceRoleLabel(f);
  const conf = typeof f.pMale === 'number'
    ? ` ${Math.round((f.gender === 'male' ? f.pMale : f.gender === 'female' ? 1 - f.pMale : Math.max(f.pMale, 1 - f.pMale)) * 100)}%`
    : '';
  const label = isTarget
    ? `${role}${conf} · TARGET`
    : `${role}${conf}  Y ${fmtDeg(f.yaw)}  P ${fmtDeg(f.pitch)}  ${lookLabel(f.yaw, f.pitch)}`;
  const rgb = isTarget ? HIT : CYAN;
  const fs = Math.round(11 * S);
  ctx.save();
  ctx.font = `600 ${fs}px ${MONO}`;
  const tw = ctx.measureText(label).width;
  const pad = 5 * S;
  let x = box.cx - tw / 2 - pad;
  let y = box.y - fs - pad * 3;
  x = Math.max(4, Math.min(w - tw - pad * 2 - 4, x));
  y = Math.max(4, y);
  panel(ctx, x, y, tw + pad * 2, fs + pad * 2, S, rgb);
  ctx.fillStyle = `rgba(${rgb}, 1)`;
  ctx.textBaseline = 'top';
  ctx.fillText(label, x + pad, y + pad);
  ctx.restore();
}

function drawMesh(ctx, f, w, h, S) {
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  const r = Math.max(0.8, 0.9 * S);
  for (let i = 0; i < 468; i += 2) {
    const p = f.lm[i];
    ctx.fillRect(p.x * w - r / 2, p.y * h - r / 2, r, r);
  }
  ctx.restore();
}

function drawHud(ctx, faces, primary, t, w, h, S, meta = {}) {
  const fs = Math.round(11 * S);
  const lh = fs * 1.45;
  const modeLabel = meta.pairMode === 'm2f' ? 'MAN → WOMAN' : 'ALL FACES';
  const lines = [
    [`${fmtTime(t)}`, modeLabel],
    [`FACES ${faces.length}`, meta.pairNote || (primary ? `TRACKING ${faceRoleLabel(primary)}` : 'NO FACE')],
  ];
  if (primary) {
    if (meta.hit) {
      lines.push([`LOOKING AT`, meta.hit.body.label]);
    } else if (meta.missDeg !== null && meta.missDeg !== undefined) {
      lines.push([`LOOKING`, 'AWAY']);
    } else {
      lines.push([`LOOKING`, lookLabel(primary.yaw, primary.pitch)]);
    }
    lines.push([`YAW ${fmtDeg(primary.yaw)}`, `PITCH ${fmtDeg(primary.pitch)}`]);
    lines.push([`HEAD ${fmtDeg(primary.gaze.head.yaw)}`, `EYES ${fmtDeg(primary.gaze.eyeYaw)}`]);
    lines.push([`EYES OPEN`, `${Math.round(primary.gaze.openness * 100)}%`]);
  }
  const pad = 8 * S;
  const colW = 126 * S;
  const pw = colW * 2 + pad * 2;
  const ph = lines.length * lh + pad * 2 - (lh - fs);
  const x = 12 * S, y = 12 * S;
  const rgb = meta.hit ? HIT : CYAN;
  panel(ctx, x, y, pw, ph, S, rgb);
  ctx.save();
  ctx.font = `600 ${fs}px ${MONO}`;
  ctx.textBaseline = 'top';
  lines.forEach(([a, b], i) => {
    ctx.fillStyle = i === 0 ? 'rgba(255,255,255,0.95)' : i === 2 && meta.hit ? `rgba(${HIT}, 1)` : `rgba(${CYAN}, 1)`;
    ctx.fillText(a, x + pad, y + pad + i * lh);
    ctx.fillStyle = i === 2 && meta.hit ? `rgba(${HIT}, 1)` : 'rgba(255,255,255,0.82)';
    ctx.fillText(b, x + pad + colW, y + pad + i * lh);
  });
  ctx.restore();
}

function drawTopDown(ctx, f, x, y, size, S) {
  panel(ctx, x, y, size, size, S);
  const fs = Math.round(9 * S);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, size, size);
  ctx.clip();
  // Grid.
  ctx.strokeStyle = `rgba(${CYAN}, 0.15)`;
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const g = (size / 4) * i;
    ctx.beginPath(); ctx.moveTo(x + g, y); ctx.lineTo(x + g, y + size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, y + g); ctx.lineTo(x + size, y + g); ctx.stroke();
  }
  const cx = x + size / 2, cy = y + size * 0.42;
  const R = size * 0.09;
  // Camera at the bottom.
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  const camY = y + size - 12 * S;
  ctx.fillRect(cx - 6 * S, camY - 3 * S, 12 * S, 6 * S);
  // Gaze cone (yaw only; down on the panel is toward the camera).
  const g = f.yaw / (180 / Math.PI);
  const len = size * 0.55;
  const sp = 0.16;
  ctx.fillStyle = `rgba(${CYAN}, 0.3)`;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.sin(g - sp) * len, cy + Math.cos(g - sp) * len);
  ctx.lineTo(cx + Math.sin(g + sp) * len, cy + Math.cos(g + sp) * len);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = `rgba(${CYAN}, 1)`;
  ctx.lineWidth = Math.max(1, 1.5 * S);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.sin(g) * len, cy + Math.cos(g) * len);
  ctx.stroke();
  // Head and nose.
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.stroke();
  const hy = f.gaze.head.yaw / (180 / Math.PI);
  ctx.beginPath();
  ctx.moveTo(cx + Math.sin(hy) * R, cy + Math.cos(hy) * R);
  ctx.lineTo(cx + Math.sin(hy) * R * 1.6, cy + Math.cos(hy) * R * 1.6);
  ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.font = `600 ${fs}px ${MONO}`;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.textBaseline = 'top';
  ctx.fillText('TOP-DOWN (YAW)', x + 5 * S, y + 4 * S);
  ctx.restore();
}

function drawEyeInset(ctx, src, f, x, y, iw, ih, w, h, S) {
  panel(ctx, x, y, iw, ih, S);
  const lm = f.lm;
  const pts = [LM.rightEyeOuter, LM.rightEyeInner, LM.leftEyeInner, LM.leftEyeOuter, LM.rightEyeTop, LM.leftEyeTop, LM.rightEyeBottom, LM.leftEyeBottom]
    .map((i) => px(lm, i, w, h));
  let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
  let y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
  const padX = (x1 - x0) * 0.12;
  x0 -= padX; x1 += padX;
  // Match the inset's aspect ratio.
  const innerW = iw - 8 * S, innerH = ih - 22 * S;
  const want = innerW / innerH;
  const cyy = (y0 + y1) / 2;
  let cw = x1 - x0, ch = cw / want;
  if (ch < (y1 - y0) * 1.4) { ch = (y1 - y0) * 1.4; cw = ch * want; }
  const sx = (x0 + x1) / 2 - cw / 2, sy = cyy - ch / 2;
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  try {
    ctx.drawImage(src, sx, sy, cw, ch, x + 4 * S, y + 18 * S, innerW, innerH);
  } catch (e) { /* off-frame crop, skip */ }
  // Iris rings inside the inset.
  const k = innerW / cw;
  ctx.strokeStyle = `rgba(${CYAN}, 1)`;
  ctx.lineWidth = Math.max(1, 1.4 * S);
  for (const [c, edge] of [[LM.rightIris, 469], [LM.leftIris, 474]]) {
    const p = px(lm, c, w, h);
    const e = px(lm, edge, w, h);
    const r = Math.hypot(e.x - p.x, e.y - p.y) * k;
    ctx.beginPath();
    ctx.arc(x + 4 * S + (p.x - sx) * k, y + 18 * S + (p.y - sy) * k, Math.max(2, r), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.font = `600 ${Math.round(9 * S)}px ${MONO}`;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.textBaseline = 'top';
  ctx.fillText(`EYE TRACK  ${faceRoleLabel(f)}`, x + 5 * S, y + 4 * S);
  ctx.restore();
}

// opts: { ray, tags, hud, topdown, eyes, mesh, body, pairMode }
// extra: { sources, targets, pairNote }
export function drawOverlay(ctx, src, faces, opts, t, extra = {}) {
  const w = ctx.canvas.width, h = ctx.canvas.height;
  const S = Math.max(0.6, Math.min(w, h) / 720);
  const sources = extra.sources && extra.sources.length ? extra.sources : faces;
  const targets = extra.targets || [];
  const targetFaceIds = new Set(targets.map((b) => b.faceId).filter((id) => id !== null));

  let primary = sources[0] || null;
  if (!primary) {
    for (const f of faces) if (!primary || f.box.w > primary.box.w) primary = f;
  }

  // First pass: mesh & pre-compute hits so body outlines light up before the ray draws over them.
  const hitBodyIds = new Set();
  let primaryHit = null;
  let primaryMissDeg = null;
  for (const f of faces) {
    if (opts.mesh) drawMesh(ctx, f, w, h, S);
  }

  const extendToEdge = false;
  if (opts.ray && opts.body) {
    for (const f of sources) {
      const r = px(f.lm, LM.rightIris, w, h);
      const l = px(f.lm, LM.leftIris, w, h);
      const o = { x: (r.x + l.x) / 2, y: (r.y + l.y) / 2 };
      const d = dirFromAngles(f.yaw, f.pitch);
      const planar = Math.hypot(d.x, d.y);
      const offCamera = Math.acos(Math.min(1, Math.max(-1, d.z))) * DEG;
      if (offCamera >= TUNING.atCameraDeg && planar >= 1e-4) {
        const cands = targets.filter((b) => b.faceId !== f.id);
        const hRes = lookingAt(o, { x: d.x / planar, y: -d.y / planar }, cands);
        if (hRes) hitBodyIds.add(hRes.body.id);
      }
    }
  }

  if (opts.body) {
    for (const b of targets) {
      drawBodyOutline(ctx, b, S, hitBodyIds.has(b.id));
    }
  }

  if (opts.ray) {
    for (const f of sources) {
      const res = drawRay(ctx, f, w, h, S, targets, extendToEdge);
      if (res.hit) drawHitReticle(ctx, res.hit, w, h, S);
      if (primary && f.id === primary.id) {
        primaryHit = res.hit;
        primaryMissDeg = res.missDeg;
      }
    }
  }

  if (opts.hud) {
    drawHud(ctx, faces, primary, t, w, h, S, {
      pairMode: opts.pairMode,
      pairNote: extra.pairNote,
      hit: primaryHit,
      missDeg: primaryMissDeg,
    });
  }
  if (opts.tags) {
    for (const f of faces) {
      drawTag(ctx, f, w, h, S, opts.pairMode === 'm2f' && targetFaceIds.has(f.id) && !sources.includes(f));
    }
  }
  if (primary) {
    const size = 120 * S;
    let x = 12 * S;
    const y = h - size - 12 * S;
    if (opts.topdown) { drawTopDown(ctx, primary, x, y, size, S); x += size + 8 * S; }
    if (opts.eyes) drawEyeInset(ctx, src, primary, x, y, size * 1.5, size, w, h, S);
  }
  drawBrand(ctx, w, h, S);
}

// Site name and address, bottom right of every frame.
function drawBrand(ctx, w, h, S) {
  const name = 'GAZE TRACKER';
  const url = 'gaze-tracker-generator.pages.dev';
  const big = Math.round(16 * S), small = Math.round(10 * S), pad = 8 * S;
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.textAlign = 'right';
  ctx.font = `600 ${small}px ${MONO}`;
  let tw = ctx.measureText(url).width;
  ctx.font = `800 ${big}px ${MONO}`;
  tw = Math.max(tw, ctx.measureText(name).width);
  const pw = tw + pad * 2, ph = big + small + pad * 2 + 4 * S;
  const x = w - pw - 12 * S, y = h - ph - 12 * S;
  panel(ctx, x, y, pw, ph, S, '215, 255, 63');
  ctx.fillStyle = '#d7ff3f';
  ctx.fillText(name, x + pw - pad, y + pad);
  ctx.font = `600 ${small}px ${MONO}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.fillText(url, x + pw - pad, y + pad + big + 4 * S);
  ctx.restore();
}
