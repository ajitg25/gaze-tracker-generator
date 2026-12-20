// The face model only finds faces that are large in the picture it is given, so
// wide shots are searched in crops: around faces seen last frame, around heads
// the pose model found, and in overlapping tiles.
import { POSE_LM } from './gaze.js';

function headCrop(pose, w, h) {
  const pt = (i) => ({ x: pose[i].x * w, y: pose[i].y * h });
  const nose = pt(POSE_LM.nose);
  const ls = pt(POSE_LM.leftShoulder), rs = pt(POSE_LM.rightShoulder);
  const le = pt(POSE_LM.leftEar), re = pt(POSE_LM.rightEar);
  const shoulders = Math.hypot(ls.x - rs.x, ls.y - rs.y);
  const neck = Math.hypot(nose.x - (ls.x + rs.x) / 2, nose.y - (ls.y + rs.y) / 2);
  const ears = Math.hypot(le.x - re.x, le.y - re.y);
  // Side-on people have narrow shoulders and ears, so take the largest clue.
  const side = Math.round(Math.min(Math.max(shoulders * 1.5, neck * 2.5, ears * 4, 96), w, h));
  const x = Math.round(Math.max(0, Math.min(w - side, nose.x - side / 2)));
  const y = Math.round(Math.max(0, Math.min(h - side, nose.y - side / 2)));
  return { x, y, w: side, h: side };
}

function aroundFace(box, W, H) {
  const side = Math.round(Math.min(Math.max(box.w, box.h) * 3, W, H));
  const x = Math.round(Math.max(0, Math.min(W - side, box.cx - side / 2)));
  const y = Math.round(Math.max(0, Math.min(H - side, box.cy - side / 2)));
  return { x, y, w: side, h: side };
}

function tiles(W, H) {
  const out = [];
  const side = Math.round(Math.min(W, H) / 2);
  const spots = (len) => {
    const n = Math.ceil((len - side) / (side / 2)) + 1;
    return Array.from({ length: n }, (_, i) => Math.round((i * (len - side)) / Math.max(1, n - 1)));
  };
  for (const y of spots(H)) for (const x of spots(W)) out.push({ x, y, w: side, h: side });
  return out;
}

// Returns [{ lm, matrix, shapes }] with landmarks normalised to the full frame.
// previous: face boxes from the last frame. scan: also search the tiles.
export function findFaces(src, crop, landmarker, poses, maxFaces, previous = [], scan = true) {
  const W = src.width, H = src.height;
  const ctx = crop.getContext('2d');
  const found = [];
  const regions = [
    ...previous.map((b) => aroundFace(b, W, H)),
    ...poses.map((p) => headCrop(p, W, H)),
    { x: 0, y: 0, w: W, h: H },
    ...(scan ? tiles(W, H) : []),
  ];
  for (const r of regions) {
    if (found.length >= maxFaces) break;
    crop.width = r.w;
    crop.height = r.h;
    ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const res = landmarker.detect(crop);
    (res.faceLandmarks || []).forEach((points, i) => {
      const matrix = res.facialTransformationMatrixes?.[i]?.data;
      if (!matrix || points.length < 478 || found.length >= maxFaces) return;
      const lm = points.map((p) => ({ x: (r.x + p.x * r.w) / W, y: (r.y + p.y * r.h) / H, z: p.z }));
      const nose = lm[1];
      const seen = found.some((f) => Math.hypot((f.lm[1].x - nose.x) * W, (f.lm[1].y - nose.y) * H) < Math.abs(f.lm[454].x - f.lm[234].x) * W * 0.6);
      if (!seen) found.push({ lm, matrix, shapes: res.faceBlendshapes?.[i]?.categories });
    });
  }
  return found;
}
