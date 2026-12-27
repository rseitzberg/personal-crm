// Builds the site into dist-site, for Cloudflare (wrangler.jsonc) and GitHub Pages (demo-site.yml): the app, plus what protects it.
// Cloudflare reads _headers. GitHub Pages can't send headers, so the page itself carries the ones that work from there.
// CRM_SITE says what the site is, and holds only public values:
//   CRM_SITE=demo                                                       made-up data, no database
//   CRM_SITE="https://<project ref>.supabase.co sb_publishable_..."     the real CRM
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const fail = (why) => { console.error(`build-site: ${why}`); process.exit(1); };
const [url, key, ...more] = (process.env.CRM_SITE ?? '').trim().split(/\s+/), demo = url === 'demo' && !key;
if (!url) fail('CRM_SITE is not set. Use "demo", or the project address and the publishable key with a space between them.');
if (!demo) {
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) fail('the first part of CRM_SITE must be "demo" or look like https://<20 letters>.supabase.co');
  if (!/^sb_publishable_[\w-]{20,}$/.test(key ?? '')) fail('the second part of CRM_SITE must be the publishable key (sb_publishable_...). Never put a secret key here.');
  if (more.length) fail('CRM_SITE has more than two parts');
}

execFileSync('npx', ['vite', 'build', 'web', '--outDir', '../dist-site', '--emptyOutDir'], {
  stdio: 'inherit', env: { ...process.env, VITE_DEMO: demo ? '1' : '', VITE_SUPABASE_URL: demo ? '' : url, VITE_SUPABASE_KEY: demo ? '' : key },
});

const csp = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", `connect-src ${demo ? "'none'" : url}`, "base-uri 'none'", "form-action 'none'"].join('; ');
const page = readFileSync('dist-site/index.html', 'utf8'), top = '<meta charset="utf-8" />';
if (!page.includes(top)) fail('index.html has changed, so its protection could not be added');
writeFileSync('dist-site/index.html', page.replace(top, `${top}\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />\n    <meta name="robots" content="noindex, nofollow" />`));
writeFileSync('dist-site/_headers', `/*
  Content-Security-Policy: ${csp}; frame-ancestors 'none'
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Cross-Origin-Opener-Policy: same-origin
  X-Robots-Tag: noindex, nofollow
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`);
console.log(`Built dist-site: ${demo ? 'made-up data, no database' : `the CRM on ${url}`}`);
