// Builds the PDF of the user manual from MANUAL.md.
//
//   node scripts/manual-pdf.mjs [MANUAL.md] [docs/manual/<Name>-Handbuch.pdf]
//
// Needs pandoc and a Chrome/Chromium, and puppeteer-core somewhere Node can resolve it
// (e.g. `npm i --no-save puppeteer-core`, or NODE_PATH pointing to its node_modules).
// CHROME may name the browser; otherwise google-chrome / chromium are tried.
// Layout: dark cover with logo, name, version and the intro; contents; each chapter on a new page;
// footer "<Name> Handbuch · page/pages". The product name comes from the first heading
// ("# LoopStudio – Handbuch"), so the same script serves BandSession.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

// require() honours NODE_PATH, so puppeteer-core need not be a dependency of the app.
const puppeteer = createRequire(import.meta.url)('puppeteer-core');

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const source = resolve(process.argv[2] ?? join(root, 'MANUAL.md'));
const markdown = readFileSync(source, 'utf8');
const name = /^# (.+?) – Handbuch/m.exec(markdown)?.[1] ?? 'LoopStudio';
const target = resolve(process.argv[3] ?? join(root, 'docs', 'manual', `${name}-Handbuch.pdf`));

// Cover: everything between the title and "## Inhalt".
const [head, rest] = markdown.split(/^## Inhalt\s*$/m);
const version = /^(Version .+)$/m.exec(head)?.[1] ?? '';
const intro = head
  .replace(/^# .*$/m, '')
  .replace(version, '')
  .trim();

const pandoc = (text) => execFileSync('pandoc', ['-f', 'gfm', '-t', 'html'], { input: text }).toString();
const introHtml = pandoc(intro);
// Chapters start at each "## n." heading; the separators (---) between them are dropped.
const body = ('## Inhalt\n' + rest).replace(/^---\s*$/gm, '');
const bodyHtml = pandoc(body)
  .replace(/<h2 id="inhalt">/, '<h2 id="inhalt" class="chapter">')
  .replace(/<h2 /g, (match, offset, all) =>
    all.startsWith('<h2 id="inhalt"', offset) ? match : '<h2 class="chapter" ',
  );

const logo = existsSync(join(root, 'icon.svg')) ? readFileSync(join(root, 'icon.svg'), 'utf8') : '';

const html = `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${name} – Handbuch</title>
<base href="${pathToFileURL(dirname(source))}/">
<style>
@page { size: A4; margin: 18mm 17mm 20mm; }
@page :first { margin: 0; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.55 Inter, system-ui, sans-serif; color: #1c222b; margin: 0; }
.cover { width: 210mm; height: 297mm; background: #12161c; color: #eef1f5; padding: 52mm 22mm 0;
  break-after: page; position: relative; }
.cover svg { width: 22mm; height: 22mm; }
.cover h1 { font-size: 40pt; margin: 10mm 0 2mm; letter-spacing: -0.5pt; }
.cover .sub { color: #f5a524; font-size: 17pt; margin-bottom: 14mm; }
.cover p { font-size: 11pt; line-height: 1.7; max-width: 150mm; color: #dfe4ea; }
.cover strong { color: #fff; }
.cover a { color: #4cc9f0; }
.cover .version { color: #a3adbb; margin-top: 12mm; font-size: 10pt; }
h2 { font-size: 20pt; margin: 0 0 6mm; padding-bottom: 2.5mm; border-bottom: 2px solid #f5a524; }
h2.chapter { break-before: page; }
h3 { font-size: 13pt; margin: 7mm 0 2mm; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
a { color: #b26b00; text-decoration: none; }
code { font: 9pt 'DejaVu Sans Mono', monospace; background: #eef1f5; padding: 0.3mm 1.2mm; border-radius: 1mm; }
pre { background: #eef1f5; padding: 3mm 4mm; border-radius: 2mm; break-inside: avoid; }
pre code { padding: 0; }
table { width: 100%; border-collapse: collapse; margin: 3mm 0 4mm; font-size: 9.5pt; break-inside: auto; }
th { background: #1c222b; color: #fff; text-align: left; padding: 1.8mm 2.5mm; }
td { padding: 1.6mm 2.5mm; border-bottom: 1px solid #d9dee5; vertical-align: top; }
tr { break-inside: avoid; }
img { display: block; max-width: 100%; max-height: 118mm; margin: 3mm auto 4mm; border-radius: 2mm;
  break-inside: avoid; }
blockquote { margin: 4mm 0; padding: 2mm 4mm; border-left: 3px solid #f5a524; background: #fdf6e9; }
#inhalt + ol a { color: #b26b00; }
</style></head><body>
<section class="cover">${logo}<h1>${name}</h1><div class="sub">Handbuch</div>${introHtml}
<p class="version">${version}</p></section>
${bodyHtml}
</body></html>`;

const work = mkdtempSync(join(tmpdir(), 'manual-'));
const page = join(work, 'manual.html');
writeFileSync(page, html);

const chrome =
  process.env.CHROME ??
  ['google-chrome', 'chromium', 'chromium-browser'].find((cmd) => {
    try {
      return !!execFileSync('which', [cmd]).toString().trim();
    } catch {
      return false;
    }
  });
const executablePath = chrome?.includes('/') ? chrome : execFileSync('which', [chrome]).toString().trim();
const browser = await puppeteer.launch({
  executablePath,
  args: ['--no-sandbox', '--allow-file-access-from-files'],
});
const tab = await browser.newPage();
await tab.goto(pathToFileURL(page).href, { waitUntil: 'networkidle0' });
await tab.pdf({
  path: target,
  format: 'A4',
  printBackground: true,
  preferCSSPageSize: true,
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate: `<div style="font: 7pt Inter, sans-serif; color: #6b7480; width: 100%; text-align: center;">${name} Handbuch · <span class="pageNumber"></span>/<span class="totalPages"></span></div>`,
});
await browser.close();
console.log(`${target}`);
