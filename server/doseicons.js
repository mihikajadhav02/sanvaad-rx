// Picture dose chart for patients who can't read: sunrise (morning), high sun (afternoon), moon (night).
// Solid black = take a dose then; faint grey outline = not then. Works in black-and-white print.
import { doseChart } from './lang.js';

const ON = '#000';
const OFF = '#c4c4c4';

function sunrise(color, filled) {
  // Half sun on the horizon with three rays.
  return `<path d="M5 17a7 7 0 0 1 14 0z" fill="${filled ? color : 'none'}" stroke="${color}" stroke-width="1.6"/>
    <path d="M2 18h20M12 5v3M5.2 8.6l2 2M18.8 8.6l-2 2" stroke="${color}" stroke-width="1.6" stroke-linecap="round"/>`;
}
function sunHigh(color, filled) {
  const rays = [0, 45, 90, 135, 180, 225, 270, 315].map((a) => {
    const r = (a * Math.PI) / 180;
    const x1 = 12 + Math.cos(r) * 7.5;
    const y1 = 12 + Math.sin(r) * 7.5;
    const x2 = 12 + Math.cos(r) * 10.5;
    const y2 = 12 + Math.sin(r) * 10.5;
    return `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }).join('');
  return `<circle cx="12" cy="12" r="5" fill="${filled ? color : 'none'}" stroke="${color}" stroke-width="1.6"/><path d="${rays}" stroke="${color}" stroke-width="1.6" stroke-linecap="round"/>`;
}
function moon(color, filled) {
  return `<path d="M15.5 3.5a8.5 8.5 0 1 0 5 13.8A7 7 0 0 1 15.5 3.5z" fill="${filled ? color : 'none'}" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>`;
}
const DRAW = [sunrise, sunHigh, moon];

/** Three small inline SVGs for the A4 print. `labels` = [morning, afternoon, night] in the patient's language. */
export function doseIconsSvg(m, labels, { px = 22 } = {}) {
  const c = doseChart(m);
  const on = [c.morning, c.afternoon, c.night];
  return on.map((x, i) => `<span class="dose-ico${x ? ' on' : ''}" title="${labels[i]}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${px}" height="${px}" aria-label="${labels[i]}${x ? '' : ' (no)'}">${DRAW[i](x ? ON : OFF, x)}</svg><span class="lbl">${labels[i]}</span></span>`).join('');
}

/** The same chart drawn into a pdfkit document at (x, y); each icon `s` points wide. Returns the width used. */
export function drawDoseIconsPdf(doc, m, x, y, s = 13, gap = 5) {
  const c = doseChart(m);
  const on = [c.morning, c.afternoon, c.night];
  const k = s / 24;
  on.forEach((isOn, i) => {
    const ox = x + i * (s + gap);
    const color = isOn ? ON : OFF;
    doc.save();
    doc.translate(ox, y).scale(k);
    doc.lineWidth(1.6).strokeColor(color).fillColor(color).lineCap('round');
    if (i === 0) {
      doc.path('M5 17a7 7 0 0 1 14 0z');
      if (isOn) doc.fillAndStroke(); else doc.stroke();
      doc.path('M2 18h20M12 5v3M5.2 8.6l2 2M18.8 8.6l-2 2').stroke();
    } else if (i === 1) {
      doc.circle(12, 12, 5);
      if (isOn) doc.fillAndStroke(); else doc.stroke();
      for (let a = 0; a < 360; a += 45) {
        const r = (a * Math.PI) / 180;
        doc.moveTo(12 + Math.cos(r) * 7.5, 12 + Math.sin(r) * 7.5).lineTo(12 + Math.cos(r) * 10.5, 12 + Math.sin(r) * 10.5).stroke();
      }
    } else {
      doc.path('M15.5 3.5a8.5 8.5 0 1 0 5 13.8A7 7 0 0 1 15.5 3.5z');
      if (isOn) doc.fillAndStroke(); else doc.stroke();
    }
    doc.restore();
  });
  doc.strokeColor('#000').fillColor('#000');
  return 3 * s + 2 * gap;
}
