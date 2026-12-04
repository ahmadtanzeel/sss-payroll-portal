const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const source = readFileSync(join(__dirname, '../api/Code.gs'), 'utf8');
const mail = 'teacher.one@example.com';
const password = 'river-cloud-pencil';
const id = 'X9001';

function fixture() {
  const now = Date.UTC(2026, 11, 4);
  const clock = { now };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
  }
  const digest = value => createHash('sha256').update(String(value)).digest();
  const hex = bytes => Buffer.from(bytes).toString('hex');
  const properties = { PAYROLL_MASTER_ID: 'fake-master-book-identifier', PORTAL_BLOCKED_EMAILS: 'shared.box@example.com', ADMIN_EMAILS: 'operator@example.com' };
  const admins = ['operator@example.com'];
  const calls = { master: 0, quota: 0, mail: [], lock: true, queueFailure: false, mailFailure: false, reads: 0, writes: 0, iterations: 0 };
  const cache = new Map();
  function sheet(rows) {
    return {
      rows, getLastRow: () => rows.length, getLastColumn: () => rows[0].length,
      getDataRange: () => ({ getValues: () => { calls.reads++; return rows.map(r => r.slice()); } }),
      appendRow: row => { calls.writes++; rows.push(row.slice()); },
      getRange(r, c, n = 1, w = 1) {
        const put = values => { calls.writes++; values.forEach((value, i) => {
          rows[r - 1 + i] ||= [];
          value.forEach((v, j) => { rows[r - 1 + i][c - 1 + j] = v; });
        }); };
        return {
          getValues: () => Array.from({ length: n }, (_, i) => (rows[r - 1 + i] || []).slice(c - 1, c - 1 + w)),
          setValues: put, setValue: v => put([[v]]),
          clearContent: () => { rows.splice(r - 1, n); }
        };
      },
      deleteRow: r => rows.splice(r - 1, 1)
    };
  }
  const books = {};
  let master;
  const spreadsheet = {
    openById(key) {
      if (key === properties.PAYROLL_MASTER_ID) {
        calls.master++;
        return { getSheetByName: () => master };
      }
      if (key !== 'fake-portal-book-identifier') throw Error('unknown fixture book');
      return { getSheetByName: name => books[name] };
    },
    flush() {}
  };
  const api = new Function('Date', 'SpreadsheetApp', 'PropertiesService', 'CacheService', 'LockService',
    'Utilities', 'MailApp', 'ContentService', 'console', 'Session', 'calls', 'ADMIN_EMAILS', `
    const DATA_ID = 'fake-portal-book-identifier';
    function utf8Bytes_(s) { return s; }
    function bytesToHex_(s) { return Array.from(s, b => b.toString(16).padStart(2, '0')).join(''); }
    function hexToBytes_(s) { return s.match(/../g).map(b => parseInt(b, 16)); }
    function pbkdf2Sha256_(pw, salt, iter) { calls.iterations += iter; return Utilities.computeDigest(0, [pw, salt, iter].join(':')); }
    function safeEqualHex_(a, b) { return a === b; }
    ${source}
    return {P_HEAD, doPost, sendSetupLinks, revokeAllSetupLinks, GLOBAL_LINK_REQUESTS_PER_10MIN};
  `)(FakeDate, spreadsheet, { getScriptProperties: () => ({ getProperty: key => properties[key] }) },
    { getScriptCache: () => ({ get: k => cache.get(k), put: (k, v) => cache.set(k, v) }) },
    { getScriptLock: () => ({ tryLock: () => calls.lock, releaseLock() {} }) },
    { getUuid: randomUUID, computeDigest: (_, v) => [...digest(v)], DigestAlgorithm: {}, Charset: {} },
    { getRemainingDailyQuota: () => { calls.quota++; return 100; },
      sendEmail: message => {
        calls.mail.push(message);
        if (calls.mailFailure) throw Error('mock mail failure');
      } },
    { MimeType: { JSON: 'json' }, createTextOutput: body => ({ setMimeType: () => body }) },
    { error() {} }, { getActiveUser: () => ({ getEmail: () => calls.operator || 'operator@example.com' }) }, calls, admins);
  for (const [name, header] of Object.entries(api.P_HEAD)) books[name] = sheet([header]);
  books['設定'].appendRow(['ポータルURL', 'https://example.com/portal']);
  books['設定'].appendRow(['拒否アドレス', 'team.box@example.com, backup.box@example.com']);
  master = sheet([['講師ID', '表示名', 'メールアドレス', '雇用区分', 'ステータス', '在籍開始', '在籍終了', 'ステータス変更日時']]);
  const addUser = (email, status = '在籍', userId = id) => {
    master.appendRow([userId, '架空', email, '', status]);
    books['利用者'].appendRow([userId, '架空', email, '有効', 1]);
    books['資格情報の世代'].appendRow([userId, 1, new Date(clock.now), '初回同期']);
  };
  const appendQueue = books['リンク受付'].appendRow;
  books['リンク受付'].appendRow = row => {
    if (calls.queueFailure) throw Error('mock queue failure');
    appendQueue(row);
  };
  const post = (action, args) => JSON.parse(api.doPost({ postData: { contents: JSON.stringify({ action, ...args }) } }));
  const request = email => post('requestSetup', { email });
  const send = email => { request(email); api.sendSetupLinks(); };
  const latestLink = () => calls.mail.at(-1).body.match(/#t=([0-9a-f]+)/)[1];
  const setPassword = token => post('setPassword', { token, password });
  const login = (email = mail) => post('login', { email, password });
  return { api, books, master, properties, admins, calls, clock, addUser, request, send, latestLink, setPassword, login, post,
    digest: v => hex(digest(v)) };
}

