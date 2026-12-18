/**
 * Copies the browser-only build into docs/ so GitHub Pages can serve it from the
 * branch (no Actions workflow needed, which also means no `workflow` token scope).
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const src = 'dist-static';
const out = 'docs';
if (!existsSync(src)) {
  console.error('dist-static missing: run npm run build:static first');
  process.exit(1);
}
mkdirSync(out, { recursive: true });
rmSync(`${out}/assets`, { recursive: true, force: true });
rmSync(`${out}/index.html`, { force: true });
rmSync(`${out}/404.html`, { force: true });
cpSync(`${src}/index.html`, `${out}/index.html`);
cpSync(`${src}/assets`, `${out}/assets`, { recursive: true });
cpSync(`${src}/index.html`, `${out}/404.html`);
writeFileSync(`${out}/.nojekyll`, '');
console.log('copied static build into docs/');
