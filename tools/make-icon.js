'use strict';
// [CHANG-3] Sinh icon PNG 256x256 tu miti-mark.svg de electron-builder dung lam icon Windows.
// Ly do: miti.ico cu chi co 1 kich thuoc 128x128, electron-builder tu choi (< 256).
// Chay: node tools/make-icon.js
const fs = require('node:fs');
const path = require('node:path');
const { renderAsync } = require('@resvg/resvg-js');

const assets = path.resolve(__dirname, '..', 'src', 'renderer', 'assets');
const svg = fs.readFileSync(path.join(assets, 'miti-mark.svg'), 'utf8');

(async () => {
  for (const size of [256, 512]) {
    const img = await renderAsync(svg, { fitTo: { mode: 'width', value: size } });
    const png = img.asPng();
    const out = path.join(assets, `miti-${size}.png`);
    fs.writeFileSync(out, png);
    console.log(`wrote ${out} (${png.length} bytes)`);
  }
})().catch(e => { console.error(e); process.exit(1); });
