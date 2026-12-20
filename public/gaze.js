// Gaze math. Pure functions, no DOM, so they can be tested in Node.
//
// Conventions used everywhere in this file (camera frame):
//   x points to the right of the image, y points up, z points from the face
//   toward the camera. Yaw > 0 means turned toward the right side of the
//   image, pitch > 0 means looking up.

export const DEG = 180 / Math.PI;

// MediaPipe face mesh landmark indices.
export const LM = {
  rightEyeOuter: 33,   // subject's right eye, shows on the image's left
  rightEyeInner: 133,
  rightEyeTop: 159,
  rightEyeBottom: 145,
  leftEyeInner: 362,   // subject's left eye, shows on the image's right
  leftEyeOuter: 263,
  leftEyeTop: 386,
  leftEyeBottom: 374,
  rightIris: 468,
  leftIris: 473,
  noseTip: 1,
  faceLeft: 234,       // image-left edge of the face
  faceRight: 454,      // image-right edge of the face
  forehead: 10,
  chin: 152,
};

// MediaPipe pose landmark indices (33-point pose model).
export const POSE_LM = {
  nose: 0,
  leftEye: 2,
  rightEye: 5,
  leftEar: 7,
  rightEar: 8,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
};

// Tunable gains. Eye angles are estimates: an iris that sits a quarter of
// the eye width off centre is treated as roughly 35 degrees of eye rotation.
export const TUNING = {
  eyeYawGain: 70,      // degrees per unit of normalised iris offset
  eyeYawMax: 40,
  eyePitchGain: 32,    // degrees per unit of (lookUp - lookDown) blendshape
  eyePitchMax: 30,
  atCameraDeg: 10,     // within this angle of the camera counts as "at camera"
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Head rotation from MediaPipe's facial transformation matrix
// (16 numbers, column major). Returns the forward vector of the face
// (out of the face) plus yaw/pitch/roll in degrees.
export function headPoseFromMatrix(data) {
  // Column 2 of the rotation part is where the face's +z (out of the face) goes.
  const fx = data[8], fy = data[9], fz = data[10];
  const n = Math.hypot(fx, fy, fz) || 1;
  const f = { x: fx / n, y: fy / n, z: fz / n };
  // Column 0 is where the face's +x goes; used for roll.
  const rx = data[0], ry = data[1];
  return {
    forward: f,
    yaw: Math.atan2(f.x, f.z) * DEG,
    pitch: Math.atan2(f.y, Math.hypot(f.x, f.z)) * DEG,
    roll: Math.atan2(ry, rx) * DEG,
  };
}

// Where the iris sits between the two eye corners, measured along the
// eye's own axis so head roll doesn't matter. Returns -1..1 roughly:
// negative = iris toward the image's left, positive = toward the right.
export function irisOffset(lm, cornerA, cornerB, iris, w, h) {
  // Order corners left-to-right in the image.
  let a = lm[cornerA], b = lm[cornerB];
  if (a.x > b.x) [a, b] = [b, a];
  const ax = a.x * w, ay = a.y * h, bx = b.x * w, by = b.y * h;
  const ix = lm[iris].x * w, iy = lm[iris].y * h;
  const ex = bx - ax, ey = by - ay;
  const len2 = ex * ex + ey * ey || 1;
  const t = ((ix - ax) * ex + (iy - ay) * ey) / len2; // 0 at left corner, 1 at right
  return (t - 0.5) * 2;
}

export function blend(blendshapes, name) {
  if (!blendshapes) return 0;
  const c = blendshapes.find((b) => b.categoryName === name);
  return c ? c.score : 0;
}

// Full gaze estimate for one face.
//   lm: 478 normalised landmarks, matrix: 16 numbers, shapes: blendshape list
export function estimateGaze(lm, matrix, shapes, w, h) {
  const head = headPoseFromMatrix(matrix);

  // Horizontal eye rotation from iris position inside each eye.
  const offR = irisOffset(lm, LM.rightEyeOuter, LM.rightEyeInner, LM.rightIris, w, h);
  const offL = irisOffset(lm, LM.leftEyeInner, LM.leftEyeOuter, LM.leftIris, w, h);
  const irisOff = (offR + offL) / 2;
  const eyeYaw = clamp(irisOff * TUNING.eyeYawGain, -TUNING.eyeYawMax, TUNING.eyeYawMax);

  // Vertical eye rotation from the model's eye-look blendshapes. Up/down is
  // symmetric between the eyes, so averaging both avoids left/right naming.
  const up = (blend(shapes, 'eyeLookUpLeft') + blend(shapes, 'eyeLookUpRight')) / 2;
  const down = (blend(shapes, 'eyeLookDownLeft') + blend(shapes, 'eyeLookDownRight')) / 2;
  const eyePitch = clamp((up - down) * TUNING.eyePitchGain, -TUNING.eyePitchMax, TUNING.eyePitchMax);

  const blinkL = blend(shapes, 'eyeBlinkLeft');
  const blinkR = blend(shapes, 'eyeBlinkRight');

  return {
    head,
    eyeYaw,
    eyePitch,
    yaw: head.yaw + eyeYaw,
    pitch: head.pitch + eyePitch,
    eyesClosed: (blinkL + blinkR) / 2 > 0.55,
    openness: 1 - (blinkL + blinkR) / 2,
  };
}

export function dirFromAngles(yawDeg, pitchDeg) {
  const y = yawDeg / DEG, p = pitchDeg / DEG;
  return { x: Math.sin(y) * Math.cos(p), y: Math.sin(p), z: Math.cos(y) * Math.cos(p) };
}

export function lookLabel(yaw, pitch) {
  const off = Math.acos(clamp(dirFromAngles(yaw, pitch).z, -1, 1)) * DEG;
  if (off < TUNING.atCameraDeg) return 'AT CAMERA';
  const parts = [];
  if (pitch > 8) parts.push('UP');
  if (pitch < -8) parts.push('DOWN');
  // Yaw is in image terms: > 0 means toward the image's right.
  if (yaw > 8) parts.push('RIGHT');
  if (yaw < -8) parts.push('LEFT');
  return parts.length ? parts.join('-') : 'AHEAD';
}

// Pixel bounds of a face from its landmarks.
export function faceBox(lm, w, h) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 468; i++) {
    const p = lm[i];
    if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
  }
  return { x: x0 * w, y: y0 * h, w: (x1 - x0) * w, h: (y1 - y0) * h, cx: ((x0 + x1) / 2) * w, cy: ((y0 + y1) / 2) * h };
}

