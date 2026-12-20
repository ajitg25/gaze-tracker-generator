// The eyes on the home page follow the pointer.
const svg = document.getElementById('demo');
const $ = (id) => document.getElementById(id);
const EYES = [{ x: 140, y: 210, s: 'L' }, { x: 300, y: 210, s: 'R' }];

function aim(tx, ty) {
  for (const { x, y, s } of EYES) {
    const dx = tx - x, dy = ty - y, d = Math.hypot(dx, dy) || 1;
    const k = Math.min(36, d) / d;
    const ix = x + dx * k, iy = y + dy * k;
    for (const id of ['iris', 'pupil']) {
      $(id + s).setAttribute('cx', ix);
      $(id + s).setAttribute('cy', iy);
    }
    const nx = (-dy / d) * 16, ny = (dx / d) * 16;
    $('beam' + s).setAttribute('d', `M${ix} ${iy}L${tx + nx} ${ty + ny}L${tx - nx} ${ty - ny}Z`);
  }
  $('target').setAttribute('transform', `translate(${tx} ${ty})`);
  const deg = (v) => { const a = Math.round((Math.atan2(v, 220) * 180) / Math.PI); return `${a >= 0 ? '+' : ''}${a}°`; };
  $('readout').textContent = `YAW ${deg(tx - 220)} · PITCH ${deg(210 - ty)}`;
}

addEventListener('pointermove', (e) => {
  const m = svg.getScreenCTM();
  if (!m) return;
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
  aim(p.x, p.y);
}, { passive: true });

aim(420, 90);
