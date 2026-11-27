// PBKDF2-HMAC-SHA256 の正しさ（公開のテストベクトル）と速さ
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const api = new Function(fs.readFileSync(path.join(__dirname, '../api/pbkdf2.gs'), 'utf8') + '; return {pbkdf2Sha256_, utf8Bytes_, bytesToHex_, safeEqualHex_, sha256Bytes_, wordsToBytes_};')();
let ng = 0; const eq = (n, a, b) => { const ok = a === b; if (!ok) ng++; console.log((ok ? 'OK ' : 'NG ') + n, ok ? '' : a + ' ≠ ' + b); };
const P = s => api.utf8Bytes_(s);
eq('SHA-256("abc")', api.bytesToHex_(api.wordsToBytes_(api.sha256Bytes_(P('abc')))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
eq('PBKDF2 c=1', api.bytesToHex_(api.pbkdf2Sha256_(P('password'), P('salt'), 1)), '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b');
eq('PBKDF2 c=2', api.bytesToHex_(api.pbkdf2Sha256_(P('password'), P('salt'), 2)), 'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43');
eq('PBKDF2 c=4096', api.bytesToHex_(api.pbkdf2Sha256_(P('password'), P('salt'), 4096)), 'c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a');
// 長い鍵・日本語・ランダムを Node の実装と比べる
for (let k = 0; k < 20; k++) {
  const pw = crypto.randomBytes(1 + (k * 7) % 100), salt = crypto.randomBytes(16), it = 1 + k * 13;
  eq(`ランダム比較 ${k}`, api.bytesToHex_(api.pbkdf2Sha256_(Array.from(pw), Array.from(salt), it)), crypto.pbkdf2Sync(pw, salt, it, 32, 'sha256').toString('hex'));
}
eq('日本語のパスワード', api.bytesToHex_(api.pbkdf2Sha256_(P('ぱすわーど日本語🔑'), P('塩'), 100)), crypto.pbkdf2Sync(Buffer.from('ぱすわーど日本語🔑'), Buffer.from('塩'), 100, 32, 'sha256').toString('hex'));
eq('比較：同じ', api.safeEqualHex_('ab12', 'ab12'), true);
eq('比較：違う', api.safeEqualHex_('ab12', 'ab13'), false);
eq('比較：長さ違い', api.safeEqualHex_('ab12', 'ab1'), false);
const t0 = Date.now(); api.pbkdf2Sha256_(P('correct horse'), Array.from(crypto.randomBytes(16)), 100000);
console.log(`速さ：10万回 ${Date.now() - t0}ms（Node）`);
console.log(ng ? `NG ${ng}件` : 'すべて OK'); process.exit(ng ? 1 : 0);
