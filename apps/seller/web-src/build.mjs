import { build } from 'esbuild';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(__dirname, '../web');
const stylesDir = resolve(__dirname, 'styles');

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
  'workspace',
];

const STYLE_PARTIALS = [
  '01-tokens-and-base.css',
  '02-sidebar-and-overview.css',
  '03-topology.css',
  '04-charts-and-oauth.css',
  '05-trial-and-history.css',
  '06-seller-and-dialogs.css',
  '07-launcher.css',
  '08-account-pool-and-relay.css',
  '09-docking-and-settings.css',
  '10-egress.css',
  '11-cat-wallet-and-tooltips.css',
  '12-terminal-core.css',
  '13-terminal-grid-and-launch.css',
  '14-terminal-attention-palette.css',
  '15-terminal-preview-drawer.css',
  '16-terminal-rich-preview.css',
  '17-models-grouped.css',
  '18-connect-drawer-and-settings-polish.css',
  '19-remote-ssh-and-shortcuts.css',
];

const BANNER = '// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.\n';
const CSS_BANNER = '/* Generated from apps/seller/web-src/styles/ — DO NOT EDIT DIRECTLY. */\n';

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

const actualStyleFiles = readdirSync(stylesDir)
  .filter((name) => name.endsWith('.css'))
  .sort();
const listedStyleFiles = [...STYLE_PARTIALS].sort();
if (
  actualStyleFiles.length !== listedStyleFiles.length ||
  actualStyleFiles.some((name, idx) => name !== listedStyleFiles[idx])
) {
  throw new Error(
    `STYLE_PARTIALS mismatch with ${stylesDir}: listed=${listedStyleFiles.join(', ')} actual=${actualStyleFiles.join(', ')}`
  );
}

const bundledCss =
  CSS_BANNER +
  STYLE_PARTIALS.map((name) => readFileSync(resolve(stylesDir, name), 'utf8')).join('');
writeFileSync(resolve(outDir, 'workspace.css'), bundledCss, 'utf8');

console.log(
  `Built ${ENTRYPOINTS.length} WebUI bundles + workspace.css (${STYLE_PARTIALS.length} partials) into ${outDir}`
);
