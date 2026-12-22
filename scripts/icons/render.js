/* eslint-disable global-require, import/no-dynamic-require, no-console, no-underscore-dangle */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '../..');
const SCALE = 20;

const resolveFromRoot = id => require.resolve(id, { paths: [ROOT] });
const load = id => require(resolveFromRoot(id));

const REQUIRED = [
  'sharp',
  '@babel/core',
  '@babel/register',
  '@svgr/core',
  'react',
  'react-dom/server',
  'styled-components',
];

function missingDependencies() {
  return REQUIRED.filter(id => {
    try {
      resolveFromRoot(id);
      return false;
    } catch (e) {
      return true;
    }
  });
}

let runtime;

function setup() {
  if (runtime) return runtime;

  const babel = load('@babel/core');

  // Loading the yoga sources pulls in every icon; babel notes the huge flag svgs, which is just noise here.
  ['log', 'error', 'warn'].forEach(method => {
    const original = console[method];

    console[method] = (...args) => {
      if (!String(args[0]).startsWith('[BABEL] Note:')) original(...args);
    };
  });

  const presets = [
    ['@babel/preset-env', { targets: { node: 'current' } }],
    '@babel/preset-react',
  ];
  const escapedRoot = ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  load('@babel/register')({
    babelrc: false,
    configFile: false,
    cache: false,
    compact: true,
    cwd: ROOT,
    presets: [...presets, '@babel/preset-typescript'],
    plugins: ['babel-plugin-import-glob'],
    extensions: ['.js', '.jsx', '.ts', '.tsx'],
    only: [new RegExp(`${escapedRoot}/packages/(?!.*node_modules)`)],
  });

  const { transform } = load('@svgr/core');

  // Same svgr plugin chain as packages/icons/tsup.config.ts (web build)
  require.extensions['.svg'] = (mod, filename) => {
    const jsx = transform.sync(
      fs.readFileSync(filename, 'utf8'),
      { plugins: ['@svgr/plugin-jsx'] },
      { filePath: filename },
    );
    const { code } = babel.transformSync(jsx, {
      compact: true,
      babelrc: false,
      configFile: false,
      cwd: ROOT,
      presets,
    });

    // eslint-disable-next-line no-param-reassign
    mod.paths = Module._nodeModulePaths(ROOT);
    mod._compile(code, filename);
  };

  runtime = {
    React: load('react'),
    renderToStaticMarkup: load('react-dom/server').renderToStaticMarkup,
    sharp: load('sharp'),
    transform,
    ThemeProvider: require(path.join(ROOT, 'packages/yoga/src/Theme')).default,
    Icon: require(path.join(ROOT, 'packages/yoga/src/Icon')).default,
  };

  return runtime;
}

const loadSvgComponent = file => {
  setup();
  return require(file).default;
};

function renderIcon(Component, props) {
  const { React, renderToStaticMarkup, ThemeProvider, Icon } = setup();
  const html = renderToStaticMarkup(
    React.createElement(
      ThemeProvider,
      null,
      React.createElement(Icon, { as: Component, ...props }),
    ),
  );

  return html.replace(/ class="[^"]*"/, '');
}

async function rasterize(svg, density = 72) {
  const { sharp } = setup();
  const { data, info } = await sharp(Buffer.from(svg), { density })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return { data, width: info.width, height: info.height };
}

// Ink bounding box in viewBox units, measured on the real <Icon> output.
async function measureInk(Component, { w, h }, colorProp = 'fill') {
  const svg = renderIcon(Component, {
    width: w * SCALE,
    height: h * SCALE,
    [colorProp]: '#000000',
  });
  const { data, width, height } = await rasterize(svg);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let area = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 127) {
        area += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const unit = v => Math.round((v / SCALE) * 100) / 100;

  if (area === 0) return { empty: true };

  return {
    empty: false,
    minX: unit(minX),
    maxX: unit(maxX + 1),
    minY: unit(minY),
    maxY: unit(maxY + 1),
    width: unit(maxX + 1 - minX),
    height: unit(maxY + 1 - minY),
    area: Math.round(area / (SCALE * SCALE)),
  };
}

// Share of visible pixels that took the probe colour passed via the Icon prop.
async function probeColorProp(Component, { w, h }, prop) {
  const svg = renderIcon(Component, {
    width: w * SCALE,
    height: h * SCALE,
    [prop]: '#ff0000',
  });
  const { data, width, height } = await rasterize(svg);
  let visible = 0;
  let red = 0;

  for (let i = 0; i < width * height; i++) {
    const [r, g, b, a] = data.subarray(i * 4, i * 4 + 4);

    if (a > 200) {
      visible += 1;
      if (r > 200 && g < 60 && b < 60) red += 1;
    }
  }

  return { visible, ratio: visible ? red / visible : 0 };
}

