import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const studioDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const pkg = JSON.parse(readFileSync(join(studioDir, 'package.json'), 'utf8'));
const unitDir = join(studioDir, 'tests', 'unit');
const entryFiles = readdirSync(unitDir)
  .filter(name => name.endsWith('.test.ts') || name.endsWith('.test.tsx'))
  .sort()
  .map(name => join(unitDir, name));

if (!entryFiles.length) {
  console.error('No unit test files found in studio/tests/unit/');
  process.exit(1);
}

const rawQueryPlugin = {
  name: 'raw-query',
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, args => ({
      path: resolve(dirname(args.importer), args.path.slice(0, -4)),
      namespace: 'raw-query',
    }));
    build.onLoad({ filter: /.*/, namespace: 'raw-query' }, args => ({
      contents: readFileSync(args.path, 'utf8'),
      loader: 'text',
    }));
  },
};

const outDir = mkdtempSync(join(tmpdir(), 'crocodile-studio-unit-'));
try {
  const compiledFiles = [];
  for (const entry of entryFiles) {
    const outFile = join(outDir, basename(entry).replace(/\.tsx?$/, '.mjs'));
    await esbuild.build({
      entryPoints: [entry],
      outfile: outFile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      jsx: 'automatic',
      banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
      define: { __STUDIO_VERSION__: JSON.stringify(pkg.version) },
      loader: { '.css': 'empty', '.svg': 'text', '.txt': 'text' },
      plugins: [rawQueryPlugin],
      logLevel: 'silent',
    });
    compiledFiles.push(outFile);
  }
  const result = spawnSync(process.execPath, ['--test', ...compiledFiles], {
    cwd: studioDir,
    stdio: 'inherit',
  });
  process.exit(result.status ?? 1);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