test('受付の応答は宛先の状態、送信枠、受付障害によらない', () => {
  const f = fixture();
  f.addUser(mail);
  f.addUser('former@example.com', '退職', 'X9002');
  const expected = f.request('  TEACHER.ONE@example.com  ');
  assert.equal(expected.code, 'LINK_SENT');
  for (const addr of ['absent@example.com', 'former@example.com', 'shared.box@example.com']) {
    assert.deepEqual(f.request(addr), expected);
  }
  assert.equal(f.calls.quota + f.calls.mail.length, 0);
  assert.equal(f.books['リンク受付'].rows[1][1], f.digest(mail));
  f.calls.lock = false;
  assert.deepEqual(f.request(mail), expected);
  f.calls.lock = true;
  f.calls.queueFailure = true;
  assert.deepEqual(f.request(mail), expected);
  for (let i = 0; i < 42; i++) assert.deepEqual(f.request(mail), expected);
  f.api.sendSetupLinks();
  assert.deepEqual(f.calls.mail.map(m => m.to), [mail]);
});

test('同期済みの在籍行との完全一致だけに配送し、設定にはメールのリンクが必要', () => {
  const f = fixture();
  f.addUser(mail);
  f.books['利用者'].appendRow(['X9002', '架空', 'portal.only@example.com', '有効', 1]);
  for (const addr of ['portal.only@example.com', 'teacherone@example.com', 'teacher.one+alias@example.com']) {
    f.send(addr);
    assert.equal(f.login(addr).code, 'BAD_LOGIN');
  }
  assert.equal(f.calls.mail.length, 0);
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('changePassword', { password }).code, 'ERROR');
  f.send(mail);
  const token = f.latestLink();
  assert.equal(f.books['認証'].rows[1][1], f.digest(token));
  assert.equal(f.setPassword(token).code, 'OK');
  assert.equal(f.setPassword(token).code, 'BAD_LINK');
  assert.equal(f.login().code, 'OK');
});

test('設定タブ・管理者プロパティ・追加の拒否リストはドット、プラス、大文字、空白を正規化する', () => {
  for (const addr of ['team.box@example.com', 'backup.box@example.com', 'operator@example.com', 'shared.box@example.com']) {
    const f = fixture();
    const [local, domain] = addr.split('@');
    const alias = local[0] + '.' + local.slice(1) + '+tag@' + domain;
    f.addUser(' ' + alias.toUpperCase() + ' ');
    f.send(alias);
    assert.equal(f.calls.mail.length, 0);
    assert.equal(f.login(alias).code, 'BAD_LOGIN');
  }
});

