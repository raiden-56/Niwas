// Publishes the built demo (apps/web/out) to the gh-pages branch of this repository's origin,
// which is where GitHub Pages serves it from. Build it first: npm run demo:build
//
// The branch holds generated files only, so each publish replaces it with a single new commit.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = path.join(root, 'apps', 'web', 'out');
if (!fs.existsSync(path.join(out, 'index.html'))) {
  console.error('apps/web/out is missing. Build the demo first: npm run demo:build');
  process.exit(1);
}

const read = (...args) => execFileSync('git', args, { cwd: root }).toString().trim();
const remote = read('remote', 'get-url', 'origin');
const name = read('config', 'user.name');
const email = read('config', 'user.email');
const source = read('rev-parse', '--short', 'HEAD');

const scratch = path.join(out, '.git');
// Some of the built files sit deeper than Windows allows by default; this lets Git handle them.
const git = (...args) => execFileSync('git', ['-c', 'core.longpaths=true', ...args], { cwd: out, stdio: 'inherit' });
fs.rmSync(scratch, { recursive: true, force: true });
try {
  git('init', '--quiet', '--initial-branch=gh-pages');
  git('add', '--all');
  git('-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '--quiet', '-m', `Publish the read-only demo (built from ${source})`);
  git('push', '--force', remote, 'gh-pages');
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log('\nPublished to the gh-pages branch.');
