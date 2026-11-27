// API の純粋な関数のテスト（Apps Script の Utilities を Node で差し替え）
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const Utilities = {
  getUuid: () => crypto.randomUUID(),
  computeDigest: (_a, s) => Array.from(crypto.createHash('sha256').update(String(s), 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),
  DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
  formatDate: (d, tz, f) => { const x = tz === 'UTC' ? d : new Date(d.getTime() + 9 * 3600000); const y = x.getUTCFullYear(), m = ('0' + (x.getUTCMonth() + 1)).slice(-2), dd = ('0' + x.getUTCDate()).slice(-2); return f === 'yyyy-MM' ? `${y}-${m}` : `${y}-${m}-${dd}`; }
};
const src = "const DATA_ID='x', ADMIN_EMAILS=[];" + ['pbkdf2.gs', 'Code.gs'].map(f => fs.readFileSync(path.join(__dirname, '../api', f), 'utf8')).join('\n');
const api = new Function('Utilities', src + '; return {ymText_, dateText_, slipRow_, prelimRow_, newToken_, validTokenShape_, hash_, time_, passwordProblem_, normEmail_, randomBytes_};')(Utilities);
let ng = 0; const eq = (name, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) ng++; console.log((ok ? 'OK ' : 'NG ') + name, ok ? '' : JSON.stringify(a) + ' ≠ ' + JSON.stringify(b)); };
eq('ym 文字列', api.ymText_('2026-11'), '2026-11');
eq('ym 日付', api.ymText_(new Date(Date.UTC(2026, 10, 1, -9))), '2026-11');
eq('ym シリアル', api.ymText_(46327), '2026-11');
eq('支給日', api.dateText_('2026/12/25'), '2026-12-25');
const t = api.newToken_();
eq('トークンの形', api.validTokenShape_(t), true);
eq('不正なトークン', [api.validTokenShape_(t.toUpperCase()), api.validTokenShape_(t.slice(1)), api.validTokenShape_({})], [false, false, false]);
eq('ハッシュ既知値', api.hash_('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
const rb = api.randomBytes_(16); eq('ソルトは16バイト', [rb.length, rb.every(b => b >= 0 && b < 256)], [16, true]);
eq('ソルトは毎回違う', JSON.stringify(api.randomBytes_(16)) !== JSON.stringify(api.randomBytes_(16)), true);
const body = { payDate: '2026-12-25', gross: 1000, net: 900, dedTotal: 100, taxItems: [{ name: 'A', amount: 1000 }], nontaxItems: [], dedItems: [{ name: '所得税', amount: 100 }], work: [{ name: 'A', qty: 2, unit: '人' }] };
const ok = api.slipRow_(['T1', '2026-11', 1, '2026-12-25', JSON.stringify(body), 'abcdefghijk123', '']);
eq('明細の行', [ok.ym, ok.net, ok.pdf], ['2026-11', 900, 'https://drive.google.com/file/d/abcdefghijk123/view']);
eq('PDF ID が不正ならリンクなし', api.slipRow_(['T1', '2026-11', 1, '', JSON.stringify(body), 'javascript:alert(1)', '']).pdf, '');
eq('壊れた JSON は null', api.slipRow_(['T1', '2026-11', 1, '', '{bad', '', '']), null);
eq('金額が文字なら null', api.slipRow_(['T1', '2026-11', 1, '', JSON.stringify(Object.assign({}, body, { net: '900' })), '', '']), null);
eq('余計なキーは返さない', 'secret' in api.slipRow_(['T1', '2026-11', 1, '', JSON.stringify(Object.assign({}, body, { secret: 1 })), '', '']), false);
eq('速報', api.prelimRow_(['T1', '2026-12', JSON.stringify({ total: 5000, work: [], secret: 1 }), '2026-12-10 02:00:00']), { ym: '2026-12', at: '2026-12-10 02:00', total: 5000, checking: false, work: [] });
eq('メールの正規化', [api.normEmail_(' A@B.co '), api.normEmail_('a@b'), api.normEmail_('a b@c.d')], ['a@b.co', '', '']);
const P = (pw, mail) => api.passwordProblem_(pw, mail || 'taro.yamada@example.com') || 'OK';
eq('パスワード：短い', P('short1').indexOf('12文字') !== -1, true);
eq('パスワード：メールを含む', P('taro.yamada2026!!').indexOf('メール') !== -1, true);
eq('パスワード：同じ文字', P('aaaaaaaaaaaaaa').indexOf('くり返し') !== -1, true);
eq('パスワード：弱い', [P('123456789012'), P('Password12345')].every(x => x !== 'OK'), true);
eq('パスワード：文の組み合わせは OK', P('kumo-ringo-tokei'), 'OK');
eq('パスワード：日本語も OK', P('すきなことばをみっつならべる'), 'OK');
eq('パスワード：長すぎ', P('x'.repeat(129)).indexOf('128') !== -1, true);
console.log(ng ? `NG ${ng}件` : 'すべて OK'); process.exit(ng ? 1 : 0);