test('マスタの正規化重複が同期前でも発行・利用・ログインを拒否する', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const first = f.latestLink();
  const session = f.setPassword(first).session;
  f.clock.now += 60000;
  f.send(mail);
  const second = f.latestLink();
  f.master.appendRow(['X9002', '架空', 'TeacherOne+duplicate@example.com', '', '退職']);
  f.clock.now += 60000;
  f.send(mail);
  assert.equal(f.calls.mail.length, 2);
  assert.equal(f.setPassword(second).code, 'BAD_LINK');
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
});

test('退職、在籍の表記違い、マスタのメール変更、設定不備で即時に拒否する', () => {
  for (const change of [
    f => { f.master.rows[1][4] = '退職'; },
    f => { f.master.rows[1][4] = '在 籍'; },
    f => { f.master.rows[1][2] = 'new@example.com'; },
    f => { delete f.properties.PAYROLL_MASTER_ID; }
  ]) {
    const f = fixture();
    f.addUser(mail);
    f.send(mail);
    const session = f.setPassword(f.latestLink()).session;
    assert.equal(f.post('data', { session }).code, 'OK');
    f.clock.now += 60000;
    f.send(mail);
    const token = f.latestLink();
    f.request(mail);
    change(f);
    f.clock.now += 60000;
    f.api.sendSetupLinks();
    assert.equal(f.calls.mail.length, 2);
    assert.equal(f.setPassword(token).code, 'BAD_LINK');
    assert.equal(f.post('data', { session }).code, 'RELOGIN');
    assert.equal(f.login().code, 'BAD_LOGIN');
  }
});

test('リンクの有効期限と受付の期限を強制する', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const token = f.latestLink();
  f.clock.now += 30 * 60000;
  assert.equal(f.setPassword(token).code, 'BAD_LINK');
  f.request(mail);
  f.clock.now += 5 * 60000;
  f.api.sendSetupLinks();
  assert.equal(f.calls.mail.length, 1);
});

test('60秒クールダウンと移動1時間3件を宛先単位で強制し、再実行と配送失敗も数える', () => {
  const f = fixture();
  f.addUser(mail);
  f.calls.mailFailure = true;
  f.send(mail);
  f.calls.mailFailure = false;
  f.send(mail);
  f.api.sendSetupLinks();
  assert.equal(f.calls.mail.length, 1);
  f.clock.now += 59999;
  f.send(mail);
  assert.equal(f.calls.mail.length, 1);
  f.clock.now++;
  f.send(mail);
  f.clock.now += 60000;
  f.master.rows[1][2] = 'teacherone+new@example.com';
  f.books['利用者'].rows[1][2] = f.master.rows[1][2];
  f.send(f.master.rows[1][2]);
  f.clock.now += 60000;
  f.send(f.master.rows[1][2]);
  assert.equal(f.calls.mail.length, 3);
  f.clock.now += 3600000 - 180000;
  f.send(f.master.rows[1][2]);
  assert.equal(f.calls.mail.length, 4);
});

test('移行前の送信履歴も同一IDのクールダウンに含める', () => {
  const f = fixture();
  f.addUser(mail);
  f.books['送信'].appendRow([new Date(f.clock.now), id]);
  f.send(mail);
  assert.equal(f.calls.mail.length, 0);
  f.clock.now += 60000;
  f.send(mail);
  assert.equal(f.calls.mail.length, 1);
});

test('発行済みのパスワードとセッションも拒否リスト追加後は使えない', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  assert.equal(f.login().code, 'OK');
  f.properties.PORTAL_BLOCKED_EMAILS += ' TEACHERONE+blocked@example.com';
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
});


test('00_env.gs の管理者宛先とその別名も拒否する', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.admins.push('TEACHERONE+admin@example.com');
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
  f.clock.now += 60000;
  f.send(mail);
  assert.equal(f.calls.mail.length, 1);
});

