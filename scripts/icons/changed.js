/* eslint-disable no-console, no-restricted-syntax, no-await-in-loop */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Command } = require('commander');

const render = require('./render');
const { validateIcon, failed, print, toMarkdown } = require('./validate-icon');
const OVERRIDES = require('./overrides.json');

const { ROOT } = render;
const SVG_DIR = path.join(ROOT, 'packages/icons/src/svg');
const GIT = { cwd: ROOT };
const BIG = { cwd: ROOT, maxBuffer: 50 * 1024 * 1024 };
const DEFAULTS = {
  stroke: false,
  allowFixedColors: false,
  allowOffGrid: false,
  skipSibling: false,
  tolerance: 0.1,
};

function gitShow(base, relPath) {
  return execFileSync('git', ['show', `${base}:${relPath}`], BIG);
}

function inBase(base, relPath) {
  try {
    execFileSync('git', ['cat-file', '-e', `${base}:${relPath}`], {
      ...GIT,
      stdio: 'ignore',
    });

    return true;
  } catch (e) {
    return false;
  }
}

function changedIcons(base, head) {
  const target = head ? `${base}...${head}` : base;
  const output = execFileSync(
    'git',
    [
      'diff',
      '--name-status',
      '--diff-filter=AMRD',
      target,
      '--',
      'packages/icons/src/svg',
    ],
    { ...GIT, encoding: 'utf8' },
  );
  const byName = new Map();
  const deleted = [];
  const add = (name, status, file, previousPath) => {
    if (!byName.has(name)) {
      byName.set(name, { name, status, file, previousPath });
    }
  };

  output
    .split('\n')
    .filter(line => line.trim())
    .forEach(line => {
      const [status, first, second] = line.split('\t');

      if (status === 'D') {
        deleted.push(path.basename(first, '.svg'));
      } else if (status.startsWith('R')) {
        add(path.basename(second, '.svg'), 'R', second, first);
      } else if (status === 'A') {
        add(path.basename(first, '.svg'), 'A', first, undefined);
      } else if (status === 'M') {
        add(path.basename(first, '.svg'), 'M', first, first);
      }
    });

  if (!head) {
    const untracked = execFileSync(
      'git',
      [
        'ls-files',
        '--others',
        '--exclude-standard',
        '--',
        'packages/icons/src/svg',
      ],
      { ...GIT, encoding: 'utf8' },
    );

    untracked
      .split('\n')
      .filter(line => line.trim())
      .forEach(file => {
        add(path.basename(file, '.svg'), 'A', file, undefined);
      });
  }

  return {
    entries: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    deleted: [...new Set(deleted)].sort(),
  };
}

function rangeLabel(base, head) {
  return head ? `${base}...${head}` : `${base} (working tree)`;
}

function siblingFor(name, options) {
  if (options.skipSibling) return undefined;
  if (options.sibling) return options.sibling;

  const derived = name.endsWith('_filled')
    ? name.replace(/_filled$/, '')
    : `${name}_filled`;

  return fs.existsSync(path.join(SVG_DIR, `${derived}.svg`))
    ? derived
    : undefined;
}

function optionsFor(entry) {
  const override = OVERRIDES[entry.name] || {};

  return {
    override,
    options: { ...DEFAULTS, ...override },
  };
}

function overrideCheck(override) {
  const hasReason =
    typeof override.reason === 'string' && override.reason.trim().length > 0;

  return hasReason
    ? undefined
    : {
        id: 'override',
        label: 'Exception has a reason',
        status: 'FAIL',
        detail: 'scripts/icons/overrides.json entry needs a reason',
      };
}

function resultOf(checks) {
  if (failed(checks).length) return 'FAIL';
  if (checks.some(c => c.status === 'WARN')) return 'WARN';

  return 'PASS';
}

function firstLine(err) {
  return ((err && err.message) || String(err)).split('\n')[0];
}

function crashCheck(err) {
  return {
    id: 'crash',
    label: 'Validator ran without crashing',
    status: 'FAIL',
    detail: firstLine(err),
  };
}