async function nativeTransformOk(file) {
  const { transform } = setup();

  try {
    const code = await transform(
      fs.readFileSync(file, 'utf8'),
      { plugins: ['@svgr/plugin-jsx'], native: true },
      { filePath: file },
    );

    return code.includes('<Svg');
  } catch (e) {
    return false;
  }
}

const escapeXml = s =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const text = (x, y, s, size = 11, fill = '#444', weight = 'normal') =>
  `<text x="${x}" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${escapeXml(
    s,
  )}</text>`;

const frame = (x, y, w, h) =>
  `<rect x="${x - 0.5}" y="${y - 0.5}" width="${w + 1}" height="${
    h + 1
  }" fill="none" stroke="#d0d0d8" stroke-dasharray="2 2" stroke-width=".5"/>`;

const place = (svg, x, y) => svg.replace('<svg ', `<svg x="${x}" y="${y}" `);

const STATUS_COLOR = { PASS: '#1a7f37', WARN: '#9a6700', FAIL: '#cf222e' };
const SHEET_WIDTH = 760;
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const pct = v => `${Math.round(v * 1000) / 10}%`;

function checksTable(checks, top) {
  const count = status => checks.filter(c => c.status === status).length;
  let y = top;
  let body = text(
    16,
    y,
    `${count('PASS')} PASS    ${count('WARN')} WARN    ${count('FAIL')} FAIL`,
    12,
    count('FAIL') ? STATUS_COLOR.FAIL : STATUS_COLOR.PASS,
    'bold',
  );

  y += 6;
  checks.forEach(c => {
    y += 14;
    body += text(16, y, c.status, 9.5, STATUS_COLOR[c.status], 'bold');
    body += text(50, y, clip(c.label, 48), 9.5, '#111');
    body += text(300, y, clip(c.detail, 98), 9, '#666');
  });

  return { body, y: y + 10 };
}

// Artwork vs the package grid: box, live area, artwork bounding box, centers.
function gridPanel(draw, Candidate, colorProp, grid, top) {
  const { vb, ink, pad } = grid;
  const k = 192 / Math.max(vb.w, vb.h);
  const x0 = 16;
  const tx = x0 + vb.w * k + 24;
  const mark = ok => (ok ? 'OK' : 'OUT OF STANDARD');
  const cross = (cx, cy, color) =>
    `<path d="M${cx - 6} ${cy}H${cx + 6}M${cx} ${cy - 6}V${
      cy + 6
    }" stroke="${color}" stroke-width=".8"/>`;
  let body = frame(x0, top, vb.w * k, vb.h * k);

  body += place(
    draw(Candidate, {
      width: vb.w * k,
      height: vb.h * k,
      [colorProp]: '#c8c8d2',
    }),
    x0,
    top,
  );
  body += `<rect x="${x0 + pad * k}" y="${top + pad * k}" width="${
    (vb.w - 2 * pad) * k
  }" height="${
    (vb.h - 2 * pad) * k
  }" fill="none" stroke="#1a7f37" stroke-dasharray="4 3"/>`;
  body += `<rect x="${x0 + ink.minX * k}" y="${top + ink.minY * k}" width="${
    ink.width * k
  }" height="${ink.height * k}" fill="none" stroke="#cf222e"/>`;
  body += cross(x0 + (vb.w / 2) * k, top + (vb.h / 2) * k, '#1a7f37');
  body += cross(
    x0 + ((ink.minX + ink.maxX) / 2) * k,
    top + ((ink.minY + ink.maxY) / 2) * k,
    '#cf222e',
  );

  body += text(
    tx,
    top + 14,
    `standard: largest side = ${pct(grid.target)} of the box, centered`,
    11,
    '#111',
  );
  body += text(
    tx,
    top + 38,
    `green = box ${vb.w}x${vb.h}u and live area (${pad}u padding)`,
    10,
  );
  body += text(
    tx,
    top + 54,
    `red = artwork: x ${ink.minX}-${ink.maxX}, y ${ink.minY}-${ink.maxY}`,
    10,
  );
  body += text(
    tx,
    top + 78,
    `largest side ${grid.largest}u = ${pct(grid.ratio)} (allowed ${pct(
      grid.target - grid.tolerance,
    )}-${pct(grid.target + grid.tolerance)}): ${mark(grid.sizeOk)}`,
    10,
    grid.sizeOk ? STATUS_COLOR.PASS : STATUS_COLOR.FAIL,
  );
  body += text(
    tx,
    top + 94,
    `center offset dx ${grid.dx}u, dy ${grid.dy}u (max +/-${
      grid.centerTol
    }u): ${mark(grid.centerOk)}`,
    10,
    grid.centerOk ? STATUS_COLOR.PASS : STATUS_COLOR.FAIL,
  );

  return { body, height: vb.h * k };
}

