/**
 * 給与ポータル API（Google Apps Script の Web アプリ。画面は GitHub Pages）
 *  - 入口は doPost だけ。本文は JSON（Content-Type: text/plain で送られてくる）
 *  - ポータル用データと、認証時に講師マスタの認証用列を読む（マスタIDはスクリプトプロパティ）
 *  - パスワードは PBKDF2-HMAC-SHA256（講師ごとのソルト・反復回数を記録）。トークンは SHA-256 のハッシュだけを保存
 *  - 重い計算（PBKDF2）・メール送信はロックの外。状態の確認と書き込みは、ロックの中でまとめて行う（確認→書き込みの間に他の処理を挟まない）
 *  - 「資格情報の版」：パスワードを設定・変更するたびに作り直す使い捨てのID。セッションと設定リンクは発行時の版を持ち、違えば無効
 *
 * 00_env.gs（自動生成・非公開）に置くもの：
 *   const DATA_ID = '<ポータル用データのID>';
 *   const ADMIN_EMAILS = ['<管理者のメール>', ...];
 *   const CONTACT = '<問い合わせ先の表示>';
 */
const SETUP_LINK_MIN = 30;
const SESSION_DAYS = 14;
const PBKDF2_ITER = 100000;        // GAS での実測：30万回で約4秒のため10万回（約1.4秒）。保存値に回数を持ち、ログイン成功時に引き上げる
const PBKDF2_MIN = 10000, PBKDF2_MAX = 1000000;
const FAIL_FREE = 4;               // ここまでの失敗は待ち時間なし。以後 1・2・4・8・15分と段階的に待つ（待ち時間中は数えず、延長しない）
const PW_MIN = 12;
const PER_ADDRESS_LINKS_PER_HOUR = 3;
const LINK_COOLDOWN_MS = 60000;
const SETUP_QUEUE_TTL_MS = 5 * 60000;
const GLOBAL_LINK_REQUESTS_PER_10MIN = 40;
const GLOBAL_LOGINS_PER_10MIN = 150;
const MAIL_RESERVE = 50;
const LOG_KEEP_DAYS = 180;
const MAX_BODY = 4096;
const P_HEAD = {
  '利用者': ['講師ID', '表示名', 'メールアドレス', '有効', '世代', '更新日時'],
  '確定明細': ['講師ID', '対象月', '版', '支給日', '内容', 'PDFファイルID', '更新日時'],
  '速報': ['講師ID', '対象月', '内容', '集計時点'],
  '認証': ['種類', 'ハッシュ', '講師ID', 'メールのハッシュ', '発行', '期限', '状態', '最終利用', '世代', 'パスワードの版'],
  'パスワード': ['講師ID', 'ソルト', 'ハッシュ', '反復回数', '版', '世代', '設定日時', '失敗回数', 'ロック期限'],
  '送信': ['日時', '講師ID', '宛先のハッシュ'],
  '資格情報の世代': ['講師ID', '世代', '日時', '理由'],
  'リンク受付': ['日時', 'メールのハッシュ'],
  'ログ': ['日時', '講師ID', '操作'],
  '設定': ['項目', '値', '説明']
};
const R = (code, message, extra) => Object.assign({ ok: code === 'OK' || code === 'LINK_SENT', code: code, message: message || '' }, extra || {});
const MSG = {
  linkSent: 'ご登録のメールアドレスであれば、数分以内にパスワード設定用のリンクをお送りします。メールが届いたら30分以内にリンクを開いてください。届かない場合は数分待ってからもう一度お試しください。',
  badLink: 'リンクの期限が切れているか、すでに使われています。もう一度「パスワードを設定する」からやり直してください。',
  badLogin: 'メールアドレスかパスワードが違います。続けて間違えると、しばらくログインできなくなります。初めての方・お忘れの方は「パスワードを設定する」から。',
  relogin: 'ログインの期限が切れました。もう一度ログインしてください。',
  busy: '混み合っています。少し待ってからもう一度お試しください。',
  stop: '現在メンテナンス中です。しばらくしてからお試しください。',
  error: 'エラーが起きました。時間をおいてもう一度お試しください。'
};

// ======================= 入口 =======================

function doGet() {
  return json_({ ok: true, service: 'payroll-portal' });
}