export function genderLabel(pMale) {
  if (pMale === null || pMale === undefined || Number.isNaN(pMale)) return 'unknown';
  if (pMale >= 0.55) return 'male';
  if (pMale <= 0.45) return 'female';
  return 'unknown';
}

// Keeps a stable id, smooth angles, and smoothed gender probability across frames.
export class FaceTracker {
  constructor(alpha = 0.45, genderAlpha = 0.25) {
    this.alpha = alpha;
    this.genderAlpha = genderAlpha;
    this.tracks = [];
    this.nextId = 1;
  }
  reset() { this.tracks = []; this.nextId = 1; }
  update(faces) {
    // faces: [{box, gaze, pMale?}] -> adds id, smoothed yaw/pitch, pMale, gender, needsGender
    const used = new Set();
    const out = [];
    for (const f of faces) {
      let best = null, bestD = Infinity;
      for (const t of this.tracks) {
        if (used.has(t)) continue;
        const d = Math.hypot(t.cx - f.box.cx, t.cy - f.box.cy);
        if (d < bestD && d < Math.max(f.box.w, 40) * 0.9) { best = t; bestD = d; }
      }
      if (!best) {
        best = {
          id: this.nextId++,
          yaw: f.gaze.yaw,
          pitch: f.gaze.pitch,
          cx: f.box.cx,
          cy: f.box.cy,
          age: 0,
          frames: 0,
          pMale: null,
          genderSamples: 0,
        };
        this.tracks.push(best);
      } else {
        const a = this.alpha;
        // Hold the last direction during a blink instead of jumping.
        if (!f.gaze.eyesClosed) {
          best.yaw = a * f.gaze.yaw + (1 - a) * best.yaw;
          best.pitch = a * f.gaze.pitch + (1 - a) * best.pitch;
        }
      }
      if (typeof f.pMale === 'number' && Number.isFinite(f.pMale)) {
        if (best.pMale === null) best.pMale = f.pMale;
        else best.pMale = this.genderAlpha * f.pMale + (1 - this.genderAlpha) * best.pMale;
        best.genderSamples++;
      }
      best.cx = f.box.cx; best.cy = f.box.cy; best.age = 0; best.frames++;
      used.add(best);
      const needsGender = best.genderSamples < 4 || (best.frames % 8 === 0 && best.genderSamples < 20);
      out.push({
        ...f,
        id: best.id,
        yaw: best.yaw,
        pitch: best.pitch,
        pMale: best.pMale,
        gender: genderLabel(best.pMale),
        genderSamples: best.genderSamples,
        needsGender,
      });
    }
    for (const t of this.tracks) if (!used.has(t)) t.age++;
    this.tracks = this.tracks.filter((t) => t.age < 15);
    out.sort((p, q) => p.id - q.id);
    return out;
  }
  updateGender(id, pMale) {
    if (typeof pMale !== 'number' || !Number.isFinite(pMale)) return;
    const t = this.tracks.find((tr) => tr.id === id);
    if (!t) return;
    if (t.pMale === null) t.pMale = pMale;
    else t.pMale = this.genderAlpha * pMale + (1 - this.genderAlpha) * t.pMale;
    t.genderSamples++;
  }
}

