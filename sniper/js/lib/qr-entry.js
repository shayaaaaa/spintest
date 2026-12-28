// QR codes for connecting two phones without internet: draw one, read one from a camera picture.
import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';
export function drawQR(canvas, text) {
  const q = qrcode(0, 'L'); q.addData(text, 'Byte'); q.make();
  const n = q.getModuleCount(), m = 3, k = Math.max(3, Math.floor(560 / (n + 2 * m))), x = canvas.getContext('2d');
  canvas.width = canvas.height = (n + 2 * m) * k;
  x.fillStyle = '#fff'; x.fillRect(0, 0, canvas.width, canvas.height); x.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) x.fillRect((c + m) * k, (r + m) * k, k, k);
}
export function readQR(image) { const r = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' }); return r ? r.data : null; }
