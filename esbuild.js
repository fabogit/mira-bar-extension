const esbuild = require('esbuild');

const isProduction = process.argv.includes('--production');
const isWatch = process.argv.includes('--watch');

/**
 * @param {string} mark - Symbol esbuild puts before the severity.
 * @param {string} label - ERROR or WARNING.
 * @param {import('esbuild').Message[]} messages
 */
function report(mark, label, messages) {
  for (const { text, location } of messages) {
    console.error(`${mark} [${label}] ${text}`);
    if (location) {
      console.error(`    ${location.file}:${location.line}:${location.column + 1}:`);
    }
  }
}

/**
 * Watch mode only: marks the start and end of every build for the VS Code task (.vscode/tasks.json,
 * `beginsPattern` / `endsPattern`) and prints each error as two lines, `✘ [ERROR] message` then
 * `    file:line:column:`, which the task's problem matcher turns into entries of the Problems panel
 * (esbuild's own report has a blank line between the two, which a multi-line matcher cannot cross).
 *
 * @type {import('esbuild').Plugin}
 */
const watchReport = {
  name: 'watch-report',
  setup(build) {
    build.onStart(() => {
      console.log('[watch] build started');
    });
    build.onEnd((result) => {
      report('✘', 'ERROR', result.errors);
      report('▲', 'WARNING', result.warnings);
      console.log('[watch] build finished');
    });
  },
};

/** @type {import('esbuild').BuildOptions} */
const buildOptions = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  external: ['vscode', '*.node'],
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  sourcemap: !isProduction,
  minify: isProduction,
  // Watch: the plugin above reports; esbuild's own log would print every error twice.
  logLevel: isWatch ? 'silent' : 'info',
  plugins: isWatch ? [watchReport] : [],
};

async function run() {
  if (isWatch) {
    const ctx = await esbuild.context(buildOptions);
    await ctx.watch();
    console.log('[esbuild] Watching for changes...');
  } else {
    await esbuild.build(buildOptions);
    console.log('[esbuild] Build complete.');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