// ---------- Pose body regions & ray-to-body intersection ----------

function posePt(pose, idx, w, h, minVis = 0.35) {
  const p = pose?.[idx];
  if (!p) return null;
  if (typeof p.visibility === 'number' && p.visibility < minVis) return null;
  return { x: p.x * w, y: p.y * h };
}

function poseHeadPoint(pose, w, h) {
  const nose = posePt(pose, POSE_LM.nose, w, h, 0.25);
  if (nose) return nose;
  const le = posePt(pose, POSE_LM.leftEye, w, h, 0.25);
  const re = posePt(pose, POSE_LM.rightEye, w, h, 0.25);
  if (le && re) return { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 };
  const ls = posePt(pose, POSE_LM.leftShoulder, w, h, 0.25);
  const rs = posePt(pose, POSE_LM.rightShoulder, w, h, 0.25);
  if (ls && rs) {
    const sw = Math.hypot(ls.x - rs.x, ls.y - rs.y);
    return { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 - sw * 0.55 };
  }
  return null;
}

// Builds labeled geometry (torso quad + capsules + bbox) for one pose.
export function buildPoseBody(pose, w, h, id, label) {
  const ls = posePt(pose, POSE_LM.leftShoulder, w, h);
  const rs = posePt(pose, POSE_LM.rightShoulder, w, h);
  const lh = posePt(pose, POSE_LM.leftHip, w, h);
  const rh = posePt(pose, POSE_LM.rightHip, w, h);
  const head = poseHeadPoint(pose, w, h);
  const le = posePt(pose, POSE_LM.leftEar, w, h, 0.25);
  const re = posePt(pose, POSE_LM.rightEar, w, h, 0.25);

  const shoulderW = ls && rs ? Math.hypot(ls.x - rs.x, ls.y - rs.y) : Math.min(w, h) * 0.14;
  const baseR = Math.max(8, shoulderW * 0.16);
  const capsules = [];
  let torsoQuad = null;

  if (head) {
    const earW = le && re ? Math.hypot(le.x - re.x, le.y - re.y) : 0;
    const hr = Math.max(10, earW > 10 ? earW * 0.65 : shoulderW * 0.28);
    capsules.push({ a: head, b: head, r: hr, region: 'HEAD' });
    if (ls && rs) {
      const shMid = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
      capsules.push({ a: head, b: shMid, r: Math.max(8, shoulderW * 0.2), region: 'NECK' });
    }
  }

  if (ls && rs && lh && rh) {
    // Expand torso slightly left/right for natural body silhouette.
    const sx = ls.x - rs.x, sy = ls.y - rs.y;
    const sl = Math.hypot(sx, sy) || 1;
    const nx = (sx / sl) * shoulderW * 0.18, ny = (sy / sl) * shoulderW * 0.18;
    const hx = lh.x - rh.x, hy = lh.y - rh.y;
    const hl = Math.hypot(hx, hy) || 1;
    const hnx = (hx / hl) * shoulderW * 0.2, hny = (hy / hl) * shoulderW * 0.2;
    torsoQuad = [
      { x: rs.x - nx, y: rs.y - ny },
      { x: ls.x + nx, y: ls.y + ny },
      { x: lh.x + hnx, y: lh.y + hny },
      { x: rh.x - hnx, y: rh.y - hny },
    ];
  } else if (ls && rs) {
    // Upper-body crop: infer torso downwards from shoulders.
    const drop = Math.max(40, shoulderW * 1.45);
    const sx = ls.x - rs.x, sy = ls.y - rs.y;
    const sl = Math.hypot(sx, sy) || 1;
    const nx = (sx / sl) * shoulderW * 0.18, ny = (sy / sl) * shoulderW * 0.18;
    torsoQuad = [
      { x: rs.x - nx, y: rs.y - ny },
      { x: ls.x + nx, y: ls.y + ny },
      { x: ls.x + nx, y: Math.min(h, ls.y + drop) },
      { x: rs.x - nx, y: Math.min(h, rs.y + drop) },
    ];
  }

  const limbDefs = [
    [POSE_LM.leftShoulder, POSE_LM.leftElbow, 'UPPER ARM', baseR * 0.85],
    [POSE_LM.leftElbow, POSE_LM.leftWrist, 'FOREARM', baseR * 0.72],
    [POSE_LM.rightShoulder, POSE_LM.rightElbow, 'UPPER ARM', baseR * 0.85],
    [POSE_LM.rightElbow, POSE_LM.rightWrist, 'FOREARM', baseR * 0.72],
    [POSE_LM.leftHip, POSE_LM.leftKnee, 'THIGH', baseR * 1.05],
    [POSE_LM.leftKnee, POSE_LM.leftAnkle, 'LOWER LEG', baseR * 0.82],
    [POSE_LM.rightHip, POSE_LM.rightKnee, 'THIGH', baseR * 1.05],
    [POSE_LM.rightKnee, POSE_LM.rightAnkle, 'LOWER LEG', baseR * 0.82],
  ];
  for (const [iA, iB, region, r] of limbDefs) {
    const a = posePt(pose, iA, w, h);
    const b = posePt(pose, iB, w, h);
    if (a && b) capsules.push({ a, b, r, region });
  }

  // Overall bounding box for UI & fallback center.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of capsules) {
    x0 = Math.min(x0, c.a.x - c.r, c.b.x - c.r);
    y0 = Math.min(y0, c.a.y - c.r, c.b.y - c.r);
    x1 = Math.max(x1, c.a.x + c.r, c.b.x + c.r);
    y1 = Math.max(y1, c.a.y + c.r, c.b.y + c.r);
  }
  if (torsoQuad) {
    for (const p of torsoQuad) {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
  }
  if (!Number.isFinite(x0)) return null;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const shMid = ls && rs ? { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 } : null;
  const hipMid = lh && rh ? { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 } : null;

  return {
    id,
    label,
    pose,
    head,
    shMid,
    hipMid,
    torsoQuad,
    capsules,
    box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0, cx, cy },
    faceId: null,
  };
}