function doPost(e) {
  try {
    const raw = e && e.postData ? String(e.postData.contents || '') : '';
    if (!raw || raw.length > MAX_BODY) return json_(R('ERROR', MSG.error));
    const req = JSON.parse(raw);
    const s = v => (typeof v === 'string' ? v : '');
    switch (req && req.action) {
      case 'requestSetup': return json_(requestSetup_(s(req.email)));
      case 'setPassword': return json_(setPassword_(s(req.token), s(req.password)));
      case 'login': return json_(login_(s(req.email), s(req.password)));
      case 'data': return json_(data_(s(req.session)));
      case 'logout': return json_(logout_(s(req.session)));
      default: return json_(R('ERROR', MSG.error));
    }
  } catch (_) {
    console.error('ポータルAPIの処理に失敗');
    return json_(R('ERROR', MSG.error));
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ======================= 各操作 =======================

/** 登録宛先は配送側の宛先別枠で制限し、それ以外の受付記録には全体枠を使う。 */
function requestSetup_(email) {
  const mail = normEmail_(email);
  try {
    withLock_(() => {
      const book = book_();
      if (!blockedEmails_(book).size || stopped_(book)) return;
      const queue = book.getSheetByName('リンク受付');
      const user = mail && findUserByEmail_(book, mail);
      const now = Date.now();
      if (!user) {
        if (countUpLocked_('links', 600, GLOBAL_LINK_REQUESTS_PER_10MIN)) queue.appendRow([new Date(now), '']);
        return;
      }
      const mailHash = hash_(user.email);
      const pending = queue.getDataRange().getValues().slice(1);
      if (!pending.some(r => r[1] === mailHash && time_(r[0]) > now - SETUP_QUEUE_TTL_MS)) {
        queue.appendRow([new Date(now), mailHash]);
      }
    });
  } catch (_) {
    console.error('設定リンクの受付に失敗');
  }
  return R('LINK_SENT', MSG.linkSent);
}

/** 設定リンクの送信トリガー。受付行をロック中に取り出し、次回の実行と重複させない。 */
function sendSetupLinks() {
  const pending = withLock_(() => {
    const sh = book_().getSheetByName('リンク受付');
    const count = sh.getLastRow() - 1;
    if (count <= 0) return [];
    const range = sh.getRange(2, 1, count, 2);
    const rows = range.getValues();
    range.clearContent();
    return rows;
  });
  if (!Array.isArray(pending)) return;
  for (const [queued, mailHash] of pending) {
    if (!mailHash || !(time_(queued) > Date.now() - SETUP_QUEUE_TTL_MS)) continue;
    try {
      const delivery = withLock_(() => reserveSetupLink_(mailHash, queued));
      if (delivery && delivery.link) deliverSetupLink_(delivery);
    } catch (_) {
      console.error('設定リンクの処理に失敗');
    }
  }
}

/** 送信枠を先に永続化し、同時実行や送信失敗時にも上限を守る。 */
function reserveSetupLink_(mailHash, queued) {
  const book = book_();
  if (stopped_(book) || time_(queued) <= cutoff_(book, '設定リンク一括失効') || cutoff_(book, '全セッション無効化') === Infinity) return null;
  const users = users_(book);
  const user = users.find(u => u.active && hash_(u.email) === mailHash);
  if (!user) return null;
  const now = Date.now();
  const sent = book.getSheetByName('送信');
  const addressHash = hash_(emailKey_(user.email));
  const recent = recentSetupSends_(book, sent, users, now, addressHash);
  if (recent.length >= PER_ADDRESS_LINKS_PER_HOUR ||
      recent.some(r => time_(r[0]) > now - LINK_COOLDOWN_MS) ||
      MailApp.getRemainingDailyQuota() <= MAIL_RESERVE) return null;
  const url = String(setting_(book, 'ポータルURL')).trim();
  if (!/^https:\/\/[\w.-]+(\/[\w.\/-]*)?$/.test(url)) return null;
  const version = credentialVersion_(book, user);
  const token = newToken_();
  sent.appendRow([new Date(now), user.id, addressHash]);
  book.getSheetByName('認証').appendRow(['setup', hash_(token), user.id, mailHash, new Date(now),
    new Date(now + SETUP_LINK_MIN * 60000), '有効', '', user.gen, version]);
  return { to: user.email, name: user.name, id: user.id, link: url.replace(/\/?$/, '/') + '#t=' + token };
}

/** 旧履歴は同時刻・同一IDの設定リンクで宛先を裏付けられるときだけ移行する。 */
function recentSetupSends_(book, sent, users, now, addressHash) {
  const rows = sent.getDataRange().getValues().slice(1);
  const auth = rows.some(r => !r[2] && time_(r[0]) > now - 3600000)
    ? book.getSheetByName('認証').getDataRange().getValues().slice(1) : [];
  const addresses = new Map(auth.length ? users.filter(u => emailKey_(u.email))
    .map(u => [hash_(u.email), hash_(emailKey_(u.email))]) : []);
  return rows.filter((r, i) => {
    const issued = time_(r[0]);
    if (!(issued > now - 3600000)) return false;
    let key = String(r[2] || '');
    if (!key) {
      const links = auth.filter(a => a[0] === 'setup' && String(a[2]) === String(r[1]) && time_(a[4]) === issued);
      if (links.length === 1) key = addresses.get(links[0][3]) || '';
      if (key) sent.getRange(i + 2, 3).setValue(key);
    }
    return !key || key === addressHash;  // 宛先が分からない履歴はすべての宛先枠で数える
  });
}

function deliverSetupLink_(delivery) {
  try {
    MailApp.sendEmail({
      to: delivery.to,
      subject: '【SSS Education】給与ポータルのパスワード設定',
      body: `${delivery.name} 様\n\n給与ポータルのパスワード設定用リンクです（30分間・1回だけ有効）。\n\n${delivery.link}\n\n` +
            'リンクを開き、新しいパスワードを決めて「設定する」を押してください。設定すると、そのままログインします。\n' +
            '心当たりがない場合は、このメールを削除してください（何も起きません）。\n\nSSS Education 事務局',
      name: 'SSS Education 事務局'
    });
    safeLog_(delivery.id, '設定リンク送信');
  } catch (e) { safeLog_(delivery.id, '設定リンク送信失敗'); }
}

/** 設定用リンク＋新しいパスワード → 保存してログイン */
function setPassword_(token, password) {
  if (!validTokenShape_(token)) return R('BAD_LINK', MSG.badLink);
  // 1) ルールの確認（リンクを使う前）。ルールに合わなければリンクはそのまま残る
  const pre = withLock_(() => {
    const book = book_();
    if (stopped_(book)) return R('STOP', MSG.stop);
    const link = setupLink_(book, token);
    if (!link) return R('BAD_LINK', MSG.badLink);
    const policy = passwordProblem_(password, link.user.email);
    if (policy) return R('POLICY', policy);
    return R('OK', '', { id: link.user.id });
  });
  if (!pre.ok) return pre;
  // 2) 重い計算はロックの外
  const salt = randomBytes_(16);
  const hashHex = bytesToHex_(pbkdf2Sha256_(utf8Bytes_(password), salt, PBKDF2_ITER));
  // 3) ロックの中で、リンク・停止・在籍・メール・世代・資格情報の版をもう一度確かめてから、保存→リンク消費→セッション
  return withLock_(() => {
    const book = book_();
    if (stopped_(book)) return R('STOP', MSG.stop);
    const link = setupLink_(book, token);
    if (!link || link.user.id !== pre.id) return R('BAD_LINK', MSG.badLink);
    const version = savePassword_(book, link.user, bytesToHex_(salt), hashHex);   // 先に保存（途中で止まっても、版が変わるのでリンクは再利用できない）
    book.getSheetByName('認証').getRange(link.row, 7, 1, 2).setValues([['使用済', new Date()]]);
    log_(book, link.user.id, 'パスワード設定');
    return R('OK', '', { session: newSession_(book, link.user, version) });
  });
}

/** 有効な設定リンク（期限・未使用・在籍・メール・世代・資格情報の版が一致）。無効なら null（期限切れ等は使えない状態にする） */
function setupLink_(book, token) {
  const sh = book.getSheetByName('認証');
  const values = sh.getDataRange().getValues();
  const h = hash_(token);
  const cuts = ['全セッション無効化', '設定リンク一括失効'].map(key => cutoff_(book, key));
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (r[0] !== 'setup' || r[1] !== h) continue;
    const user = findUserById_(book, String(r[2]));
    const curVersion = user ? credentialVersion_(book, user) : '';
    const issued = time_(r[4]);
    const ok = isFinite(issued) && !cuts.some(cut => issued <= cut) && r[6] === '有効' && time_(r[5]) > Date.now() && user && issued >= user.masterChanged && hash_(user.email) === r[3] && genOf_(r[8]) === user.gen && String(r[9]) === curVersion;
    if (!ok) { if (r[6] === '有効') sh.getRange(i + 1, 7, 1, 2).setValues([['無効', new Date()]]); return null; }
    return { row: i + 1, user: user };
  }
  return null;
}

/** メール＋パスワードでログイン */
function login_(email, password) {
  const mail = normEmail_(email);
  if (!mail || !password || password.length > 128) return R('BAD_LOGIN', MSG.badLogin);
  if (!countUp_('logins', 600, GLOBAL_LOGINS_PER_10MIN)) return R('BUSY', MSG.busy);
  const pre = withLock_(() => loginState_(mail));
  if (pre.code) return pre;
  const { user, pw } = pre;
  const usable = Boolean(user && pw && pw.gen === user.gen && pw.lockUntil <= Date.now());
  const dummySalt = randomBytes_(16);
  const iter = usable ? pw.iter : PBKDF2_ITER;
  const got = bytesToHex_(pbkdf2Sha256_(utf8Bytes_(password), usable ? hexToBytes_(pw.salt) : dummySalt, iter));
  // 現行より少ない反復回数の旧ハッシュも、ダミー計算で差を縮める。
  if (iter < PBKDF2_ITER) pbkdf2Sha256_(utf8Bytes_(password), dummySalt, PBKDF2_ITER - iter);
  const equal = safeEqualHex_(got, usable ? pw.hash : '0'.repeat(64));
  const match = usable && equal;
  let upgrade = null;
  if (match && iter < PBKDF2_ITER) {
    upgrade = { salt: bytesToHex_(dummySalt), hash: bytesToHex_(pbkdf2Sha256_(utf8Bytes_(password), dummySalt, PBKDF2_ITER)) };
  }
  return withLock_(() => {
    const current = loginState_(mail);
    if (current.code) return current;
    const { book, user: u, pw: cur } = current;
    const unchanged = usable && u && u.id === user.id && u.gen === user.gen &&
      cur && cur.version === pw.version && cur.gen === u.gen && cur.hash === pw.hash && cur.lockUntil <= Date.now();
    const sh = book.getSheetByName('パスワード');
    if (!unchanged || !match) {
      if (unchanged) recordFailure_(book, cur);
      else sh.getRange(2, 11, 1, 2).setValues([[0, '']]);  // K2:L2 はダミーの書き込み先
      log_(book, unchanged ? u.id : '', 'ログイン失敗');
      return R('BAD_LOGIN', MSG.badLogin);
    }
    if (cur.fails || cur.lockUntil) sh.getRange(cur.row, 8, 1, 2).setValues([[0, '']]);
    if (upgrade) sh.getRange(cur.row, 2, 1, 3).setValues([[upgrade.salt, upgrade.hash, PBKDF2_ITER]]);
    log_(book, u.id, 'ログイン');
    return R('OK', '', { session: newSession_(book, u, cur.version) });
  });
}

function loginState_(mail) {
  const book = book_();
  if (stopped_(book)) return R('STOP', MSG.stop);
  const user = cutoff_(book, '全セッション無効化') === Infinity ? null : findUserByEmail_(book, mail);
  const pw = passwordRow_(book, user ? user.id : '');
  return { book, user, pw: user && currentPassword_(pw, user) ? pw : null };
}

/** 失敗の記録：FAIL_FREE 回を超えたら 1・2・4・8・15分の待ち時間（ロックの中で呼ぶ） */
function recordFailure_(book, cur) {
  const fails = cur.fails + 1;
  const waitMin = fails > FAIL_FREE ? Math.min(15, Math.pow(2, fails - FAIL_FREE - 1)) : 0;
  book.getSheetByName('パスワード').getRange(cur.row, 8, 1, 2).setValues([[fails, waitMin ? new Date(Date.now() + waitMin * 60000) : '']]);
}

/** 自分の明細（セッションの講師IDの行だけ） */
function data_(session) {
  if (!validTokenShape_(session)) return R('RELOGIN', MSG.relogin, { relogin: true });
  return withLock_(() => {
    const book = book_();
    if (stopped_(book)) return R('STOP', MSG.stop);
    const me = sessionUser_(book, session);
    if (!me) return R('RELOGIN', MSG.relogin, { relogin: true });
    const slips = [];
    book.getSheetByName('確定明細').getDataRange().getValues().slice(1).forEach(r => {
      if (String(r[0]) !== me.id) return;
      const s = slipRow_(r);
      if (s) slips.push(s); else log_(book, me.id, '確定明細の行が読めない（' + ymText_(r[1]) + '）');
    });
    slips.sort((a, b) => (a.ym < b.ym ? 1 : -1));
    const confirmed = {};
    slips.forEach(s => { confirmed[s.ym] = true; });
    const pre = [];
    book.getSheetByName('速報').getDataRange().getValues().slice(1).forEach(r => {
      if (String(r[0]) !== me.id) return;
      const p = prelimRow_(r);
      if (p && !confirmed[p.ym]) pre.push(p);
    });
    pre.sort((a, b) => (a.ym < b.ym ? 1 : -1));
    log_(book, me.id, '閲覧');
    return R('OK', '', { name: me.name, slips: slips, prelim: pre[0] || null });
  });
}

function logout_(session) {
  if (!validTokenShape_(session)) return R('OK');
  return withLock_(() => {
    const book = book_();
    const sh = book.getSheetByName('認証');
    const values = sh.getDataRange().getValues();
    const h = hash_(session);
    for (let i = 1; i < values.length; i++) {
      if (values[i][0] === 'session' && values[i][1] === h) { sh.getRange(i + 1, 7).setValue('ログアウト'); log_(book, String(values[i][2]), 'ログアウト'); }
    }
    return R('OK');
  });
}

/** 毎晩の掃除（トリガー）。外から呼ばれても6時間に1回しか動かない */
function nightlyCleanup() {
  if (!countUp_('cleanup', 6 * 3600, 1)) return;
  withLock_(() => {
    const book = book_();
    const now = Date.now();
    deleteRowsWhere_(book.getSheetByName('認証'), r => { const t = time_(r[5]); return !isFinite(t) || t < now - 86400000 || (r[6] !== '有効' && time_(r[4]) < now - 86400000); });
    deleteRowsWhere_(book.getSheetByName('送信'), r => time_(r[0]) < now - 86400000);
    deleteRowsWhere_(book.getSheetByName('ログ'), r => time_(r[0]) < now - LOG_KEEP_DAYS * 86400000);
    return R('OK');
  });
}

/** 管理者用：既存の設定リンクと受付待ちを一括で失効させる。 */
function revokeAllSetupLinks() {
  adminOnly_();
  const result = withLock_(() => {
    const book = book_();
    setSetting_(book, '設定リンク一括失効', new Date());
    const queue = book.getSheetByName('リンク受付');
    const pending = queue.getLastRow() - 1;
    if (pending > 0) queue.getRange(2, 1, pending, 2).clearContent();
    const sh = book.getSheetByName('認証');
    const rows = sh.getDataRange().getValues().slice(1);
    const now = new Date();
    const states = rows.map(r => r[0] === 'setup' && r[6] === '有効' ? ['無効', now] : r.slice(6, 8));
    if (states.length) sh.getRange(2, 7, states.length, 2).setValues(states);
    return { count: rows.filter(r => r[0] === 'setup' && r[6] === '有効').length };
  });
  if (result.code === 'BUSY') throw new Error(MSG.busy);
  return result;
}

/** 管理者がエディタから1回実行：権限の許可・見出しの確認・毎晩の掃除トリガー・計算時間の測定 */
function setupCheck() {
  adminOnly_();
  CacheService.getScriptCache().remove('headers-ok-v3');
  const book = book_();
  masterUsers_();
  if (book.getSheetByName('パスワード').getMaxColumns() < 12) throw new Error('パスワードタブにはL列まで必要');
  if (!blockedEmails_(book).size) throw new Error('拒否アドレスが未設定');
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'sendSetupLinks')) {
    ScriptApp.newTrigger('sendSetupLinks').timeBased().everyMinutes(1).create();
  }
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'nightlyCleanup')) {
    ScriptApp.newTrigger('nightlyCleanup').timeBased().atHour(3).everyDays(1).inTimezone('Asia/Tokyo').create();
  }
  const times = [100000, 300000, 600000].map(n => { const t0 = Date.now(); pbkdf2Sha256_(utf8Bytes_('benchmark-password'), randomBytes_(16), n); return `${n / 10000}万回 ${Date.now() - t0}ms`; });
  Logger.log(`OK：${book.getName()}／送信の残り枠 ${MailApp.getRemainingDailyQuota()}／パスワード計算 ${times.join('・')}（今の設定 ${PBKDF2_ITER}回）`);
}

