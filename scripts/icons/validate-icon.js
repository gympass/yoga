/* eslint-disable no-console, no-restricted-syntax, no-await-in-loop */
const fs = require('fs');
const path = require('path');
const { Command } = require('commander');

const render = require('./render');

const SVG_DIR = path.join(render.ROOT, 'packages/icons/src/svg');
const REGISTRIES = ['ui.ts', 'flags.ts'].map(file =>
  path.join(render.ROOT, 'packages/icons/src', file),
);
const BASELINE = require('./baseline.json');

const FLAGS_REGISTRY = path.join(render.ROOT, 'packages/icons/src/flags.ts');

const FIXTURE_BAD_FILL = path.join(__dirname, 'fixtures/hardcoded-fill.svg');

const pascalCase = name =>
  name
    .split(/[_-]/)
    .filter(Boolean)
    .map(part => part[0].toUpperCase() + part.slice(1))
    .join('');

// file names and identifiers are interpolated into RegExp patterns below
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseSvg(source) {
  const root = (source.match(/<svg\b[^>]*>/) || [''])[0];
  const attr = (tag, key) =>
    (tag.match(new RegExp(`\\s${key}="([^"]*)"`)) || [])[1];
  const numbers = (attr(root, 'viewBox') || '').trim().split(/\s+/).map(Number);

  return {
    root,
    width: attr(root, 'width') ? Number(attr(root, 'width')) : undefined,
    height: attr(root, 'height') ? Number(attr(root, 'height')) : undefined,
    viewBox:
      numbers.length === 4 && numbers.every(Number.isFinite)
        ? { minX: numbers[0], minY: numbers[1], w: numbers[2], h: numbers[3] }
        : undefined,
    rawViewBox: attr(root, 'viewBox'),
    paints: [...source.matchAll(/\s(fill|stroke)="([^"]*)"/g)].map(m => ({
      prop: m[1],
      value: m[2],
    })),
    inlineStyle: /style="[^"]*(fill|stroke)\s*:/.test(source),
    hasMask: /<mask\b/.test(source),
    hasRect: /<rect\b/.test(source),
    rootFillNone: /\sfill="none"/.test(root),
  };
}

const isColor = value => !['none', 'currentColor', 'inherit'].includes(value);

const pct = v => `${Math.round(v * 1000) / 10}%`;
const round2 = v => Math.round(v * 100) / 100;

// Conventions measured on the 250 icons in ui.ts: 89% snake_case, "_filled" is the only variant suffix.
function checkName(name) {
  const problems = [];
  const notes = [];
  const identifier = pascalCase(name);

  if (
    !/^[a-z0-9]+([_-][a-z0-9]+)*$/.test(name) ||
    !/^[A-Za-z_$][\w$]*$/.test(identifier)
  ) {
    problems.push(
      `"${name}" must be lowercase letters and digits separated by "_", not starting with a digit`,
    );
  }

  if (name.includes('-')) {
    notes.push('use snake_case (hyphens only exist on legacy icons)');
  }

  const variant = name.match(/[_-](filled|fill|outline|outlined|solid|line)$/);

  if (variant && variant[0] !== '_filled') {
    notes.push(
      `suffix "${variant[0]}": the only variant suffix is "_filled" (the outlined icon has the plain name)`,
    );
  }

  if (/[_-]icon$/.test(name)) {
    notes.push('drop the "_icon" suffix, every file here is already an icon');
  }

  let status = 'PASS';

  if (problems.length) status = 'FAIL';
  else if (notes.length) status = 'WARN';

  return {
    status,
    detail:
      [...problems, ...notes].join('; ') || `${name}.svg -> ${identifier}`,
  };
}

// Where the artwork sits in the box, against the standard of its group
// ("ui" or "flags", measured on the whole package, see baseline.json).
function gridMetrics(ink, vb, group) {
  const std = BASELINE.grid[group];
  const side = Math.max(vb.w, vb.h);
  const largest = Math.max(ink.width, ink.height);
  const ratio = largest / side;
  const dx = round2((ink.minX + ink.maxX) / 2 - vb.w / 2);
  const dy = round2((ink.minY + ink.maxY) / 2 - vb.h / 2);
  const centerTol = round2(std.centerTolerance * side);

  return {
    vb,
    ink,
    side,
    pad: round2(side / 12),
    largest: round2(largest),
    ratio,
    target: std.largestSideRatio,
    tolerance: std.ratioTolerance,
    dx,
    dy,
    centerTol,
    sizeOk: Math.abs(ratio - std.largestSideRatio) <= std.ratioTolerance + 1e-9,
    centerOk:
      Math.abs(dx) <= centerTol + 1e-9 && Math.abs(dy) <= centerTol + 1e-9,
  };
}

