// 公開リポジトリに、本番の個人情報・認証情報・ID が入っていないかを調べる（push 前と GitHub Actions で実行）
//   node tests/public_scan.test.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const skip = new Set(['.git', 'node_modules', '.playwright-mcp']);
const files = [];
(function walk(d) { fs.readdirSync(d, { withFileTypes: true }).forEach(e => { if (skip.has(e.name)) return; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); }); })(root);

const rules = [
  ['メールアドレス（example.com 以外）', /[A-Za-z0-9._%+-]+@(?!example\.(com|invalid)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ['社内のドメイン', /sss-edu\.org/gi],
  ['本番の講師ID（T＋数字）', /\bT\d{4,}\b/g],
  ['Google のファイル・スクリプトの ID らしい文字列', /\b1[A-Za-z0-9_-]{32,}\b/g],
  ['秘密鍵・トークン', /(PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[bp]-|"refresh_token"|client_secret)/g],
  ['電話番号', /\b0\d{1,4}-\d{1,4}-\d{3,4}\b/g],
  ['口座・マイナンバー', /(口座番号|マイナンバー|個人番号)\s*[:：]?\s*\d/g]
];
// 例外：公開してよい値だけ（API の URL は config.js にだけ置く。テストのダミーの講師IDは X＋数字）
const allow = [];
// API の URL は config.js の決まった1行にだけ許す（それ以外の行は通常どおり調べる）
const API_LINE = /^window\.PORTAL_API = 'https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec';$/m;
// 例外：テストの固定値（架空のメール、PBKDF2 の公開テストベクトル）。値そのものを指定する
const allowValues = new Set(['A@B.co', 'a@b.co', '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b']);
let ng = 0;
files.forEach(f => {
  const rel = path.relative(root, f).split(path.sep).join('/');
  if (rel === 'tests/public_scan.test.js') return;   // このファイル自身（規則の文字列）
  let text = fs.readFileSync(f, 'utf8');
  if (rel === 'web/config.js') { if (!API_LINE.test(text)) { ng++; console.log('NG web/config.js：API の行の形が想定と違う'); } text = text.replace(API_LINE, ''); }
  rules.forEach(([name, re]) => {
    if (allow.some(a => a.file === rel && a.rule === name)) return;
    const hits = (text.match(re) || []).filter(h => !allowValues.has(h));
    if (hits.length) { ng++; console.log(`NG ${rel}：${name} ${hits.length}件`); }   // 中身は表示しない
  });
});
// 架空データの講師IDは本番の形（T＋数字）と違うこと
const dummy = fs.readFileSync(path.join(root, 'web/test/dummy-data.js'), 'utf8');
if (!/'X' \+ String\(9000 \+ i\)/.test(dummy)) { ng++; console.log('NG ダミーの講師IDの形が変わった'); }
// テストページは外への通信を禁止していること
['web/test/index.html', 'web/test/admin.html', 'web/test/teacher.html'].forEach(p => {
  const html = fs.readFileSync(path.join(root, p), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const metas = html.match(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/g) || [];
  const m = metas.length === 1 ? metas[0].match(/content="([^"]*)"/) : null;
  const d = {}; let dup = false;   // 同じ指定が2回あれば失敗（ブラウザは最初の方を使うため）
  if (m) m[1].split(';').forEach(x => { const t = x.trim().split(/\s+/); if (!t[0]) return; if (t[0] in d) dup = true; d[t[0]] = t.slice(1).join(' '); });
  if (!m || dup || d['default-src'] !== "'none'" || d['connect-src'] !== "'none'" || d['script-src'] !== "'self'" || d['form-action'] !== "'none'" || /<script(?![^>]*\bsrc=)/i.test(html)) { ng++; console.log('NG ' + p + '：CSP（default/connect/form-action は none、script は self のみ、インラインスクリプトなし）'); }
});
if (process.argv.includes('--git')) {
  // push する予定の差分（origin/main → HEAD）の追加行を、ファイルごとに同じ規則で調べる
  const { execSync } = require('child_process');
  const base = execSync('git rev-parse --verify origin/main', { cwd: root }).toString().trim();
  const diff = execSync(`git diff --unified=0 --no-color ${base} HEAD`, { cwd: root, maxBuffer: 64 << 20 }).toString();
  const added = {};
  let cur = null, inHunk = false;   // 見出し（+++ b/…）は「diff --git」の直後だけ。@@ の後の + 行はすべて中身
  diff.split('\n').forEach(l => {
    if (l.startsWith('diff --git ')) { cur = null; inHunk = false; return; }
    if (!inHunk && l.startsWith('+++ ')) { cur = l === '+++ /dev/null' ? null : l.replace(/^\+\+\+ b\//, ''); return; }
    if (l.startsWith('@@')) { inHunk = true; return; }
    if (inHunk && cur && l.startsWith('+')) (added[cur] = added[cur] || []).push(l.slice(1));
  });
  Object.keys(added).forEach(rel => {
    if (rel === 'tests/public_scan.test.js') return;   // 規則の定義そのもの（このファイルは人が確認する）
    const lines = added[rel].filter(l => !(rel === 'web/config.js' && API_LINE.test(l)));
    const text = lines.join('\n');
    rules.forEach(([name, re]) => {
      const hits = (text.match(re) || []).filter(h => !allowValues.has(h));
      if (hits.length) { ng++; console.log(`NG push 予定の差分 ${rel}：${name} ${hits.length}件`); }
    });
  });
  console.log(`push 予定の差分：${Object.keys(added).length}ファイルを確認`);
}
console.log(ng ? `NG ${ng}件` : `すべて OK（${files.length}ファイル）`); process.exit(ng ? 1 : 0);