// ======================= 内部 =======================

function book_() {
  if (!/^[\w-]{20,}$/.test(DATA_ID)) throw new Error('DATA_ID が未設定');
  const book = SpreadsheetApp.openById(DATA_ID);
  const cache = CacheService.getScriptCache();
  if (cache.get('headers-ok-v3') === '1') return book;   // 見出しの確認は10分に1回（速さのため）
  Object.keys(P_HEAD).forEach(tab => {
    const sh = book.getSheetByName(tab);
    if (!sh) throw new Error('タブが無い：' + tab);
    const got = sh.getRange(1, 1, 1, P_HEAD[tab].length).getValues()[0].map(String);
    if (got.join('|') !== P_HEAD[tab].join('|')) throw new Error('見出しが違う：' + tab);
  });
  cache.put('headers-ok-v3', '1', 600);
  return book;
}

function setting_(book, key) {
  const row = book.getSheetByName('設定').getDataRange().getValues().filter(r => String(r[0]).trim() === key)[0];
  return row ? row[1] : '';
}

function setSetting_(book, key, value) {
  const sheet = book.getSheetByName('設定');
  const rows = sheet.getDataRange().getValues();
  const matches = rows.flatMap((r, i) => String(r[0]).trim() === key ? [i + 1] : []);
  if (!matches.length) sheet.appendRow([key, value, '管理関数で更新']);
  else matches.forEach(row => sheet.getRange(row, 2).setValue(value));
}