test('拒否リストが空または無効なら受付、配送、ログイン、設定、セッションを共通応答で閉じる', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.clock.now += 60000;
  f.send(mail);
  const token = f.latestLink();
  const acknowledged = f.request(mail);
  f.books['設定'].rows[2][1] = ' , invalid';
  f.properties.PORTAL_BLOCKED_EMAILS = '';
  delete f.properties.ADMIN_EMAILS;
  assert.deepEqual(f.request(mail), acknowledged);
  assert.equal(f.books['リンク受付'].rows.length, 2);
  f.clock.now += 60000;
  f.api.sendSetupLinks();
  assert.equal(f.calls.mail.length, 2);
  assert.equal(f.setPassword(token).code, 'BAD_LINK');
  assert.deepEqual(f.login(), f.login('unknown@example.com'));
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
});

test('APIが観測した退職・削除・宛先変更は同期前に元に戻しても復活しない', () => {
  for (const [change, reason] of [
    [r => { r[1][4] = '退職'; }, '在籍終了'],
    [r => { r.pop(); }, '講師マスタから削除'],
    [r => { r[1][2] = 'changed@example.com'; }, '宛先変更']
  ]) {
    const f = fixture();
    f.addUser(mail);
    f.send(mail);
    const session = f.setPassword(f.latestLink()).session;
    f.clock.now += 60000;
    f.send(mail);
    const token = f.latestLink();
    const before = f.master.rows[1].slice();
    change(f.master.rows);
    assert.equal(f.login().code, 'BAD_LOGIN');
    const events = f.books['資格情報の世代'].rows;
    assert.deepEqual(events.at(-1).map((v, i) => i === 2 ? v.getTime() : v), [id, 2, f.clock.now, reason]);
    f.master.rows[1] = before;
    assert.equal(f.login().code, 'BAD_LOGIN');
    assert.equal(f.post('data', { session }).code, 'RELOGIN');
    assert.equal(f.setPassword(token).code, 'BAD_LINK');
    f.books['利用者'].rows[1][4] = 2; // 管理側の再同期
    assert.equal(f.login().code, 'BAD_LOGIN');
    f.clock.now += 60000;
    f.send(mail);
    assert.equal(f.setPassword(f.latestLink()).code, 'OK');
    assert.equal(f.login().code, 'OK');
  }
});

test('台帳が残る利用者行の削除・再追加では旧世代が拒否される', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  const user = f.books['利用者'].rows.pop();
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
  f.books['利用者'].appendRow(user);
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.books['資格情報の世代'].rows.at(-1)[3], '同期行削除');
});

test('設定リンクとセッションの発行日時が全セッション無効化以前なら拒否する', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.clock.now += 60000;
  f.send(mail);
  f.books['設定'].appendRow(['全セッション無効化', new Date(f.clock.now)]);
  assert.equal(f.setPassword(f.latestLink()).code, 'BAD_LINK');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
  f.clock.now += 60000;
  f.send(mail);
  assert.equal(f.setPassword(f.latestLink()).code, 'OK');
});

test('切替用の失効関数は管理者のみ実行でき、設定リンクと受付待ちだけを失効させる', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.clock.now += 60000;
  f.send(mail);
  const token = f.latestLink();
  f.request(mail);
  f.calls.operator = 'outsider@example.com';
  assert.throws(() => f.api.revokeAllSetupLinks(), /管理者/);
  f.calls.operator = '';
  assert.equal(f.api.revokeAllSetupLinks().count, 1);
  assert.equal(f.api.revokeAllSetupLinks().count, 0);
  f.api.sendSetupLinks();
  assert.equal(f.calls.mail.length, 2);
  assert.equal(f.setPassword(token).code, 'BAD_LINK');
  assert.equal(f.post('data', { session }).code, 'OK');
});

test('未登録、未設定、設定済みのログイン失敗は同じ読み書き回数と反復回数になる', () => {
  const f = fixture();
  f.addUser(mail);
  f.addUser('unset@example.com', '在籍', 'X9002');
  f.send(mail);
  f.setPassword(f.latestLink());
  const measure = email => {
    const { reads, writes, iterations } = f.calls;
    const response = f.post('login', { email, password: 'another-wrong-password' });
    return [response, f.calls.reads - reads, f.calls.writes - writes, f.calls.iterations - iterations];
  };
  const absent = measure('absent@example.com');
  assert.equal(absent[0].code, 'BAD_LOGIN');
  assert.deepEqual(measure('unset@example.com'), absent);
  assert.deepEqual(measure(mail), absent);
  assert.equal(f.books['パスワード'].rows[1][7], 1);
  for (let i = 0; i < 5; i++) assert.deepEqual(measure(mail), absent);
  assert.equal(f.books['パスワード'].rows[1][7], 5);
  f.clock.now += 60000;
  f.books['パスワード'].rows[1][3] = 10000;
  assert.deepEqual(measure(mail), absent);
});