// One PNG with checks, grid and the whole test matrix, ready to attach to the PR.
async function buildSheet({
  name,
  Candidate,
  Sibling,
  siblingName,
  colorProp,
  checks,
  grid,
}) {
  const draw = (Component, props) => renderIcon(Component, props);
  const title = (y, s) => text(16, y, s, 13, '#111');
  let body = text(16, 20, `${name}  (Icon + svgr, real pipeline)`, 14, '#000');
  const table = checksTable(checks, 40);
  let n = 0;
  let y = table.y + 14;

  body += table.body;

  body += title(
    y,
    `${(n += 1)}) Sizes - ${Sibling ? `${siblingName} | ${name}` : name}`,
  );
  y += 14;

  let x = 16;

  [12, 16, 24, 32, 48, 64].forEach(s => {
    if (Sibling) {
      body += frame(x, y, s, s) + place(draw(Sibling, { size: s }), x, y);
      body += frame(x + s + 6, y, s, s);
      body += place(draw(Candidate, { size: s }), x + s + 6, y);
      body += text(x, y + s + 14, `${s}px`, 10);
      x += 2 * s + 26;
    } else {
      body += frame(x, y, s, s) + place(draw(Candidate, { size: s }), x, y);
      body += text(x, y + s + 14, `${s}px`, 10);
      x += s + 26;
    }
  });
  y += 64 + 34;

  body += title(
    y,
    `${(n += 1)}) ${colorProp} prop: theme tokens and raw hex, size 40`,
  );
  y += 14;
  x = 16;
  ['stamina', 'vibin', 'hope', 'relax', 'energy', '#0E7EF1'].forEach(c => {
    body += place(draw(Candidate, { size: 40, [colorProp]: c }), x, y);
    body += text(x, y + 56, c, 10);
    x += 72;
  });
  y += 74;

  body += title(
    y,
    `${(n += 1)}) Size tokens (xsmall ... xxlarge) and width/height`,
  );
  y += 14;
  x = 16;
  ['xsmall', 'small', 'medium', 'large', 'xlarge', 'xxlarge'].forEach(t => {
    body += place(draw(Candidate, { size: t, [colorProp]: 'relax' }), x, y);
    body += text(x, y + 52, t, 10);
    x += 56;
  });
  body += place(draw(Candidate, { width: 48, height: 24 }), x + 8, y);
  body += text(x + 8, y + 52, '48 x 24', 10);
  y += 70;

  if (grid) {
    body += title(y, `${(n += 1)}) Grid: size and centering vs the standard`);
    y += 14;
    const panel = gridPanel(draw, Candidate, colorProp, grid, y);

    body += panel.body;
    y += panel.height + 24;
  }

  if (Sibling) {
    body += title(
      y,
      `${(n += 1)}) Swap test: ${siblingName} (red) over ${name} (black)`,
    );
    y += 14;
    body += frame(16, y, 64, 64);
    body += place(draw(Candidate, { size: 64, [colorProp]: '#1D1D1F' }), 16, y);
    body += place(draw(Sibling, { size: 64, [colorProp]: '#E5004E' }), 16, y);
    body += frame(100, y, 128, 128);
    body += place(
      draw(Candidate, { size: 128, [colorProp]: '#1D1D1F' }),
      100,
      y,
    );
    body += place(draw(Sibling, { size: 128, [colorProp]: '#E5004E' }), 100, y);
    body += text(
      240,
      y + 60,
      'candidate must not peek out of the red edge',
      11,
    );
    y += 142;
  }

  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET_WIDTH}" height="${y}" viewBox="0 0 ${SHEET_WIDTH} ${y}"><rect width="100%" height="100%" fill="#fff"/>${body}</svg>`;
  const { sharp } = setup();

  return sharp(Buffer.from(doc), { density: 192 }).png().toBuffer();
}

module.exports = {
  ROOT,
  missingDependencies,
  loadSvgComponent,
  renderIcon,
  measureInk,
  probeColorProp,
  nativeTransformOk,
  buildSheet,
};
