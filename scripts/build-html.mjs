import { readFile, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const readPublic = (file, encoding) => readFile(new URL(`../public/${file}`, import.meta.url), encoding);
const modules = ['catalog.mjs', 'lineup.mjs', 'icons.mjs', 'project-data.mjs', 'app.mjs'];
const logoPath = '/assets/jcchelper-logo.png';
const [page, styles, stage, logo, snapshot, ...sources] = await Promise.all([
  readPublic('index.html', 'utf8'),
  readPublic('styles.css', 'utf8'),
  readPublic('assets/season-stage.webp'),
  readPublic(logoPath.slice(1)),
  readFile(new URL('../data/catalog.json', import.meta.url), 'utf8'),
  ...modules.map(file => readPublic(file, 'utf8')),
]);

const styleTag = '<link rel="stylesheet" href="/styles.css">';
const scriptTag = '<script type="module" src="/app.mjs"></script>';
const stagePath = '/assets/season-stage.webp';
if (!page.includes(styleTag) || !page.includes(scriptTag) || !page.includes(logoPath) || !styles.includes(stagePath)) {
  throw new Error('页面入口已变更，请更新单文件构建配置');
}
const program = sources.map(source => source.replace(/^import \{[^\n]+\} from '[^\n]+';\n/gm, '').replace(/^export (?=(?:async )?function |const )/gm, '')).join('\n');
new Script(program, { filename: 'standalone.js' });

const inlineStyles = styles.replace(stagePath, `data:image/webp;base64,${stage.toString('base64')}`);
const inlineData = JSON.stringify(JSON.parse(snapshot)).replaceAll('<', '\\u003c');
const inlineScript = program.replace(/<\/script/gi, '<\\/script');
const output = page.replaceAll(logoPath, `data:image/png;base64,${logo.toString('base64')}`).replace(styleTag, () => `<style>\n${inlineStyles}</style>`).replace(scriptTag, () => (
  `<script type="application/json" id="embedded-catalog">${inlineData}</script>\n  <script type="module">\n${inlineScript}</script>`
));
const filename = '铲铲战术台.html';
await writeFile(new URL(`../${filename}`, import.meta.url), output);
console.log(`已生成 ${filename}（${Math.round(Buffer.byteLength(output) / 1024)} KiB）`);