test('旧送信履歴は設定リンクで照合できればIDをまたいで移行し、不明なら全宛先で数える', () => {
  const f = fixture();
  f.addUser(mail);
  f.addUser('second@example.com', '在籍', 'X9002');
  f.books['送信'].appendRow([new Date(f.clock.now), 'X9003']);
  f.books['認証'].appendRow(['setup', 'old', 'X9003', f.digest(mail), new Date(f.clock.now), '', '無効', '', 1, 'none']);
  f.send(mail);
  assert.equal(f.calls.mail.length, 0);
  assert.equal(f.books['送信'].rows[1][2], f.digest('teacherone@example.com'));
  f.send('second@example.com');
  assert.equal(f.calls.mail.length, 1);
  f.clock.now += 60000;
  f.books['送信'].appendRow([new Date(f.clock.now), 'X9999']);
  f.send('second@example.com');
  assert.equal(f.calls.mail.length, 1);
});

test('匿名の受付は宛先別の送信枠を消費しない', () => {
  const f = fixture();
  f.addUser(mail);
  for (let i = 0; i < f.api.GLOBAL_LINK_REQUESTS_PER_10MIN; i++) f.request('absent@example.com');
  f.api.sendSetupLinks();
  assert.equal(f.books['送信'].rows.length, 1);
  f.send(mail);
  assert.deepEqual(f.calls.mail.map(message => message.to), [mail]);
});

test('台帳のない講師、台帳を上回る同期行ともに拒否する', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.books['資格情報の世代'].rows.pop();
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
  f.books['資格情報の世代'].appendRow([id, 1, new Date(f.clock.now), '初回同期']);
  f.books['利用者'].rows[1][4] = 2;
  f.clock.now += 60000;
  f.send(mail);
  assert.equal(f.calls.mail.length, 1);
});

test('拒否アドレスが未設定なら管理者と追加拒否アドレスのプロパティがあっても認証を閉じる', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.clock.now += 60000;
  f.send(mail);
  const token = f.latestLink();
  f.request(mail);
  f.books['設定'].rows.splice(2, 1);
  assert.deepEqual(f.request(mail), f.request('unknown@example.com'));
  assert.equal(f.books['リンク受付'].rows.length, 2);
  f.clock.now += 60000;
  f.api.sendSetupLinks();
  assert.equal(f.calls.mail.length, 2);
  assert.equal(f.setPassword(token).code, 'BAD_LINK');
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
});

for (const [column, index] of [['在籍開始', 5], ['ステータス変更日時', 7]]) {
  test(column + '以降の資格情報だけを認める', () => {
    const f = fixture();
    f.addUser(mail);
    f.send(mail);
    const session = f.setPassword(f.latestLink()).session;
    f.clock.now += 60000;
    f.send(mail);
    const token = f.latestLink();
    f.master.rows[1][4] = '退職';
    f.clock.now += 60000;
    f.master.rows[1][index] = new Date(f.clock.now);
    f.master.rows[1][4] = '在籍';
    assert.equal(f.login().code, 'BAD_LOGIN');
    assert.equal(f.post('data', { session }).code, 'RELOGIN');
    assert.equal(f.setPassword(token).code, 'BAD_LINK');
    f.send(mail);
    assert.equal(f.setPassword(f.latestLink()).code, 'OK');
    assert.equal(f.login().code, 'OK');
    assert.equal(f.books['資格情報の世代'].rows.length, 2);
  });
}