function stopped_(book) {
  return String(setting_(book, '停止')).trim() === 'はい';
}

function normEmail_(s) {
  const m = String(s || '').trim().toLowerCase();
  return m.length <= 200 &&
    /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(m) ? m : '';
}

/** 世代：1以上の整数だけ。それ以外は 0（＝無効） */
function genOf_(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 1 ? n : 0;
}

// エイリアスの同一視は拒否判定と送信枠に使う。本人確認と配送は登録された宛先を使う。
function emailKey_(email) {
  const mail = normEmail_(email);
  if (!mail) return '';
  const [local, domain] = mail.split('@');
  const base = local.split('+')[0].replace(/\./g, '');
  return base ? base + '@' + domain : '';
}

function masterUsers_() {
  const id = String(PropertiesService.getScriptProperties().getProperty('PAYROLL_MASTER_ID') || '').trim();
  if (!/^[\w-]{20,}$/.test(id) || id === DATA_ID) throw new Error('講師マスタの設定が不正');
  const sh = SpreadsheetApp.openById(id).getSheetByName('講師マスタ');
  if (!sh) throw new Error('講師マスタが見つからない');
  const [head, ...rows] = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), sh.getLastColumn()).getValues();
  if (head[0] !== '講師ID' || head[2] !== 'メールアドレス' || head[4] !== 'ステータス') {
    throw new Error('講師マスタの見出しが不正');
  }
  const dates = ['在籍開始', '状態変更日時', 'ステータス変更日時']
    .map(name => head.indexOf(name)).filter(i => i >= 0);
  const endCol = head.indexOf('在籍終了');
  const now = Date.now();
  return rows.filter(r => String(r[0]).trim()).map(r => ({
    id: String(r[0]).trim(), email: normEmail_(r[2]), status: String(r[4]).trim(),
    ended: time_(r[endCol]) <= now,
    changed: Math.max(-Infinity, ...dates.map(i => time_(r[i])).filter(Number.isFinite))
  }));
}