function comparisonRows(beforeChecks = [], afterChecks = []) {
  const beforeById = new Map(beforeChecks.map(c => [c.id, c]));
  const afterById = new Map(afterChecks.map(c => [c.id, c]));
  const ids = afterChecks.map(c => c.id);

  beforeChecks.forEach(c => {
    if (!afterById.has(c.id)) ids.push(c.id);
  });

  return ids.map(id => {
    const before = beforeById.get(id);
    const after = afterById.get(id);
    const { label, detail } = after || before;

    return `| ${label} | ${before ? before.status : 'n/a'} | ${
      after ? after.status : 'n/a'
    } | ${detail} |`;
  });
}

function summaryTable(rows) {
  return [
    '| Icon | Change | Before | After | Failed checks (after) |',
    '| ---- | ------ | ------ | ----- | --------------------- |',
    ...rows.map(({ afterChecks, beforeChecks, change, name }) => {
      const ids = failed(afterChecks)
        .map(c => c.id)
        .join(', ');

      return `| \`${name}\` | ${change} | ${
        beforeChecks ? resultOf(beforeChecks) : 'n/a'
      } | ${resultOf(afterChecks)} | ${ids || '-'} |`;
    }),
  ].join('\n');
}

function buildIndex({ base, head, rows }) {
  const sections = rows.map(({ afterChecks, beforeChecks, hasPng, name }) =>
    [
      `## \`${name}\``,
      '',
      ...(hasPng ? [`![${name} validation](${name}-validation.png)`, ''] : []),
      '| Check | Before | After | Detail |',
      '| ----- | ------ | ----- | ------ |',
      ...comparisonRows(beforeChecks, afterChecks),
      '',
    ].join('\n'),
  );

  return [
    '<!-- icons-validate -->',
    '',
    '### Icon validation',
    '',
    `${rangeLabel(base, head)}: ${rows.length} icon(s) changed.`,
    '',
    summaryTable(rows),
    '',
    ...sections,
  ].join('\n');
}

function stepSummary({ base, head, rows }) {
  const lines = [
    '### Icon validation',
    '',
    `${rangeLabel(base, head)}: ${rows.length} icon(s) changed.`,
    '',
    summaryTable(rows),
    '',
    'The table compares the icon at the base revision (Before) with the PR version (After).',
    '',
    "The visual sheet is the dev's local deliverable; this job reports the verdict only.",
  ];

  rows.forEach(({ afterChecks, beforeChecks, change, name }) => {
    lines.push(
      '',
      `<details><summary><code>${name}</code> (${change}): before ${
        beforeChecks ? resultOf(beforeChecks) : 'n/a'
      }, after ${resultOf(afterChecks)}</summary>`,
      '',
      '| Check | Before | After | Detail |',
      '| ----- | ------ | ----- | ------ |',
      ...comparisonRows(beforeChecks, afterChecks),
      '',
      '</details>',
    );
  });

  lines.push('');

  return lines.join('\n');
}

async function beforeChecksFor(base, baseTmp, entry, options) {
  const { name, previousPath } = entry;
  const baseFile = path.join(baseTmp, `${name}.svg`);

  fs.writeFileSync(baseFile, gitShow(base, previousPath));

  let siblingName = siblingFor(name, options);

  if (siblingName) {
    const siblingPath = `packages/icons/src/svg/${siblingName}.svg`;

    if (inBase(base, siblingPath)) {
      fs.writeFileSync(
        path.join(baseTmp, `${siblingName}.svg`),
        gitShow(base, siblingPath),
      );
    } else {
      siblingName = undefined;
    }
  }

  const { checks } = await validateIcon({
    name,
    file: baseFile,
    svgDir: baseTmp,
    siblingName,
    inRegistry: false,
    sheet: false,
    stroke: options.stroke,
    allowFixedColors: options.allowFixedColors,
    allowOffGrid: options.allowOffGrid,
    skipSibling: options.skipSibling,
    tolerance: options.tolerance,
  });

  return checks;
}

