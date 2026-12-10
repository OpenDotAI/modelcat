import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(__dirname, '../web');

const ENTRYPOINTS = [
  'connections',
  'desktop-account',
  'desktop',
  'drawer',
  'launcher',
  'navigation',
  'request-history',
  'terminal',
  'visuals',
  'vm-monitor',
];

const BANNER = '// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.\n';

await Promise.all(
  ENTRYPOINTS.map((name) =>
    build({
      absWorkingDir: __dirname,
      entryPoints: [resolve(__dirname, `${name}.ts`)],
      outfile: resolve(outDir, `${name}.js`),
      bundle: true,
      format: 'iife',
      target: 'safari16',
      minify: false,
      legalComments: 'none',
      charset: 'utf8',
      banner: { js: BANNER },
    })
  )
);

console.log(`Built ${ENTRYPOINTS.length} WebUI bundles into ${outDir}`);
