/**
 * PBKDF2-HMAC-SHA256（純粋な JavaScript。Apps Script には PBKDF2 が無いため）
 * RFC 7914 / RFC 6070 系のテストベクトルで確認済み（tests/pbkdf2.test.js）。
 * 速さのため、HMAC の内側・外側の鍵の状態を先に計算し、1回あたり SHA-256 の圧縮2回で済ませる。
 */
const SHA256_K_ = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
const SHA256_IV_ = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/** 1ブロック（16語）を圧縮して state（8語）を更新 */
function sha256Block_(state, w16, W) {
  for (let i = 0; i < 16; i++) W[i] = w16[i] | 0;
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15], b = W[i - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  let a = state[0], b = state[1], c = state[2], d = state[3], e = state[4], f = state[5], g = state[6], h = state[7];
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + S1 + ((e & f) ^ (~e & g)) + SHA256_K_[i] + W[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  state[0] = (state[0] + a) | 0; state[1] = (state[1] + b) | 0; state[2] = (state[2] + c) | 0; state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0; state[5] = (state[5] + f) | 0; state[6] = (state[6] + g) | 0; state[7] = (state[7] + h) | 0;
}

/** バイト列（0〜255 の配列）全体の SHA-256 を、初期状態 iv・先行バイト数 prefixLen から計算 */
function sha256Bytes_(bytes, iv, prefixLen) {
  const state = (iv || SHA256_IV_).slice();
  const total = (prefixLen || 0) + bytes.length;
  const padded = bytes.slice();
  padded.push(0x80);
  while ((padded.length % 64) !== 56) padded.push(0);
  const bits = total * 8;
  for (let i = 7; i >= 0; i--) padded.push(i >= 4 ? Math.floor(bits / Math.pow(2, 8 * i)) & 0xff : (bits >>> (8 * i)) & 0xff);
  const W = new Array(64), w16 = new Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w16[i] = (padded[off + 4 * i] << 24) | (padded[off + 4 * i + 1] << 16) | (padded[off + 4 * i + 2] << 8) | padded[off + 4 * i + 3];
    sha256Block_(state, w16, W);
  }
  return state;
}

function wordsToBytes_(words) {
  const out = [];
  words.forEach(w => out.push((w >>> 24) & 0xff, (w >>> 16) & 0xff, (w >>> 8) & 0xff, w & 0xff));
  return out;
}

/** 文字列 → UTF-8 のバイト列 */
function utf8Bytes_(s) {
  const out = [];
  const str = unescape(encodeURIComponent(String(s)));
  for (let i = 0; i < str.length; i++) out.push(str.charCodeAt(i));
  return out;
}

/** PBKDF2-HMAC-SHA256（出力32バイト）。password・salt はバイト列 */
function pbkdf2Sha256_(password, salt, iterations) {
  let key = password.slice();
  if (key.length > 64) key = wordsToBytes_(sha256Bytes_(key));
  while (key.length < 64) key.push(0);
  const ipad = key.map(b => b ^ 0x36), opad = key.map(b => b ^ 0x5c);
  const W = new Array(64), w16 = new Array(16);
  const toWords = bytes => { const w = []; for (let i = 0; i < bytes.length; i += 4) w.push((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]); return w; };
  const innerState = SHA256_IV_.slice(); sha256Block_(innerState, toWords(ipad), W);
  const outerState = SHA256_IV_.slice(); sha256Block_(outerState, toWords(opad), W);
  // 1回目：U1 = HMAC(P, salt || INT(1))
  const u1In = sha256Bytes_(salt.concat([0, 0, 0, 1]), innerState, 64);
  let u = sha256Bytes_(wordsToBytes_(u1In), outerState, 64);
  const t = u.slice();
  // 2回目以降：32バイトの入力は1ブロック（パディング固定）なので、直接圧縮
  const block = new Array(16);
  for (let k = 1; k < iterations; k++) {
    for (let i = 0; i < 8; i++) block[i] = u[i];
    block[8] = 0x80000000; for (let i = 9; i < 15; i++) block[i] = 0; block[15] = (64 + 32) * 8;
    const s1 = innerState.slice(); sha256Block_(s1, block, W);
    for (let i = 0; i < 8; i++) block[i] = s1[i];
    const s2 = outerState.slice(); sha256Block_(s2, block, W);
    u = s2;
    for (let i = 0; i < 8; i++) t[i] ^= u[i];
  }
  return wordsToBytes_(t);
}

function bytesToHex_(bytes) {
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

function hexToBytes_(hex) {
  const out = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  return out;
}

/** 長さが同じ16進文字列の比較（途中で止めない） */
function safeEqualHex_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