async function run({ base, head, out, noSheet = false, advisory = false }) {
  try {
    execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], {
      ...GIT,
      stdio: 'ignore',
    });
  } catch (e) {
    console.error(
      `Base "${base}" does not resolve to a commit — the base branch was rebased or force-pushed since this ref was taken. Pass a current --base.`,
    );

    return 2;
  }

  const { entries, deleted } = changedIcons(base, head);

  if (!entries.length && !deleted.length) {
    console.log(`No icon changes between ${rangeLabel(base, head)}.`);

    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        '### Icon validation\n\nNo icons added or changed in this PR.\n',
      );
    }

    return 0;
  }

  if (deleted.length) {
    console.log(
      `\nNOTE: ${deleted.length} icon(s) deleted, not validated: ${deleted.join(
        ', ',
      )}`,
    );
  }

  if (!entries.length) return 0;

  const missing = render.missingDependencies();

  if (missing.length) {
    console.error(
      `Missing dependencies: ${missing.join(
        ', ',
      )}. Run "yarn" at the repo root.`,
    );

    return 2;
  }

  fs.mkdirSync(out, { recursive: true });

  const rows = [];
  const needsBefore = entries.some(entry => entry.previousPath);
  const baseTmp = needsBefore
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'icons-before-'))
    : undefined;

  try {
    for (const entry of entries) {
      const { name } = entry;
      const { override, options } = optionsFor(entry);
      let before;

      try {
        before = entry.previousPath
          ? await beforeChecksFor(base, baseTmp, entry, options)
          : undefined;
      } catch (err) {
        console.error(
          `before: ${name} could not be measured at the base (${firstLine(
            err,
          )}) — reporting the After verdict only`,
        );
      }

      // One bad icon must never cost the PR its whole report: a crashing render
      // (unparseable SVG, dependency blow-up) becomes a FAIL row, the loop
      // moves on, and index.md still reaches the PR with every other verdict.
      let after;
      let png;

      try {
        ({ checks: after, png } = await validateIcon({
          name,
          file: path.join(ROOT, entry.file),
          siblingName: siblingFor(name, options),
          inRegistry: true,
          stroke: options.stroke,
          allowFixedColors: options.allowFixedColors,
          allowOffGrid: options.allowOffGrid,
          skipSibling: options.skipSibling,
          tolerance: options.tolerance,
          sheet: !noSheet,
        }));

        if (OVERRIDES[name]) {
          const invalid = overrideCheck(override);

          if (invalid) after.push(invalid);
        }
      } catch (err) {
        after = [crashCheck(err)];
        png = undefined;
      }

      const pngName = `${name}-validation.png`;

      if (png) fs.writeFileSync(path.join(out, pngName), png);

      fs.writeFileSync(
        path.join(out, `${name}-validation.md`),
        toMarkdown(name, after, pngName),
      );

      console.log(`\n${name}`);
      print(after);

      if (before) {
        console.log(`before: ${resultOf(before)}, after: ${resultOf(after)}`);
      }

      rows.push({
        name,
        change: entry.status,
        beforeChecks: before,
        afterChecks: after,
        png,
        hasPng: Boolean(png),
      });
    }
  } finally {
    if (baseTmp) fs.rmSync(baseTmp, { recursive: true, force: true });
  }

  fs.writeFileSync(
    path.join(out, 'index.md'),
    buildIndex({ base, head, rows }),
  );

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      stepSummary({ base, head, rows }),
    );
  }

  const count = status =>
    rows.filter(row => resultOf(row.afterChecks) === status).length;
  const fails = count('FAIL');

  console.log(
    `\n${rows.length} icon(s) validated: ${count('PASS')} PASS, ${count(
      'WARN',
    )} WARN, ${fails} FAIL`,
  );

  if (fails > 0 && advisory) {
    console.log(
      '\nAdvisory mode: the job stays green, see the table above and the step summary.',
    );
  }

  return fails && !advisory ? 1 : 0;
}

const program = new Command();

program
  .option('--base <ref>', 'base git ref to compare from', 'origin/master')
  .option(
    '--head <ref>',
    'head git ref to compare to (default: the working tree)',
  )
  .option(
    '--out <dir>',
    'where to write the PNG, markdown and index evidence',
    '.icon-validation',
  )
  .option(
    '--no-sheet',
    'verdict only: skip the PNG and markdown sheet (CI gate mode)',
  )
  .option(
    '--advisory',
    'keep the job green when a check fails; report only',
    false,
  )
  .action(async opts => {
    process.exit(await run({ ...opts, noSheet: !opts.sheet }));
  });

program.parseAsync(process.argv);