function blockedEmails_(book) {
  const props = PropertiesService.getScriptProperties();
  const keys = values => values.flatMap(value => String(value || '').split(/[\s,;]+/)).map(emailKey_).filter(Boolean);
  const configured = keys(book.getSheetByName('設定').getDataRange().getValues()
    .filter(r => String(r[0]).trim() === '拒否アドレス').map(r => r[1]));
  if (!configured.length) return new Set();
  const envAdmins = typeof ADMIN_EMAILS !== 'undefined' && Array.isArray(ADMIN_EMAILS) ? ADMIN_EMAILS : [];
  return new Set([...configured, ...keys([
    props.getProperty('PORTAL_BLOCKED_EMAILS'), props.getProperty('ADMIN_EMAILS'), ...envAdmins
  ])]);
}

// 非在籍を観測した世代は台帳に失効を残す。マスタが在籍へ戻っても旧世代は使えない。
function credentialFloors_(book, rows, master) {
  const sheet = book.getSheetByName('資格情報の世代');
  const floors = new Map();
  for (const [id, value, , reason] of sheet.getDataRange().getValues().slice(1)) {
    const gen = genOf_(value);
    if (gen >= (floors.get(String(id))?.gen || 1)) floors.set(String(id), { gen, reason });
  }
  const liveById = new Map(master.map(u => [u.id, u]));
  const rowIds = new Set(rows.map(u => u.id));
  const revoke = (id, gen, reason) => {
    if (!genOf_(gen + 1)) throw new Error('資格情報の世代を更新できません');
    sheet.appendRow([id, gen + 1, new Date(), reason]);
    floors.set(id, { gen: gen + 1, reason });
  };
  for (const u of rows) {
    if (!u.active || !u.gen || (floors.get(u.id)?.gen || 0) > u.gen) continue;
    const live = liveById.get(u.id);
    if (!live) revoke(u.id, u.gen, '講師マスタから削除');
    else if (live.status !== '在籍') revoke(u.id, u.gen, '在籍終了');
    else if (live.email !== u.email) revoke(u.id, u.gen, '宛先変更');
  }
  for (const [id, entry] of floors) {
    if (!rowIds.has(id) && !['同期行削除', '同期で削除'].includes(entry.reason)) revoke(id, entry.gen, '同期行削除');
  }
  return floors;
}