// Fallback body built from a face box when PoseLandmarker missed that person.
export function buildFaceFallbackBody(f, w, h, label) {
  const b = f.box;
  const hr = Math.max(b.w, b.h) * 0.56;
  const head = { x: b.cx, y: b.cy };
  const shY = Math.min(h, b.y + b.h * 1.28);
  const shHalf = b.w * 1.05;
  const botY = Math.min(h, b.y + b.h * 4.2);
  const torsoQuad = [
    { x: Math.max(0, b.cx - shHalf), y: shY },
    { x: Math.min(w, b.cx + shHalf), y: shY },
    { x: Math.min(w, b.cx + shHalf * 0.9), y: botY },
    { x: Math.max(0, b.cx - shHalf * 0.9), y: botY },
  ];
  const capsules = [
    { a: head, b: head, r: hr, region: 'FACE' },
    { a: { x: b.cx, y: b.y + b.h }, b: { x: b.cx, y: shY }, r: b.w * 0.34, region: 'NECK' },
  ];
  const x0 = Math.max(0, Math.min(b.cx - shHalf, head.x - hr));
  const y0 = Math.max(0, head.y - hr);
  const x1 = Math.min(w, Math.max(b.cx + shHalf, head.x + hr));
  const y1 = Math.min(h, botY);
  return {
    id: `face-${f.id}`,
    label,
    pose: null,
    head,
    shMid: { x: b.cx, y: shY },
    hipMid: { x: b.cx, y: botY },
    torsoQuad,
    capsules,
    box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 },
    faceId: f.id,
  };
}

