import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { parse as parseYaml } from 'yaml';

const ROOT = import.meta.dirname;
const BASE = process.env.ALTITUDE_BASE ?? '/altitude/';
// Data files published with the site. Feedback and notes never leave the private repo.
const DATA_FILES = ['latest.json', 'library.json', 'status.json'];

/** Import config/*.yaml as plain objects (build time only, no runtime dependency). */
function yamlPlugin(): Plugin {
  return {
    name: 'altitude-yaml',
    transform(code, id) {
      if (!id.endsWith('.yaml')) return null;
      return { code: `export default ${JSON.stringify(parseYaml(code))};`, map: null };
    },
  };
}

/** Serve data/ in dev and copy the public data files into the build. */
function dataPlugin(): Plugin {
  return {
    name: 'altitude-site-data',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0] ?? '';
        const prefix = `${BASE}data/`;
        if (!url.startsWith(prefix)) return next();
        const name = url.slice(prefix.length);
        const file = join(ROOT, 'data', name);
        if (!DATA_FILES.includes(name) || !existsSync(file)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const name of DATA_FILES) {
        const file = join(ROOT, 'data', name);
        if (existsSync(file)) {
          this.emitFile({ type: 'asset', fileName: `data/${name}`, source: readFileSync(file) });
        }
      }
    },
  };
}

// Content Security Policy, injected at build time only (Vite dev needs websockets).
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://www.youtube.com",
  'frame-src https://www.youtube-nocookie.com https://www.youtube.com',
  "connect-src 'self' https://api.github.com",
  "img-src 'self' data: https://i.ytimg.com",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function cspPlugin(): Plugin {
  return {
    name: 'altitude-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<!-- csp -->', `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`);
    },
  };
}

function listPublicFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listPublicFiles(full, `${prefix}${name}/`));
    else out.push(`${prefix}${name}`);
  }
  return out;
}

/** Generate sw.js with the precache list and a content-derived version. */
function serviceWorkerPlugin(): Plugin {
  return {
    name: 'altitude-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.startsWith('data/') && !f.endsWith('.map'));
      const publicFiles = listPublicFiles(join(ROOT, 'app/public'));
      const shell = [
        './',
        ...files.filter((f) => f !== 'index.html').map((f) => `./${f}`),
        ...publicFiles.map((f) => `./${f}`),
      ].sort();
      const hash = createHash('sha256');
      for (const f of Object.keys(bundle).sort()) {
        const item = bundle[f]!;
        hash.update(f);
        hash.update(item.type === 'chunk' ? item.code : item.source);
      }
      for (const f of publicFiles) {
        hash.update(f);
        hash.update(readFileSync(join(ROOT, 'app/public', f)));
      }
      const version = hash.digest('hex').slice(0, 12);
      const template = readFileSync(join(ROOT, 'app/sw.template.js'), 'utf8');
      const source = template
        .replace('__VERSION__', JSON.stringify(version))
        .replace('__PRECACHE__', JSON.stringify(shell));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  root: resolve(ROOT, 'app'),
  base: BASE,
  publicDir: resolve(ROOT, 'app/public'),
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  plugins: [yamlPlugin(), dataPlugin(), cspPlugin(), serviceWorkerPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version),
  },
  build: {
    outDir: resolve(ROOT, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
  },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
});