/** 同期行と現在のマスタが一致し、双方でID・正規化宛先が一意な場合だけ許可する。 */
function users_(book) {
  let master;
  try { master = masterUsers_(); }
  catch (_) { console.error('講師マスタの照合に失敗'); return []; }
  const blocked = blockedEmails_(book);
  const rows = book.getSheetByName('利用者').getDataRange().getValues().slice(1).filter(r => r[0])
    .map(r => ({ id: String(r[0]).trim(), name: String(r[1]).trim(), email: normEmail_(r[2]), active: r[3] === '有効', gen: genOf_(r[4]) }));
  const floors = credentialFloors_(book, rows, master);
  const count = new Map();
  for (const [scope, list] of [['master', master], ['portal', rows]]) {
    for (const u of list) {
      for (const key of [scope + ':i:' + u.id, scope + ':m:' + emailKey_(u.email)]) {
        count.set(key, (count.get(key) || 0) + 1);
      }
    }
  }
  const byId = new Map(master.map(u => [u.id, u]));
  return rows.map(u => {
    const key = emailKey_(u.email);
    const live = byId.get(u.id);
    const unique = ['master', 'portal'].every(scope =>
      count.get(scope + ':i:' + u.id) === 1 && count.get(scope + ':m:' + key) === 1);
    return Object.assign(u, { masterChanged: live?.changed, active: Boolean(blocked.size && u.active && u.gen && u.gen === floors.get(u.id)?.gen && key && !blocked.has(key) &&
      unique && live && live.status === '在籍' && !live.ended && live.email === u.email) });
  });
}

function findUserByEmail_(book, mail) {
  return users_(book).filter(u => u.email === mail && u.active)[0] || null;
}

function findUserById_(book, id) {
  return users_(book).filter(u => u.id === id && u.active)[0] || null;
}