// Associates detected poses with tracked faces. Returns:
//   { bodies: Body[], faceToBody: Map<faceId, Body>, unmatchedBodies: Body[] }
export function matchPosesToFaces(faces, poses, w, h) {
  const bodies = [];
  const usedPoses = new Set();
  const faceToBody = new Map();

  for (const f of faces) {
    let bestIdx = -1, bestD = Infinity;
    for (let i = 0; i < (poses || []).length; i++) {
      if (usedPoses.has(i)) continue;
      const head = poseHeadPoint(poses[i], w, h);
      if (!head) continue;
      const d = Math.hypot(head.x - f.box.cx, head.y - f.box.cy);
      if (d < bestD && d < Math.max(f.box.w, 60) * 1.6) {
        bestD = d;
        bestIdx = i;
      }
    }
    const label = f.gender === 'male' ? 'MAN' : f.gender === 'female' ? 'WOMAN' : `PERSON ${f.id}`;
    if (bestIdx >= 0) {
      usedPoses.add(bestIdx);
      const body = buildPoseBody(poses[bestIdx], w, h, `pose-${bestIdx}`, label);
      if (body) {
        body.faceId = f.id;
        bodies.push(body);
        faceToBody.set(f.id, body);
        continue;
      }
    }
    const fb = buildFaceFallbackBody(f, w, h, label);
    bodies.push(fb);
    faceToBody.set(f.id, fb);
  }

  const unmatchedBodies = [];
  for (let i = 0; i < (poses || []).length; i++) {
    if (usedPoses.has(i)) continue;
    const body = buildPoseBody(poses[i], w, h, `pose-${i}`, `BODY ${i + 1}`);
    if (body) {
      bodies.push(body);
      unmatchedBodies.push(body);
    }
  }
  return { bodies, faceToBody, unmatchedBodies };
}

function raySegmentT(ox, oy, ux, uy, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const denom = ux * vy - uy * vx;
  if (Math.abs(denom) < 1e-8) return null;
  const wx = ax - ox, wy = ay - oy;
  const t = (wx * vy - wy * vx) / denom;
  const s = (wx * uy - wy * ux) / denom;
  if (t >= 0 && s >= 0 && s <= 1) return t;
  return null;
}

