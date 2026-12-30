// Builds the read-only demo: the web app as plain files in apps/web/out, ready for any static
// host. It needs the recorded sample data in apps/web/demo-data (npm run demo:capture).
//
//   npm run demo:build                  served from /Niwas (a GitHub Pages project site)
//   npm run demo:build -- --base=/x     served from /x
//   npm run demo:build -- --base=       served from the root of a domain
//
// This replaces apps/web/.next, so run `npm run build` again before `npm run start:web`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const web = path.join(root, 'apps', 'web');
const data = path.join(web, 'demo-data');
const out = path.join(web, 'out');

const baseArg = process.argv.find((arg) => arg.startsWith('--base='));
const base = (baseArg ? baseArg.slice('--base='.length) : '/Niwas').replace(/\/+$/, '');
if (base && !/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(base)) {
  console.error(`--base must be a folder path such as /Niwas, not "${base}".`);
  process.exit(1);
}
if (!fs.existsSync(path.join(data, 'routes.json'))) {
  console.error('apps/web/demo-data is missing. Record it first, with the app running: npm run demo:capture');
  process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
const build = spawnSync('npm run build -w @pm/web', {
  cwd: root,
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, NEXT_PUBLIC_DEMO_MODE: '1', NEXT_PUBLIC_BASE_PATH: base },
});
if (build.status !== 0) process.exit(build.status ?? 1);

/**
 * Each page comes with small data files that the browser fetches ahead of a click, named like
 * __next.a.b.c.txt. On Windows, Next.js writes them as nested folders instead (__next.a/b/c.txt),
 * which the browser never asks for. This puts them where they are looked for. On other systems
 * there is nothing to move.
 */
function flattenPrefetchFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '_next') continue;
    const folder = path.join(dir, entry.name);
    if (!entry.name.startsWith('__next.')) {
      flattenPrefetchFiles(folder);
      continue;
    }
    for (const file of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const inside = path.relative(folder, path.join(file.parentPath, file.name)).split(path.sep).join('.');
      fs.renameSync(path.join(file.parentPath, file.name), path.join(dir, entry.name + '.' + inside));
    }
    fs.rmSync(folder, { recursive: true });
  }
}
flattenPrefetchFiles(out);

fs.cpSync(data, path.join(out, 'demo'), { recursive: true });
// GitHub Pages skips folders that start with an underscore (Next.js keeps its files in _next)
// unless this file is present.
fs.writeFileSync(path.join(out, '.nojekyll'), '');

console.log(`\nThe demo is in apps/web/out, built to be served from ${base || '/'}.`);