/** パスワードの行。形が不正・同じIDが複数あるときは null（＝ログインできない。設定し直しで直る） */
function passwordRow_(book, id) {
  const values = book.getSheetByName('パスワード').getDataRange().getValues();
  const hits = [];
  for (let i = 1; i < values.length; i++) if (String(values[i][0]) === id) hits.push(i);
  if (hits.length !== 1) return null;
  const i = hits[0], r = values[i];
  const iter = Number(r[3]);
  if (!/^[0-9a-f]{32}$/.test(String(r[1])) || !/^[0-9a-f]{64}$/.test(String(r[2])) || !Number.isInteger(iter) || iter < PBKDF2_MIN || iter > PBKDF2_MAX) return null;
  if (!/^[0-9a-f]{16}$/.test(String(r[4])) || !genOf_(r[5])) return null;
  const lock = time_(r[8]);
  const fails = Number(r[7]);
  return { row: i + 1, salt: String(r[1]), hash: String(r[2]), iter: iter, version: String(r[4]), gen: genOf_(r[5]),
           created: time_(r[6]), fails: Number.isInteger(fails) && fails >= 0 ? fails : 0, lockUntil: isFinite(lock) ? lock : 0 };
}

function currentPassword_(pw, user) {
  return pw && pw.gen === user.gen && (user.masterChanged === -Infinity || pw.created >= user.masterChanged);
}

function credentialVersion_(book, user) {
  const pw = passwordRow_(book, user.id);
  return currentPassword_(pw, user) ? pw.version : 'none';
}

/** パスワードを保存し、新しい資格情報の版（使い捨てのID）を返す。同じIDの行が複数あれば1行にまとめる */
function savePassword_(book, user, saltHex, hashHex) {
  const sh = book.getSheetByName('パスワード');
  const values = sh.getDataRange().getValues();
  const rows = [];
  for (let i = 1; i < values.length; i++) if (String(values[i][0]) === user.id) rows.push(i + 1);
  const version = newToken_().slice(0, 16);
  const data = [[user.id, saltHex, hashHex, PBKDF2_ITER, version, user.gen, new Date(), 0, '']];
  if (rows.length) {
    sh.getRange(rows[0], 1, 1, 9).setValues(data);
    rows.slice(1).reverse().forEach(r => sh.deleteRow(r));
  } else sh.appendRow(data[0]);
  return version;
}

function newSession_(book, user, version) {
  const session = newToken_();
  book.getSheetByName('認証').appendRow(['session', hash_(session), user.id, hash_(user.email), new Date(), new Date(Date.now() + SESSION_DAYS * 86400000), '有効', new Date(), user.gen, version]);
  return session;
}

/** セッションの確認：有効・期限内・一括無効化より後・在籍・メール・世代・資格情報の版が一致 */
function sessionUser_(book, session) {
  const h = hash_(session);
  const sh = book.getSheetByName('認証');
  const rows = sh.getDataRange().getValues();
  const i = rows.findIndex(r => r[0] === 'session' && r[1] === h);
  if (i < 1 || rows.slice(i + 1).some(r => r[0] === 'session' && r[1] === h)) return null;
  const row = rows[i];
  if (row[6] !== '有効') return null;
  const exp = time_(row[5]), issued = time_(row[4]);
  if (!isFinite(exp) || exp <= Date.now() || !isFinite(issued)) return null;
  const cut = cutoff_(book, '全セッション無効化');
  if (issued <= cut) return null;
  const user = findUserById_(book, String(row[2]));
  if (!user || issued < user.masterChanged || hash_(user.email) !== row[3] || genOf_(row[8]) !== user.gen) {
    sh.getRange(i + 1, 7).setValue('無効');
    return null;
  }
  const pw = passwordRow_(book, user.id);
  if (!currentPassword_(pw, user) || pw.version !== String(row[9])) return null;
  return user;
}

/** パスワードのルール（問題があればその説明、なければ空） */
function passwordProblem_(pw, email) {
  if (typeof pw !== 'string' || pw.length < PW_MIN) return `パスワードは${PW_MIN}文字以上にしてください。`;
  if (pw.length > 128) return 'パスワードは128文字以内にしてください。';
  try { encodeURIComponent(pw); } catch (e) { return '使えない文字が含まれています。'; }   // 壊れた文字（孤立サロゲート）を先に断る
  const low = pw.toLowerCase();
  const local = String(email || '').split('@')[0].toLowerCase();
  if (low === String(email || '').toLowerCase() || (local.length >= 4 && low.indexOf(local) !== -1)) return 'メールアドレスを含まないパスワードにしてください。';
  if (/^(.)\1+$/.test(pw)) return '同じ文字のくり返しは使えません。';
  if (/^\d+$/.test(pw) && pw.length < 16) return '数字だけの短いパスワードは使えません。';
  if (/(password|passw0rd|qwerty|asdfgh|abcdef|123456|sss-?education|iloveyou|admin)/i.test(pw) && pw.length < 20) return 'もっと推測されにくいパスワードにしてください。';
  if (new Set(pw).size < 4) return 'もっと推測されにくいパスワードにしてください。';
  return '';
}