function rayCircleT(ox, oy, ux, uy, cx, cy, r) {
  const fx = ox - cx, fy = oy - cy;
  const b = 2 * (fx * ux + fy * uy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t1 = (-b - s) / 2;
  if (t1 >= 0) return t1;
  const t2 = (-b + s) / 2;
  if (t2 >= 0) return t2;
  return null;
}

function rayCapsuleT(ox, oy, ux, uy, ax, ay, bx, by, r) {
  let best = null;
  const pick = (t) => { if (t !== null && (best === null || t < best)) best = t; };
  pick(rayCircleT(ox, oy, ux, uy, ax, ay, r));
  pick(rayCircleT(ox, oy, ux, uy, bx, by, r));
  const vx = bx - ax, vy = by - ay;
  const len = Math.hypot(vx, vy);
  if (len > 1e-5) {
    const nx = (-vy / len) * r, ny = (vx / len) * r;
    pick(raySegmentT(ox, oy, ux, uy, ax + nx, ay + ny, bx + nx, by + ny));
    pick(raySegmentT(ox, oy, ux, uy, ax - nx, ay - ny, bx - nx, by - ny));
  }
  return best;
}

function torsoRegionAt(body, pt) {
  if (!body.shMid || !body.hipMid) return 'TORSO';
  const vx = body.hipMid.x - body.shMid.x, vy = body.hipMid.y - body.shMid.y;
  const len2 = vx * vx + vy * vy || 1;
  const frac = ((pt.x - body.shMid.x) * vx + (pt.y - body.shMid.y) * vy) / len2;
  if (frac < 0.36) return 'CHEST';
  if (frac < 0.72) return 'TORSO';
  return 'WAIST / HIP';
}

// Intersects a 2D ray (ox, oy) + t*(ux, uy) against a list of target bodies.
export function intersectRayBodies(origin, dir2, bodies, minT = 0) {
  let best = null;
  const { x: ox, y: oy } = origin;
  const { x: ux, y: uy } = dir2;

  for (const body of bodies) {
    if (body.torsoQuad && body.torsoQuad.length >= 3) {
      const q = body.torsoQuad;
      for (let i = 0; i < q.length; i++) {
        const a = q[i], b = q[(i + 1) % q.length];
        const t = raySegmentT(ox, oy, ux, uy, a.x, a.y, b.x, b.y);
        if (t !== null && t >= minT && (!best || t < best.t)) {
          const point = { x: ox + ux * t, y: oy + uy * t };
          best = { body, point, t, region: torsoRegionAt(body, point) };
        }
      }
    }
    for (const c of body.capsules) {
      const t = rayCapsuleT(ox, oy, ux, uy, c.a.x, c.a.y, c.b.x, c.b.y, c.r);
      if (t !== null && t >= minT && (!best || t < best.t)) {
        const point = { x: ox + ux * t, y: oy + uy * t };
        best = { body, point, t, region: c.region };
      }
    }
  }
  return best;
}

// Extends a 2D ray until it exits the canvas bounds [0..w, 0..h].
export function rayToEdge(origin, dir2, w, h) {
  let t = Infinity;
  if (dir2.x > 1e-6) t = Math.min(t, (w - origin.x) / dir2.x);
  if (dir2.x < -1e-6) t = Math.min(t, (0 - origin.x) / dir2.x);
  if (dir2.y > 1e-6) t = Math.min(t, (h - origin.y) / dir2.y);
  if (dir2.y < -1e-6) t = Math.min(t, (0 - origin.y) / dir2.y);
  if (!Number.isFinite(t) || t < 0) t = Math.max(w, h);
  return { x: origin.x + dir2.x * t, y: origin.y + dir2.y * t, t };
}

// Computes signed angular miss (degrees) between ray dir2 and target body center.
export function angleToBodyDeg(origin, dir2, body) {
  const dx = body.box.cx - origin.x, dy = body.box.cy - origin.y;
  const n = Math.hypot(dx, dy) || 1;
  const dot = clamp((dx / n) * dir2.x + (dy / n) * dir2.y, -1, 1);
  return Math.acos(dot) * DEG;
}

function headOnly(body) {
  const head = body.capsules.find((c) => c.region === 'HEAD' || c.region === 'FACE');
  if (!head) return null;
  const r = head.r;
  return {
    ...body,
    torsoQuad: null,
    capsules: [{ ...head, region: 'HEAD' }],
    box: { x: head.a.x - r, y: head.a.y - r, w: r * 2, h: r * 2, cx: head.a.x, cy: head.a.y },
  };
}

// Eye angles are only good to about 10 degrees, so a ray passing that close to
// the head counts as looking at it.
export const LOOK_WITHIN_DEG = 15;

export function lookingAt(origin, dir2, heads) {
  let best = null;
  for (const body of heads) {
    const off = angleToBodyDeg(origin, dir2, body);
    if (off <= LOOK_WITHIN_DEG && (!best || off < best.off)) {
      const point = { x: body.box.cx, y: body.box.cy };
      best = { body, point, off, t: Math.hypot(point.x - origin.x, point.y - origin.y), region: 'HEAD' };
    }
  }
  return best;
}

// Automatically chooses the observer face and candidate target bodies for Man -> Woman mode.
export function pickMaleToFemale(faces, faceToBody, unmatchedBodies) {
  if (!faces.length) return { sources: [], targets: [], pairNote: '' };

  let male = null;
  let femaleFaces = [];

  const males = faces.filter((f) => f.gender === 'male');
  const females = faces.filter((f) => f.gender === 'female');

  // With no man in view, don't treat the woman as the one looking.
  if (!males.length && faces.every((f) => f.gender === 'female')) {
    return { sources: [], targets: [], pairNote: 'MAN NOT VISIBLE' };
  }

  if (males.length) {
    // Most confident male (highest pMale).
    male = males.reduce((a, b) => ((b.pMale ?? 0) > (a.pMale ?? 0) ? b : a));
    femaleFaces = females;
  } else if (faces.length >= 2) {
    // Fallback when gender classifier is unsure: pick highest vs lowest pMale.
    const sorted = [...faces].sort((a, b) => (b.pMale ?? 0.5) - (a.pMale ?? 0.5));
    male = sorted[0];
    femaleFaces = sorted.slice(1);
  } else {
    male = faces[0];
  }

  // Build target body list: prefer female faces, else other faces + unmatched pose bodies.
  let targets = [];
  if (femaleFaces.length) {
    for (const ff of femaleFaces) {
      if (ff.id === male.id) continue;
      const b = faceToBody.get(ff.id);
      if (b) {
        b.label = ff.gender === 'female' ? 'WOMAN' : 'TARGET';
        targets.push(b);
      }
    }
  } else {
    for (const f of faces) {
      if (f.id === male.id) continue;
      const b = faceToBody.get(f.id);
      if (b) {
        b.label = f.gender === 'male' ? `PERSON ${f.id}` : 'WOMAN';
        targets.push(b);
      }
    }
    for (const ub of unmatchedBodies) {
      ub.label = unmatchedBodies.length === 1 && !faces.some((f) => f.id !== male.id) ? 'WOMAN' : ub.label;
      targets.push(ub);
    }
  }

  targets = targets.map((b) => headOnly(b)).filter(Boolean);

  const pairNote = targets.length
    ? `${male.gender === 'male' ? 'MAN' : `FACE ${male.id}`} → ${targets[0].label}`
    : `${male.gender === 'male' ? 'MAN' : `FACE ${male.id}`} (NO TARGET BODY)`;

  return { sources: [male], targets, pairNote };
}