test('在籍終了日時までは既存の資格情報と新しい設定リンクを使える', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  const end = f.clock.now + 5 * 60000;
  f.master.rows[1][6] = new Date(end);
  f.clock.now += 60000;
  assert.equal(f.login().code, 'OK');
  assert.equal(f.post('data', { session }).code, 'OK');
  f.send(mail);
  assert.equal(f.calls.mail.length, 2);
  assert.equal(f.setPassword(f.latestLink()).code, 'OK');
  const currentSession = f.login().session;
  assert.ok(currentSession);
  f.clock.now += 60000;
  f.send(mail);
  assert.equal(f.calls.mail.length, 3);
  const token = f.latestLink();
  f.clock.now = end;
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session: currentSession }).code, 'RELOGIN');
  assert.equal(f.setPassword(token).code, 'BAD_LINK');
  f.clock.now += 60000;
  f.send(mail);
  assert.equal(f.calls.mail.length, 3);
});

for (const [label, cutoff, valid] of [
  ['スラッシュ（分）', '2026/12/04 09:01', true],
  ['スラッシュ（秒）', '2026/12/04 09:01:00', true],
  ['ISO（UTC）', '2026-12-04T00:01:00Z', true],
  ['ISO（オフセット）', '2026-12-03T19:01:00-05:00', true],
  ['ISO（タイムゾーンなし）', '2026-12-04T09:01:00', true],
  ['不正な日時', '2026-11-31T09:01:00', false]
]) {
  test('全セッション無効化 ' + label, () => {
    const f = fixture();
    f.addUser(mail);
    f.send(mail);
    const session = f.setPassword(f.latestLink()).session;
    f.clock.now += 60000;
    f.send(mail);
    const token = f.latestLink();
    f.books['設定'].appendRow(['全セッション無効化', cutoff]);
    assert.equal(f.login().code, valid ? 'OK' : 'BAD_LOGIN');
    if (!valid) {
      assert.equal(f.books['認証'].rows.filter(row => row[0] === 'session').length, 1);
    }
    assert.equal(f.setPassword(token).code, 'BAD_LINK');
    assert.equal(f.post('data', { session }).code, 'RELOGIN');
    f.clock.now += 60000;
    f.send(mail);
    assert.equal(f.calls.mail.length, valid ? 3 : 2);
    if (valid) assert.equal(f.setPassword(f.latestLink()).code, 'OK');
  });
}

test('匿名の受付全体枠が埋まっても登録宛先に配送し、重複受付はまとめる', () => {
  const f = fixture();
  f.addUser(mail);
  const limit = f.api.GLOBAL_LINK_REQUESTS_PER_10MIN;
  const response = f.request('invalid email');
  for (let i = 0; i < limit + 1; i++) {
    assert.deepEqual(f.request(`unregistered${i}@example.com`), response);
  }
  const queue = f.books['リンク受付'].rows;
  assert.equal(queue.length, limit + 1);
  assert.deepEqual(f.request(mail), response);
  assert.deepEqual(f.request(mail), response);
  assert.equal(queue.length, limit + 2);
  f.api.sendSetupLinks();
  assert.deepEqual(f.calls.mail.map(message => message.to), [mail]);
});

test('在籍の前後空白を変更しても発行済みの資格情報と世代は有効なまま', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.clock.now += 60000;
  f.send(mail);
  const token = f.latestLink();
  f.master.rows[1][4] = '　在籍 ';
  assert.equal(f.login().code, 'OK');
  assert.equal(f.post('data', { session }).code, 'OK');
  assert.equal(f.setPassword(token).code, 'OK');
  assert.equal(f.books['資格情報の世代'].rows.length, 2);
});

test('在籍日付が空でも受付で観測した非在籍を台帳に記録して旧資格情報を失効する', () => {
  const f = fixture();
  f.addUser(mail);
  f.send(mail);
  const session = f.setPassword(f.latestLink()).session;
  f.clock.now += 60000;
  f.send(mail);
  const token = f.latestLink();
  f.master.rows[1][4] = ' 休止 ';
  f.request(mail);
  assert.equal(f.books['資格情報の世代'].rows.at(-1)[1], 2);
  f.master.rows[1][4] = '在籍';
  assert.equal(f.login().code, 'BAD_LOGIN');
  assert.equal(f.post('data', { session }).code, 'RELOGIN');
  assert.equal(f.setPassword(token).code, 'BAD_LINK');
});
