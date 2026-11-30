/*
 * テスト用の偽 API：講師の画面（../app.js）が呼ぶ fetch を、このページの中だけで答える。
 * 本番の API には送らない（このページの CSP は connect-src 'none' なので、もし送ろうとしてもブラウザが止める）
 */
(function () {
  'use strict';
  var TEST_MAIL = 'test01@example.com';
  var SESSION = new Array(65).join('a');
  window.PORTAL_API = 'https://example.invalid/mock';
  function reply(o) { return new Promise(function (res) { setTimeout(function () { res({ ok: true, json: function () { return Promise.resolve(o); } }); }, 250); }); }
  window.fetch = function (_url, opt) {
    var b = {}; try { b = JSON.parse(opt && opt.body || '{}'); } catch (e) { /* 空のまま */ }
    switch (b.action) {
      case 'login':
        if (String(b.email).trim().toLowerCase() === TEST_MAIL && String(b.password || '').length >= 12) return reply({ ok: true, code: 'OK', session: SESSION });
        return reply({ ok: false, code: 'BAD_LOGIN', message: 'メールアドレスかパスワードが違います。（テスト：' + TEST_MAIL + '、パスワードは12文字以上）' });
      case 'data': return reply(b.session === SESSION ? window.PAYROLL_DUMMY.teacherData(0) : { ok: false, relogin: true, message: 'もう一度ログインしてください。' });
      case 'requestSetup': return reply({ ok: true, code: 'LINK_SENT', message: '（テスト）本番では、ここで設定用のリンクがメールで届きます。テストでは送りません。' });
      case 'changePassword': return reply({ ok: true, code: 'OK', session: SESSION });
      case 'logout': return reply({ ok: true, code: 'OK' });
      default: return reply({ ok: false, message: 'テストでは使えない操作です。' });
    }
  };
})();
