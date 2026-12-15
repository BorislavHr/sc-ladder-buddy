// Draws the app icon: a hexagon, navy, cyan and orange, with a ladder in it. Writes public/icon.svg
// and public/icon.ico (16 to 256 px; up to 24 px a simpler drawing with fewer rungs). Run: npx electron design/icon/build.cjs
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs"), path = require("node:path");

const NAVY = "#11182a", DEEP = "#0a0e1a", CYAN = "#43e8f7", ORANGE = "#ffb03b", WHITE = "#f4f7ff";
const hexagon = (r) => Array.from({ length: 6 }, (_, k) => [-90 + 60 * k].map((d) => (d * Math.PI) / 180).map((a) => `${(128 + r * Math.cos(a)).toFixed(2)},${(128 + r * Math.sin(a)).toFixed(2)}`)[0]).join(" ");
/** Two rails that lean together towards the top, and the rungs between them. */
function ladder(rungs, width) {
  const top = 58, bottom = 198, half = (y) => 24 + (18 * (y - top)) / (bottom - top);
  const rail = (side) => `M ${128 + side * half(top)} ${top} L ${128 + side * half(bottom)} ${bottom}`;
  const steps = Array.from({ length: rungs }, (_, i) => top + ((bottom - top) * (i + 0.75)) / (rungs + 0.5));
  return `<path d="${rail(-1)} ${rail(1)} ${steps.map((y) => `M ${(128 - half(y)).toFixed(1)} ${y.toFixed(1)} H ${(128 + half(y)).toFixed(1)}`).join(" ")}" fill="none" stroke="${ORANGE}" stroke-width="${width}" stroke-linecap="round"/>`;
}
const svg = (inside, border) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <polygon points="${hexagon(124)}" fill="${DEEP}"/>
  <polygon points="${hexagon(114)}" fill="${NAVY}" stroke="${CYAN}" stroke-width="${border}" stroke-linejoin="round"/>
  ${inside}
</svg>
`;
const stars = [[66, 84], [190, 98], [64, 160], [196, 156], [176, 66]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.6" fill="${WHITE}" fill-opacity=".85"/>`).join("");
const full = svg(`<polygon points="${hexagon(102)}" fill="none" stroke="${CYAN}" stroke-opacity=".5" stroke-width="2"/>${stars}${ladder(4, 13)}`, 6);
const small = svg(ladder(3, 20), 13);

app.whenReady().then(async () => {
  const out = path.resolve(__dirname, "../../public");
  fs.writeFileSync(path.join(out, "icon.svg"), full);
  const window = new BrowserWindow({ width: 300, height: 300, show: false });
  await window.loadURL("data:text/html,<meta charset=utf-8>");
  const images = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) {
    const source = `data:image/svg+xml;base64,${Buffer.from(size <= 24 ? small : full).toString("base64")}`;
    const png = await window.webContents.executeJavaScript(`new Promise((done, fail) => { const i = new Image(); i.onerror = fail; i.onload = () => { const c = document.createElement("canvas"); c.width = c.height = ${size}; const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(i, 0, 0, ${size}, ${size}); done(c.toDataURL("image/png")); }; i.src = "${source}"; })`);
    images.push({ size, png: Buffer.from(png.split(",")[1], "base64") });
  }
  // ICO: a 6-byte header, a 16-byte entry per image, then the PNG files themselves.
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    head[at] = head[at + 1] = size % 256;
    head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6); head.writeUInt32LE(png.length, at + 8); head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  fs.writeFileSync(path.join(out, "icon.ico"), Buffer.concat([head, ...images.map((image) => image.png)]));
  fs.mkdirSync(path.resolve(__dirname, "../../.tmp"), { recursive: true });
  for (const { size, png } of images) if ([16, 32, 256].includes(size)) fs.writeFileSync(path.resolve(__dirname, `../../.tmp/icon-${size}.png`), png);
  app.quit();
});