function checkRegistration(name) {
  const registries = REGISTRIES.map(file => ({
    file,
    text: fs.readFileSync(file, 'utf8'),
  }));
  const registry = registries.find(({ text }) =>
    text.includes(`./svg/${name}.svg'`),
  );

  if (!registry) {
    return {
      status: 'FAIL',
      detail: `not imported in ui.ts or flags.ts (add import + export for ${pascalCase(
        name,
      )})`,
    };
  }

  const label = path.basename(registry.file);
  const importMatch = registry.text.match(
    new RegExp(`import\\s+(\\w+)\\s+from\\s+'\\./svg/${escapeRe(name)}\\.svg'`),
  );

  if (!importMatch) {
    return {
      status: 'FAIL',
      detail: `${name}.svg referenced in ${label} but no matching import statement found`,
    };
  }

  const identifier = importMatch[1];
  const exportBlock = registry.text.slice(registry.text.indexOf('export {'));

  if (
    !new RegExp(`^\\s+${escapeRe(identifier)},?\\s*$`, 'm').test(exportBlock)
  ) {
    return {
      status: 'FAIL',
      detail: `${identifier} imported in ${label} but not exported`,
    };
  }

  const allText = registries.map(({ text }) => text).join('\n');
  const duplicates = [
    ...allText.matchAll(
      new RegExp(`^import\\s+${escapeRe(identifier)}\\s+from`, 'gm'),
    ),
  ].length;

  if (duplicates > 1) {
    return {
      status: 'FAIL',
      detail: `${identifier} is imported ${duplicates} times (identifier collision)`,
    };
  }

  const warnings = [];

  if (identifier !== pascalCase(name)) {
    warnings.push(
      `export name ${identifier}, expected ${pascalCase(
        name,
      )} (fine only for acronyms such as QRCode)`,
    );
  }

  const identifiers = [
    ...registry.text.matchAll(/^import\s+(\w+)\s+from\s+'\.\/svg\//gm),
  ].map(m => m[1].toLowerCase());
  const at = identifiers.indexOf(identifier.toLowerCase());

  if (
    (at > 0 && identifiers[at - 1] > identifiers[at]) ||
    (at < identifiers.length - 1 && identifiers[at + 1] < identifiers[at])
  ) {
    warnings.push('import is out of alphabetical order');
  }

  return {
    status: warnings.length ? 'WARN' : 'PASS',
    detail: warnings.length
      ? `${warnings.join('; ')} (${label})`
      : `${identifier} imported and exported in ${label}`,
  };
}

async function validateIcon(options) {
  const {
    name,
    file,
    siblingName,
    inRegistry,
    stroke = false,
    tolerance = 0.1,
    sheet = true,
    svgDir = SVG_DIR,
  } = options;
  let {
    allowFixedColors = false,
    allowOffGrid = false,
    skipSibling = false,
  } = options;

  // flags are their own group: they fill the box and carry colours by design
  const group =
    BASELINE.grid.flags &&
    fs.readFileSync(FLAGS_REGISTRY, 'utf8').includes(`./svg/${name}.svg'`)
      ? 'flags'
      : 'ui';

  // grandfathered legacy icons (pre-standard) stay green without blocking a PR;
  // the list is generated from the package-wide measurement, see baseline.json
  const waiver = (BASELINE.exceptions || {})[name] || [];

  if (BASELINE.grid[group].fixedColors === 'allowed') allowFixedColors = true;
  allowOffGrid = allowOffGrid || waiver.includes('allow-off-grid');
  skipSibling = skipSibling || waiver.includes('skip-sibling');

  const colorProp = stroke ? 'stroke' : 'fill';
  const checks = [];
  const add = (id, label, status, detail) =>
    checks.push({ id, label, status, detail });
  const info = parseSvg(fs.readFileSync(file, 'utf8'));

  const nameCheck = checkName(name);

  add(
    'name',
    'Name follows the convention',
    nameCheck.status,
    nameCheck.detail,
  );

  if (waiver.length) {
    add(
      'waiver',
      'Legacy waiver (icon predates the grid standard)',
      'WARN',
      `softened: ${waiver.join(', ')} (remove from baseline.json once fixed)`,
    );
  }

  const offGridStatus = allowOffGrid ? 'WARN' : 'FAIL';
  const offGrid = ok => (ok ? 'PASS' : offGridStatus);

  // 1) Size
  const sizeText = `width=${info.width} height=${info.height}`;

  if (info.width === undefined || info.height === undefined) {
    add(
      'size',
      'Size is 12/24 or a multiple',
      'WARN',
      'missing width/height on <svg>',
    );
  } else if (info.width !== info.height || info.width % 12 !== 0) {
    add(
      'size',
      'Size is 12/24 or a multiple',
      allowOffGrid ? 'WARN' : 'FAIL',
      `${sizeText} (standard is a square multiple of 12)`,
    );
  } else {
    add('size', 'Size is 12/24 or a multiple', 'PASS', sizeText);
  }

  // 2) viewBox
  if (!info.viewBox) {
    add(
      'viewbox',
      'viewBox',
      'FAIL',
      `missing or invalid (${info.rawViewBox})`,
    );
  } else {
    const { minX, minY, w, h } = info.viewBox;
    const problems = [];

    if (minX !== 0 || minY !== 0) problems.push('origin is not 0 0');
    if (info.width !== undefined && (w !== info.width || h !== info.height)) {
      problems.push(`does not match ${sizeText}`);
    }

    add(
      'viewbox',
      'viewBox matches size, origin 0 0',
      problems.length ? 'FAIL' : 'PASS',
      problems.length
        ? `"${info.rawViewBox}" ${problems.join(', ')}`
        : `"${info.rawViewBox}"`,
    );
  }

  // 3) Colours baked into the file
  const fixed = info.paints.filter(({ value }) => isColor(value));

  if (fixed.length || info.inlineStyle) {
    add(
      'colors',
      'No hard-coded colours',
      allowFixedColors ? 'WARN' : 'FAIL',
      `${fixed.length} fixed fill/stroke${
        info.inlineStyle ? ' + inline style' : ''
      }, e.g. ${
        fixed[0] ? `${fixed[0].prop}="${fixed[0].value}"` : 'style'
      } (Icon ${colorProp} prop would be ignored)`,
    );
  } else {
    add(
      'colors',
      'No hard-coded colours',
      'PASS',
      'color comes from the Icon prop',
    );
  }

  if (info.hasMask || info.hasRect) {
    add(
      'structure',
      'No <mask>/<rect> leftovers',
      'WARN',
      'export artefacts can break fill; re-export or remove them (see CONTRIBUTING)',
    );
  }

  // 4) Real <Icon> + svgr behaviour
  const Candidate = render.loadSvgComponent(file);
  const vb = info.viewBox
    ? { w: info.viewBox.w, h: info.viewBox.h }
    : { w: 24, h: 24 };
  const ink = await render.measureInk(Candidate, vb, colorProp);

  if (ink.empty) {
    add(
      'renders',
      `Renders with ${colorProp} prop only`,
      'FAIL',
      `nothing visible (root ${colorProp}="none" or empty paths?)`,
    );
  } else {
    add(
      'renders',
      `Renders with ${colorProp} prop only`,
      'PASS',
      `ink area ${ink.area} u²`,
    );
  }

  if (allowFixedColors) {
    add(
      'fill-prop',
      `Icon ${colorProp} prop applies`,
      'WARN',
      'skipped (--allow-fixed-colors)',
    );
  } else if (ink.empty) {
    add(
      'fill-prop',
      `Icon ${colorProp} prop applies`,
      'FAIL',
      'no ink to test',
    );
  } else {
    const probe = await render.probeColorProp(Candidate, vb, colorProp);
    const percent = Math.round(probe.ratio * 1000) / 10;

    add(
      'fill-prop',
      `Icon ${colorProp} prop applies`,
      probe.ratio >= 0.99 ? 'PASS' : 'FAIL',
      `${percent}% of visible pixels took the probe colour`,
    );
  }

  const sizeTag = render.renderIcon(Candidate, { size: 48 });
  const tokenTag = render.renderIcon(Candidate, { size: 'large' });

  // attribute order follows the source svg, check each attribute on its own
  const hasBox = (tag, w, h) =>
    new RegExp(`\\swidth="${w}"`).test(tag) &&
    new RegExp(`\\sheight="${h}"`).test(tag);

  add(
    'size-prop',
    'Icon size prop (number and token)',
    hasBox(sizeTag, 48, 48) && hasBox(tokenTag, 24, 24) ? 'PASS' : 'FAIL',
    'size=48 -> 48px, size="large" -> 24px',
  );

  add(
    'native',
    'Native (react-native-svg) transform',
    (await render.nativeTransformOk(file)) ? 'PASS' : 'FAIL',
    'svgr native output compiles',
  );

  // 5) Grid standard: same artwork size and centering as the rest of the package
  let grid;

  if (!ink.empty) {
    grid = gridMetrics(ink, vb, group);
    add(
      'grid-size',
      'Artwork size follows the grid standard',
      offGrid(grid.sizeOk),
      `largest side ${grid.largest}u of ${grid.side}u = ${pct(
        grid.ratio,
      )} (standard ${pct(grid.target)} +/-${pct(grid.tolerance)})`,
    );
    add(
      'grid-center',
      'Artwork is centered in the box',
      offGrid(grid.centerOk),
      `offset dx ${grid.dx}u, dy ${grid.dy}u (max +/-${grid.centerTol}u)`,
    );
  }

  // 6) Optional sibling (outlined/filled pair): same box, same artwork extents
  let Sibling;

  if (siblingName && !skipSibling) {
    const siblingFile = path.join(svgDir, `${siblingName}.svg`);

    if (!fs.existsSync(siblingFile)) {
      add('sibling', `Sibling ${siblingName}`, 'FAIL', 'sibling svg not found');
    } else {
      const sibling = parseSvg(fs.readFileSync(siblingFile, 'utf8'));
      const sameBox =
        sibling.width === info.width &&
        sibling.height === info.height &&
        sibling.rawViewBox === info.rawViewBox;

      add(
        'sibling-box',
        `Same box as ${siblingName}`,
        sameBox ? 'PASS' : 'FAIL',
        sameBox
          ? `${sizeText}, viewBox "${info.rawViewBox}"`
          : `candidate ${sizeText} "${info.rawViewBox}" vs sibling width=${sibling.width} height=${sibling.height} "${sibling.rawViewBox}"`,
      );

      Sibling = render.loadSvgComponent(siblingFile);
      const siblingInk = await render.measureInk(
        Sibling,
        sibling.viewBox ? { w: sibling.viewBox.w, h: sibling.viewBox.h } : vb,
        colorProp,
      );

      if (ink.empty || siblingInk.empty) {
        add(
          'sibling-ink',
          `Same artwork extents as ${siblingName}`,
          'FAIL',
          'no ink to compare',
        );
      } else {
        const deltas = ['minX', 'maxX', 'minY', 'maxY'].map(key => ({
          key,
          delta: Math.round((ink[key] - siblingInk[key]) * 100) / 100,
        }));
        const ok = deltas.every(({ delta }) => Math.abs(delta) <= tolerance);

        add(
          'sibling-ink',
          `Same artwork extents as ${siblingName}`,
          ok ? 'PASS' : 'FAIL',
          `x ${ink.minX}-${ink.maxX}, y ${ink.minY}-${ink.maxY} vs x ${siblingInk.minX}-${siblingInk.maxX}, y ${siblingInk.minY}-${siblingInk.maxY} (tolerance ${tolerance}u)`,
        );
      }
    }
  }

  // 7) Registered in the package
  if (inRegistry)
    add(
      'registry',
      'Registered in the package',
      ...Object.values(checkRegistration(name)),
    );

  const png =
    sheet && !ink.empty
      ? await render.buildSheet({
          name,
          Candidate,
          Sibling,
          siblingName: skipSibling ? undefined : siblingName,
          colorProp,
          checks,
          grid,
        })
      : undefined;

  return { checks, ink, info, png };
}

function toMarkdown(name, checks, pngName) {
  const rows = checks.map(c => `| ${c.status} | ${c.label} | ${c.detail} |`);

  return [
    `### Icon validation: \`${name}\``,
    '',
    `![${name} validation](${pngName})`,
    '',
    '| Result | Check | Detail |',
    '| ------ | ----- | ------ |',
    ...rows,
    '',
    'How to read the image (rendered with the real `Icon` + svgr, no docs needed):',
    '1. Sizes 12 to 64px, side by side with the sibling when there is one.',
    '2. `fill` (or `stroke`) from theme tokens and raw hex.',
    '3. Size tokens and independent width/height.',
    '4. Grid: artwork box (red) vs live area (green dashed); same size and centering as the rest of the package.',
    '5. Swap test (only with a sibling): the red outline must fully cover the black silhouette.',
    '',
    'Generated by `yarn icons:validate` (see CONTRIBUTING, "New icon").',
    '',
  ].join('\n');
}

function evidenceInstructions(name, out) {
  return [
    '',
    'Register the evidence on your PR so reviewers do not need to run the docs.',
    `With gh >= 2.99 (run it from inside ${out} so the file name matches exactly):`,
    `  cd ${out} && gh pr comment <pr-number> --body-file ${name}-validation.md --attach ${name}-validation.png`,
    `Without gh: drag ${name}-validation.png into a PR comment in the browser and paste the table from ${name}-validation.md.`,
  ].join('\n');
}

const failed = checks => checks.filter(c => c.status === 'FAIL');

function print(checks) {
  checks.forEach(c =>
    console.log(`${c.status.padEnd(4)}  ${c.label}: ${c.detail}`),
  );
}

async function selfTest() {
  const results = [];
  const expect = (label, ok, detail = '') => {
    results.push(ok);
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` - ${detail}` : ''}`,
    );
  };

  const good = await validateIcon({
    name: BASELINE.icon,
    // a fixture owned by the tool, so a design change to a shipped icon can
    // never break the ruler (that is what the waivers and the report are for)
    file: BASELINE.iconFile
      ? path.join(__dirname, BASELINE.iconFile)
      : path.join(SVG_DIR, `${BASELINE.icon}.svg`),
    sheet: false,
  });
  const goodFails = failed(good.checks);

  expect(
    `baseline ${BASELINE.icon} has no FAIL`,
    goodFails.length === 0,
    goodFails.map(c => c.id).join(', '),
  );

  const drift = Object.entries(BASELINE.ink).filter(
    ([key, value]) => Math.abs(good.ink[key] - value) > BASELINE.tolerance,
  );

  expect(
    'baseline ink extents match the golden values',
    drift.length === 0,
    drift
      .map(([key, value]) => `${key}: ${good.ink[key]} != ${value}`)
      .join(', '),
  );

  const bad = await validateIcon({
    name: 'hardcoded-fill',
    file: FIXTURE_BAD_FILL,
    sheet: false,
  });
  const badIds = failed(bad.checks).map(c => c.id);

  expect(
    'fixture with hard-coded fill is rejected',
    badIds.includes('colors') && badIds.includes('fill-prop'),
    `failed: ${badIds.join(', ') || 'none'}`,
  );

  const fixture = file => path.join(__dirname, 'fixtures', file);
  const failsOf = async (file, extra = {}) =>
    failed(
      (
        await validateIcon({
          name: path.basename(file, '.svg').replace(/-/g, '_'),
          file: fixture(file),
          sheet: false,
          ...extra,
        })
      ).checks,
    ).map(c => c.id);

  const bigIds = await failsOf('off-grid-size.svg');

  expect(
    'full-bleed artwork breaks the size standard only',
    bigIds.includes('grid-size') && !bigIds.includes('grid-center'),
    `failed: ${bigIds.join(', ') || 'none'}`,
  );

  const shiftedIds = await failsOf('off-grid-center.svg');

  expect(
    'shifted artwork breaks the centering standard only',
    shiftedIds.includes('grid-center') && !shiftedIds.includes('grid-size'),
    `failed: ${shiftedIds.join(', ') || 'none'}`,
  );

  const relaxedIds = await failsOf('off-grid-size.svg', { allowOffGrid: true });

  expect(
    '--allow-off-grid turns grid findings into warnings',
    relaxedIds.length === 0,
    `failed: ${relaxedIds.join(', ') || 'none'}`,
  );

  const waived = await validateIcon({
    name: 'bath',
    file: path.join(SVG_DIR, 'bath.svg'),
    sheet: false,
  });
  const waivedFails = failed(waived.checks);

  expect(
    'grandfathered icon stays green via the baseline waiver',
    waivedFails.length === 0,
    waivedFails.map(c => c.id).join(', '),
  );

  const flag = await validateIcon({
    name: 'flag_brazil',
    file: path.join(SVG_DIR, 'flag_brazil.svg'),
    sheet: false,
  });
  const flagFails = failed(flag.checks);

  expect(
    'flags pass under the flags grid standard',
    flagFails.length === 0,
    flagFails.map(c => c.id).join(', '),
  );

  const names = [
    ['heart_shaking_hands_filled', 'PASS'],
    ['Heart_Hands', 'FAIL'],
    ['3d_cube', 'FAIL'],
    ['heart-hands', 'WARN'],
    ['heart_hands_outline', 'WARN'],
    ['heart_hands-filled', 'WARN'],
    ['error_icon', 'WARN'],
  ];
  const wrongNames = names.filter(
    ([value, status]) => checkName(value).status !== status,
  );

  expect(
    'name rules (case, digits, kebab, suffixes)',
    wrongNames.length === 0,
    wrongNames
      .map(([value, status]) => `${value} expected ${status}`)
      .join(', '),
  );

  return results.every(Boolean);
}

const program = new Command();

program
  .argument('[name]', 'icon file name in packages/icons/src/svg, without .svg')
  .option(
    '-f, --file <path>',
    'validate an svg outside the registry (skips the registration check)',
  )
  .option(
    '-s, --sibling <name>',
    'sibling icon to compare with (default: <name> without/with _filled, only if it exists)',
  )
  .option(
    '--skip-sibling',
    'do not compare with the outlined/filled sibling (it is optional)',
    false,
  )
  .option(
    '--allow-off-grid',
    'optical exception (e.g. a small glyph): size/grid findings become warnings',
    false,
  )
  .option(
    '--stroke',
    'icon is stroke-based: test the stroke prop instead of fill',
    false,
  )
  .option(
    '--allow-fixed-colors',
    'multi-colour icon: hard-coded colours become a warning',
    false,
  )
  .option(
    '-t, --tolerance <units>',
    'max artwork extent difference vs sibling, in viewBox units',
    Number,
    0.1,
  )
  .option(
    '-o, --out <dir>',
    'where to write the PNG and markdown report',
    '.icon-validation',
  )
  .option(
    '--no-sheet',
    'skip the PNG/markdown evidence, verdict only (CI gate mode; evidence is the dev job, run locally)',
  )
  .option(
    '--self-test',
    'validate the validator against the baseline icon and a bad fixture',
    false,
  )
  .action(async (nameArg, opts) => {
    const missing = render.missingDependencies();

    if (missing.length) {
      console.error(
        `Missing dependencies: ${missing.join(
          ', ',
        )}. Run "yarn" at the repo root.`,
      );
      process.exit(2);
    }

    if (opts.selfTest) {
      process.exit((await selfTest()) ? 0 : 1);
    }

    if (!nameArg && !opts.file) {
      console.error(
        'Pass an icon name (e.g. heart_shaking_hands_filled) or --file <path>.',
      );
      process.exit(2);
    }

    const file = opts.file
      ? path.resolve(opts.file)
      : path.join(SVG_DIR, `${nameArg}.svg`);

    if (!fs.existsSync(file)) {
      console.error(`File not found: ${file}`);
      process.exit(2);
    }

    const name = nameArg || path.basename(file, '.svg');
    const derived = name.endsWith('_filled')
      ? name.replace(/_filled$/, '')
      : `${name}_filled`;
    const siblingName =
      opts.sibling ||
      (fs.existsSync(path.join(SVG_DIR, `${derived}.svg`))
        ? derived
        : undefined);

    const { checks, png } = await validateIcon({
      name,
      file,
      siblingName,
      inRegistry: !opts.file,
      stroke: opts.stroke,
      allowFixedColors: opts.allowFixedColors,
      allowOffGrid: opts.allowOffGrid,
      skipSibling: opts.skipSibling,
      tolerance: opts.tolerance,
      sheet: opts.sheet,
    });

    print(checks);

    if (png) {
      fs.mkdirSync(opts.out, { recursive: true });
      const pngName = `${name}-validation.png`;

      fs.writeFileSync(path.join(opts.out, pngName), png);
      fs.writeFileSync(
        path.join(opts.out, `${name}-validation.md`),
        toMarkdown(name, checks, pngName),
      );
      console.log(
        `\nReport and evidence written to ${path.join(
          opts.out,
          name,
        )}-validation.{png,md}`,
      );
    }

    const fails = failed(checks);

    console.log(
      fails.length
        ? `\n${fails.length} check(s) FAILED: fix them and run again before attaching the evidence`
        : '\nAll required checks passed',
    );

    if (png && !fails.length) console.log(evidenceInstructions(name, opts.out));

    process.exit(fails.length ? 1 : 0);
  });

if (require.main === module) {
  program.parseAsync(process.argv);
}

module.exports = {
  validateIcon,
  toMarkdown,
  failed,
  print,
  checkName,
  pascalCase,
  evidenceInstructions,
  BASELINE,
  SVG_DIR,
};