function slipRow_(r) {
  try {
    const b = JSON.parse(r[4]);
    const num = x => typeof x === 'number' && isFinite(x);
    const list = (a, keys) => Array.isArray(a) && a.every(x => x && typeof x.name === 'string' && keys.every(k => num(x[k])));
    if (![b.gross, b.net, b.dedTotal].every(num) || !list(b.taxItems, ['amount']) || !list(b.nontaxItems, ['amount']) || !list(b.dedItems, ['amount'])) return null;
    const work = list(b.work, ['qty']) ? b.work.map(w => ({ name: w.name, qty: w.qty, unit: String(w.unit || '') })) : [];
    const ym = ymText_(r[1]);
    if (!/^\d{4}-\d{2}$/.test(ym)) return null;
    const pdf = String(r[5] || '');
    return { ym: ym, payDate: dateText_(b.payDate || r[3]), gross: b.gross, net: b.net, dedTotal: b.dedTotal,
             taxItems: b.taxItems.map(x => ({ name: x.name, amount: x.amount })), nontaxItems: b.nontaxItems.map(x => ({ name: x.name, amount: x.amount })),
             dedItems: b.dedItems.map(x => ({ name: x.name, amount: x.amount })), work: work,
             pdf: /^[\w-]{10,}$/.test(pdf) ? 'https://drive.google.com/file/d/' + pdf + '/view' : '' };
  } catch (e) { return null; }
}

function prelimRow_(r) {
  try {
    const b = JSON.parse(r[2]);
    const ym = ymText_(r[1]);
    if (!/^\d{4}-\d{2}$/.test(ym) || typeof b.total !== 'number') return null;
    const work = Array.isArray(b.work) ? b.work.filter(w => w && typeof w.name === 'string' && typeof w.qty === 'number').map(w => ({ name: w.name, qty: w.qty, unit: String(w.unit || '') })) : [];
    return { ym: ym, at: String(r[3]).slice(0, 16), total: b.total, checking: !!b.checking, work: work };
  } catch (e) { return null; }
}

function cutoff_(book, key) {
  const value = setting_(book, key);
  if (value === '' || value == null) return -Infinity;
  const time = time_(value);
  return Number.isFinite(time) ? time : Infinity;
}

function time_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return v.getTime();
  if (typeof v !== 'string') return NaN;
  const match = v.trim().match(/^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i);
  if (!match) return NaN;
  const [, year, , month, day, hour = '00', minute = '00', second = '00', fraction = '', zone = '+09:00'] = match;
  const date = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  const midnight = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date || Number(hour) > 23) return NaN;
  return Date.parse(date + 'T' + hour + ':' + minute + ':' + second + fraction + zone);
}

function ymText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM');
  if (typeof v === 'number') return Utilities.formatDate(new Date(Math.round((v - 25569) * 86400000)), 'UTC', 'yyyy-MM');
  const m = String(v).match(/^(\d{4})[-\/](\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) : '';
}

function dateText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Tokyo', 'yyyy-MM-dd');
  const m = String(v).match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
}

/** 推測できないトークン（Google の安全な乱数による UUID を2つ連結、64文字の16進） */
function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
}

/** ランダムなバイト列（UUID の乱数部分から。版・種類の固定桁は除く） */
function randomBytes_(n) {
  let hex = '';
  while (hex.length < n * 2) hex += Utilities.getUuid().replace(/-/g, '').replace(/^(.{12}).(.{3}).(.*)$/, '$1$2$3');
  return hexToBytes_(hex.slice(0, n * 2));
}

function validTokenShape_(t) {
  return typeof t === 'string' && /^[0-9a-f]{64}$/.test(t);
}

function hash_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8)
    .map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

/** 固定の時間枠ごとの回数制限（負荷軽減用。キャッシュが消えたら数え直し）。時刻はロックを取ってから読む */
function countUp_(name, windowSec, limit) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return false;
  try { return countUpLocked_(name, windowSec, limit); }
  finally { lock.releaseLock(); }
}

function countUpLocked_(name, windowSec, limit) {
  const key = name + ':' + Math.floor(Date.now() / 1000 / windowSec);
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(key) || 0) + 1;
  if (n <= limit + 1) cache.put(key, String(n), windowSec + 60);
  return n <= limit;
}

function deleteRowsWhere_(sh, pred) {
  const values = sh.getDataRange().getValues();
  for (let i = values.length - 1; i >= 1; i--) if (values[i][0] !== '' && pred(values[i])) sh.deleteRow(i + 1);
}

function log_(book, id, action) {
  book.getSheetByName('ログ').appendRow([new Date(), id, action]);
}

function safeLog_(id, action) {
  try { log_(SpreadsheetApp.openById(DATA_ID), id, action); } catch (e) { /* ログの失敗は無視 */ }
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20 * 1000)) return R('BUSY', MSG.busy);
  try { return fn(); }
  finally {
    try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
  }
}

function adminOnly_() {
  const who = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!who || !Array.isArray(ADMIN_EMAILS) || ADMIN_EMAILS.map(x => String(x).toLowerCase()).indexOf(who) === -1) throw new Error('管理者だけが実行できます。');
}
