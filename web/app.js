/* SSS 給与ポータル（画面）。データは API（Google Apps Script）から。外部のスクリプトは使わない */
(function () {
  'use strict';
  // 他のサイトの中（iframe）に埋め込まれたら何も表示しない（クリックジャッキング対策）
  if (window.top !== window.self) { document.body.textContent = ''; return; }

  var app = document.getElementById('app');
  var API = window.PORTAL_API;
  var session = '';            // ログインはこのタブのメモリだけ（閉じたらログアウト）
  var who = '';                // ログインしたメールアドレス（パスワード管理アプリの識別用。画面のメモリだけ）
  var epoch = 0;               // ログアウトなどで進める。古い応答は捨てる
  var busy = false;            // パスワード変更・ログアウトを同時に動かさない
  var DED_NOTE = { '所得税': '国に納める税金（毎月の概算）', '住民税': 'お住まいの市区町村に納める税金', '厚生年金': '将来の年金のための保険料', '健康保険': '病院にかかるときのための保険料', '雇用保険': '失業などに備える保険料' };
  var PW_MIN = 12;

  // ---- 小さな道具（文字は必ず textContent で入れる） ----
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function add(parent) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function yen(n) { return '¥' + Number(n || 0).toLocaleString('ja-JP'); }
  function ymLabel(ym) { var p = String(ym).split('-'); return p[0] + '年' + Number(p[1]) + '月'; }
  function mdLabel(d) { var p = String(d).split('-'); return p.length === 3 ? Number(p[1]) + '月' + Number(p[2]) + '日' : String(d); }
  function countable(w) { return w && w.unit !== '式'; }
  function qty(n) { return Number(n) % 1 === 0 ? String(Number(n)) : String(Math.round(Number(n) * 10) / 10); }
  function clear() { while (app.firstChild) app.removeChild(app.firstChild); }
  function normMail(s) { return String(s || '').trim().toLowerCase(); }
  function msgBox(text, kind) { return el('div', 'msg' + (kind ? ' ' + kind : ''), text); }
  function input(type, placeholder, auto, name) { var i = el('input'); i.type = type; i.placeholder = placeholder || ''; if (auto) i.autocomplete = auto; if (name) { i.name = name; i.id = name; } i.setAttribute('aria-label', placeholder || ''); return i; }
  /** 入力欄をフォームにまとめる（パスワード管理アプリが保存できるように）。送信は JS で行い、ページは移動しない */
  function formOf(onSubmit) { var f = el('form'); f.noValidate = true; f.addEventListener('submit', function (e) { e.preventDefault(); onSubmit(); }); return f; }
  function setHeader(on) { ['logout', 'pwchange'].forEach(function (id) { document.getElementById(id).classList.toggle('hidden', !on); }); }

  /** API 呼び出し（text/plain の POST。応答は JSON）。通信の失敗は ok:false で返す。自動の再送はしない */
  function api(body, done0) {
    var my = epoch;
    var done = function (r) { if (my === epoch) done0(r); };   // 途中でログアウトなどがあれば、遅れて来た応答は使わない
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
    fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow',
                 credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { if (!r.ok) throw new Error('http'); return r.json(); })
      .then(function (j) { clearTimeout(timer); done(j && typeof j === 'object' ? j : { ok: false, message: '通信に失敗しました。' }); })
      .catch(function () { clearTimeout(timer); done({ ok: false, network: true, message: '通信に失敗しました。電波の良いところで、もう一度お試しください。' }); });
  }

  // ---- ログイン ----
  function loginForm(notice, kind) {
    clear(); setHeader(false); session = '';
    var card = el('div', 'card');
    var mail = input('email', 'メールアドレス', 'username', 'email');
    var pw = input('password', 'パスワード', 'current-password', 'password');
    var btn = el('button', 'btn', 'ログイン'); btn.type = 'submit';
    var msg = el('div');
    var form = formOf(function () {
      if (btn.disabled) return;
      btn.disabled = true; msg.textContent = '';
      api({ action: 'login', email: mail.value, password: pw.value }, function (r) {
        btn.disabled = false;
        if (!r.ok) { pw.value = ''; msg.appendChild(msgBox(r.message, 'err')); return; }
        session = r.session; who = normMail(mail.value); load();
      });
    });
    var first = el('button', 'linkbtn', '初めての方・パスワードを忘れた方はこちら'); first.type = 'button';
    first.onclick = function () { requestForm(); };
    add(card, el('h2', null, 'ログイン'));
    if (notice) card.appendChild(msgBox(notice, kind));
    add(card, add(form, mail, pw, btn), msg, first);
    add(app, card);
  }

  function requestForm() {
    clear(); setHeader(false);
    var card = el('div', 'card');
    var mail = input('email', 'メールアドレス', 'email', 'email');
    var btn = el('button', 'btn', '設定用のリンクを送る'); btn.type = 'button';
    var msg = el('div');
    btn.onclick = function () {
      btn.disabled = true; msg.textContent = '';
      api({ action: 'requestSetup', email: mail.value }, function (r) { btn.disabled = false; msg.appendChild(msgBox(r.message, r.ok ? 'ok' : 'err')); });
    };
    var back = el('button', 'linkbtn', 'ログイン画面に戻る'); back.type = 'button'; back.onclick = function () { loginForm(''); };
    add(card, el('h2', null, 'パスワードを設定する'), el('p', 'note', '事務局に登録しているメールアドレスを入れてください。パスワード設定用のリンクをお送りします（30分間有効）。'), mail, btn, msg, back);
    add(app, card);
  }

  function newPasswordFields() {
    var p1 = input('password', '新しいパスワード（' + PW_MIN + '文字以上）', 'new-password', 'new-password');
    var p2 = input('password', 'もう一度', 'new-password', 'new-password-again');
    var hint = el('div', 'hint', PW_MIN + '文字以上。長めの文や単語の組み合わせがおすすめです（例：好きな言葉を3つつなげる）。パスワード管理アプリも使えます。');
    return { p1: p1, p2: p2, hint: hint, check: function () { if (p1.value.length < PW_MIN) return 'パスワードは' + PW_MIN + '文字以上にしてください。'; if (p1.value !== p2.value) return '2回の入力が一致しません。'; return ''; } };
  }

  function setupStep(token) {
    clear(); setHeader(false);
    var card = el('div', 'card');
    var f = newPasswordFields();
    var btn = el('button', 'btn', '設定する'); btn.type = 'submit';
    var msg = el('div');
    var form = formOf(function () {
      if (btn.disabled) return;
      msg.textContent = '';
      var bad = f.check(); if (bad) { msg.appendChild(msgBox(bad, 'err')); return; }
      btn.disabled = true;
      api({ action: 'setPassword', token: token, password: f.p1.value }, function (r) {
        btn.disabled = false;
        if (!r.ok) {
          if (r.code === 'BAD_LINK') { token = ''; return loginForm(r.message, 'err'); }
          if (r.network) return loginForm('通信が途切れました。設定できている場合があります。新しいパスワードでログインしてみて、だめなら設定をやり直してください。', 'err');
          msg.appendChild(msgBox(r.message, 'err')); return;
        }
        token = ''; session = r.session; load('パスワードを設定しました。');
      });
    });
    add(card, el('h2', null, '新しいパスワード'), add(form, f.p1, f.p2, f.hint, btn), msg);
    add(app, card);
  }

  function changeForm() {
    clear();
    var card = el('div', 'card');
    var cur = input('password', '今のパスワード', 'current-password', 'current-password');
    var user = input('email', 'メールアドレス', 'username', 'username'); user.value = who; user.readOnly = true; user.className = 'hidden';
    var f = newPasswordFields();
    var btn = el('button', 'btn', '変更する'); btn.type = 'submit';
    var msg = el('div');
    var form = formOf(function () {
      if (btn.disabled || busy) return;
      msg.textContent = '';
      var bad = f.check(); if (bad) { msg.appendChild(msgBox(bad, 'err')); return; }
      btn.disabled = true; busy = true;
      api({ action: 'changePassword', session: session, current: cur.value, password: f.p1.value }, function (r) {
        btn.disabled = false; busy = false;
        if (!r.ok) {
          if (r.relogin) return loginForm(r.message, 'err');
          if (r.network) return loginForm('通信が途切れました。変更できている場合があります。新しいパスワードでログインしてみて、だめなら今のパスワードでログインしてください。', 'err');
          msg.appendChild(msgBox(r.message, 'err')); return;
        }
        session = r.session; load('パスワードを変更しました。ほかの端末のログインは終了しました。');
      });
    });
    var back = el('button', 'linkbtn', '明細に戻る'); back.type = 'button'; back.onclick = function () { load(); };
    add(card, el('h2', null, 'パスワード変更'), add(form, user, cur, f.p1, f.p2, f.hint, btn), msg, back);
    add(app, card);
  }

  function load(notice) {
    if (!session) return loginForm('');
    clear(); add(app, el('div', 'center', '読み込み中…'));
    api({ action: 'data', session: session }, function (r) {
      if (!r.ok) {
        if (r.relogin) { session = ''; return loginForm(r.message, 'err'); }
        clear(); setHeader(true);
        var retry = el('button', 'btn sub', 'もう一度読み込む'); retry.type = 'button'; retry.onclick = function () { load(notice); };
        return add(app, add(el('div', 'card'), msgBox(r.message, 'err'), retry));
      }
      setHeader(true);
      render(r, 0);
      if (notice) app.insertBefore(msgBox(notice, 'ok'), app.firstChild);
    });
  }

  document.getElementById('pwchange').onclick = function () { if (!busy) changeForm(); };
  document.getElementById('logout').onclick = function () {
    if (busy) return;
    busy = true; epoch++;                       // 進行中の読み込みの応答はもう使わない
    var s = session;
    setHeader(false); clear(); add(app, el('div', 'center', 'ログアウトしています…'));
    api({ action: 'logout', session: s }, function (r) {
      busy = false;
      if (!r.ok) { clear(); setHeader(true); add(app, add(el('div', 'card'), msgBox('ログアウトできませんでした。もう一度「ログアウト」を押してください。', 'err'))); return; }
      session = ''; who = ''; loginForm('ログアウトしました。', 'ok');
    });
  };

  // ---- 明細の画面 ----
  function render(d, idx) {
    clear();
    add(app, el('p', 'hello', d.name + ' さん、いつもありがとうございます。'));
    if (!d.slips.length) {
      add(app, add(el('div', 'card'), el('h2', null, '給与明細'), el('p', 'note', 'まだ確定した明細はありません。確定すると、ここに表示されます。')));
      if (d.prelim) add(app, prelimCard(d.prelim));
      return;
    }
    var s = d.slips[idx];
    // 月の切り替え
    var chips = el('div', 'chips');
    d.slips.forEach(function (x, i) { var c = el('button', 'chip' + (i === idx ? ' on' : ''), ymLabel(x.ym) + '分'); c.onclick = function () { render(d, i); }; chips.appendChild(c); });
    add(app, chips);

    // ① 今月のお給料
    var amount = el('div', 'amount'); add(amount, el('span', 'yen', '¥'), document.createTextNode(Number(s.net).toLocaleString('ja-JP')));
    add(app, add(el('div', 'card hero'), el('div', 'label', ymLabel(s.ym) + '分のお給料（お振込額）'), amount,
                 el('div', 'pay', mdLabel(s.payDate) + ' にお振込み'), el('div', 'thanks', '今月もお疲れさまでした。')));

    // ② 今月のがんばり
    var sw = (s.work || []).filter(countable);
    if (sw.length) {
      var works = el('div', 'works');
      sw.forEach(function (w) { var q = el('div', 'q', qty(w.qty)); q.appendChild(el('span', 'u', w.unit)); add(works, add(el('div', 'work'), el('div', 'n', w.name), q)); });
      add(app, add(el('div', 'card'), el('h2', null, ymLabel(s.ym) + 'のがんばり'), works));
    }

    // ③ 内訳
    var card = add(el('div', 'card'), el('h2', null, '内訳'));
    var max = Math.max.apply(null, s.taxItems.concat(s.nontaxItems).map(function (x) { return x.amount; }).concat([1]));
    function payRow(x) {
      var wrap = el('div');
      add(wrap, add(el('div', 'row'), el('span', null, x.name), el('span', 'v', yen(x.amount))));
      var b = el('div', 'bar'); b.style.width = Math.max(2, Math.round(x.amount / max * 100)) + '%'; wrap.appendChild(b);
      return wrap;
    }
    add(card, el('div', 'sec', '支給'));
    s.taxItems.forEach(function (x) { card.appendChild(payRow(x)); });
    s.nontaxItems.forEach(function (x) { card.appendChild(payRow(x)); });
    add(card, add(el('div', 'row total'), el('span', null, '支給 合計'), el('span', 'v', yen(s.gross))));
    add(card, el('div', 'sec', '控除（差し引かれるもの）'));
    s.dedItems.forEach(function (x) {
      add(card, add(el('div', 'row'), add(el('span'), el('span', null, x.name), DED_NOTE[x.name] ? el('div', 'note', DED_NOTE[x.name]) : null), el('span', 'v', yen(x.amount))));
    });
    add(card, add(el('div', 'row total'), el('span', null, '控除 合計'), el('span', 'v', yen(s.dedTotal))));
    add(card, add(el('div', 'row total'), el('span', 'net', 'お振込額'), el('span', 'v net', yen(s.net))));
    add(app, card);

    // ④ 今年の歩み（支給日の年ごと）
    var year = String(s.payDate).slice(0, 4);
    var ys = d.slips.filter(function (x) { return String(x.payDate).slice(0, 4) === year; }).slice().reverse();
    var sum = ys.reduce(function (a, x) { return a + Number(x.gross); }, 0);
    var top = Math.max.apply(null, ys.map(function (x) { return x.gross; }).concat([1]));
    var bars = el('div', 'years'), labs = el('div', 'ylab');
    ys.forEach(function (x) { var b = el('div', 'ybar' + (x.ym === s.ym ? ' on' : '')); b.style.height = Math.max(4, Math.round(x.gross / top * 100)) + '%'; b.title = ymLabel(x.ym) + ' ' + yen(x.gross); bars.appendChild(b); labs.appendChild(el('span', null, Number(String(x.ym).slice(5)) + '月')); });
    var totals = {};
    d.slips.forEach(function (x) { (x.work || []).filter(countable).forEach(function (w) { var k = w.name + '|' + w.unit; totals[k] = totals[k] || { name: w.name, unit: w.unit, qty: 0 }; totals[k].qty += Number(w.qty); }); });
    var tl = el('div');
    Object.keys(totals).forEach(function (k) { var t = totals[k]; add(tl, add(el('div', 'row'), el('span', null, t.name), el('span', 'v', qty(t.qty) + t.unit))); });
    add(app, add(el('div', 'card'), el('h2', null, year + '年の歩み'), el('div', 'note', year + '年にお支払いした支給額の合計'), el('div', 'big', yen(sum)), bars, labs,
                 Object.keys(totals).length ? el('div', 'sec', 'これまでの通算（ポータルで見られる月の合計）') : null, tl));

    // ⑤ 速報
    if (d.prelim) add(app, prelimCard(d.prelim));

    // ⑥ PDF
    if (s.pdf) { var a = el('a', 'btn sub', '明細PDFを開く（' + ymLabel(s.ym) + '分）'); a.href = s.pdf; a.target = '_blank'; a.rel = 'noopener noreferrer'; add(app, add(el('div', 'card'), a, el('p', 'note', 'PDF はご本人の Google アカウントでログインすると開けます。'))); }
  }

  function prelimCard(p) {
    var c = add(el('div', 'card pre'), el('h2', null, ymLabel(p.ym) + ' ここまで（速報）'), el('div', 'big', yen(p.total)),
                el('div', 'note', '税・社会保険を引く前の見込みです（' + p.at + ' 時点）。確定額は翌月の明細でお知らせします。'));
    if (p.checking) add(c, el('div', 'note', '※ 一部の明細を確認中です。'));
    var pw = (p.work || []).filter(countable); if (pw.length) { var w = el('div', 'works'); w.style.marginTop = '10px'; pw.forEach(function (x) { var q = el('div', 'q', qty(x.qty)); q.appendChild(el('span', 'u', x.unit)); add(w, add(el('div', 'work'), el('div', 'n', x.name), q)); }); c.appendChild(w); }
    return c;
  }
  // ---- はじまり：URL の #t= を読み、すぐ URL から消す ----
  var h = String(location.hash || '');
  var m = h.match(/^#t=([0-9a-f]{64})$/);
  if (h) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* 下で確認 */ }
    if (location.hash) { add(app, msgBox('このブラウザではリンクを安全に開けませんでした。別のブラウザ（Safari・Chrome）で開き直してください。', 'err')); return; }
  }
  if (!API || /REPLACE_WITH/.test(API)) { add(app, msgBox('設定（config.js）が未完了です。', 'err')); return; }
  if (m) setupStep(m[1]); else loginForm('');
})();
