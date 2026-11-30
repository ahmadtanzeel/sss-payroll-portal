/*
 * 給与 管理者ダッシュボード（画面だけ。データは持たない）
 *  - 本番：管理コンソールの「給与明細」メニューから開くダイアログの中で動く（データは Apps Script の adminDashboardData）
 *  - テスト：GitHub Pages の web/test/admin.html で、架空データで動く
 *  - 文字はすべて textContent で入れる（HTML として解釈しない）。外部のスクリプトは使わない
 *  使い方：PayrollAdmin.mount(要素, function (ok, ng) { ...データを取得して ok(data) / ng('理由') })
 */
(function () {
  'use strict';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var STATUS = { '発行済': 'good', '未発行': 'warn', '速報': 'info', 'エラー': 'bad', '要確認': 'bad' };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; }
  function add(p) { for (var i = 1; i < arguments.length; i++) if (arguments[i]) p.appendChild(arguments[i]); return p; }
  function svg(tag, attrs) { var e = document.createElementNS(SVGNS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }
  function num(n) { return typeof n === 'number' && isFinite(n); }
  function yen(n) { return num(n) ? '¥' + n.toLocaleString('ja-JP') : '—'; }
  function man(n) { return n >= 10000 ? (Math.round(n / 1000) / 10).toLocaleString('ja-JP') + '万' : n.toLocaleString('ja-JP'); }
  function ymLabel(ym) { var p = String(ym).split('-'); return p[0] + '年' + Number(p[1]) + '月'; }
  function mLabel(ym) { return Number(String(ym).split('-')[1]) + '月'; }
  function sum(rows, k) { return rows.reduce(function (a, r) { return a + (num(r[k]) ? r[k] : 0); }, 0); }
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }

  function mount(root, provider) {
    clear(root);
    root.classList.add('pa');
    add(root, el('div', 'pa-loading', '読み込み中…（給与の元データを照合しているため、20秒ほどかかることがあります）'));
    provider(function (data) { try { render(root, data); } catch (e) { fail(root, '表示できませんでした：' + (e && e.message || e)); } },
             function (msg) { fail(root, msg || '読み込めませんでした。'); });
  }

  function fail(root, msg) { clear(root); add(root, el('div', 'pa-msg bad', msg)); }

  function render(root, data) {
    var months = (data && data.months || []).filter(function (m) { return m && /^\d{4}-\d{2}$/.test(m.ym) && Array.isArray(m.rows); });
    months.sort(function (a, b) { return a.ym < b.ym ? -1 : 1; });
    var st = { ym: months.length ? latestUseful(months) : '', type: '', q: '', sort: 'net', dir: -1 };
    var tip = el('div', 'pa-tip'); tip.hidden = true;

    function draw() {
      clear(root);
      // 見出し
      var head = add(el('div', 'pa-head'), add(el('div'), el('h1', null, '給与 管理者ダッシュボード'),
        el('div', 'pa-sub', (data.generatedAt ? data.generatedAt + ' 時点' : '') + (data.dummy ? '　※ すべて架空のデータです' : ''))));
      var badge = el('span', 'pa-env ' + (data.dummy ? 'dummy' : String(data.env).toLowerCase()), data.dummy ? 'テスト（架空データ）' : (data.env === 'PROD' ? '本番' : 'テスト環境'));
      var sel = el('select', 'pa-select'); sel.setAttribute('aria-label', '対象月');
      months.slice().reverse().forEach(function (m) { var o = el('option', null, ymLabel(m.ym) + '分（' + m.state + '）'); o.value = m.ym; if (m.ym === st.ym) o.selected = true; sel.appendChild(o); });
      sel.onchange = function () { st.ym = sel.value; draw(); };
      add(head, add(el('div', 'pa-headr'), badge, sel));
      add(root, head);
      if (!months.length) { add(root, el('div', 'pa-msg', '表示できる月がまだありません。')); return; }

      var m = months.filter(function (x) { return x.ym === st.ym; })[0];
      var paid = m.rows.filter(function (r) { return num(r.gross); });
      var issued = m.rows.filter(function (r) { return r.status === '発行済'; }).length;
      if (m.state !== '確定済') add(root, el('div', 'pa-msg info', ymLabel(m.ym) + '分はまだ確定していません（' + m.state + '）。金額は今の時点の見込みです。'));
      if (m.problems) add(root, el('div', 'pa-msg bad', '月全体の問題が ' + m.problems + ' 件あります。管理コンソールの「③ 月次の突合チェック」で確認してください。'));

      // ① 月次サマリー
      var cards = el('div', 'pa-cards');
      [['総支給額 合計', yen(sum(paid, 'gross')), '課税 ' + yen(sum(paid, 'taxable')) + '／非課税 ' + yen(sum(paid, 'nontax'))],
       ['差引支給額（振込総額）', yen(sum(paid, 'net')), m.payDate ? m.payDate.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$2月$3日') + ' 支給' : ''],
       ['控除 合計', yen(sum(paid, 'dedTotal')), '所得税 ' + yen(dedSum(paid, '所得税')) + '／住民税 ' + yen(dedSum(paid, '住民税'))],
       ['支給対象人数', paid.length + '名', '発行済 ' + issued + '名' + (m.rows.length > paid.length ? '・金額未確定 ' + (m.rows.length - paid.length) + '名' : '')]
      ].forEach(function (c) { add(cards, add(el('div', 'pa-card'), el('div', 'k', c[0]), el('div', 'v', c[1]), el('div', 's', c[2]))); });
      add(root, cards);

      // ② 推移（総支給額・稼働人数は別のグラフ。目盛りを2つ重ねない）
      var trend = months.map(function (x) { var p = x.rows.filter(function (r) { return num(r.gross); }); return { ym: x.ym, gross: sum(p, 'gross'), people: p.length, state: x.state }; });
      var g = el('div', 'pa-grid');
      add(g, chartCard('月別の総支給額', '7月〜最新月。確定前の月は薄い色', barChart(trend, 'gross', function (v) { return '¥' + man(v); }, st.ym, tip, function (x) { return ymLabel(x.ym) + '分　' + yen(x.gross) + (x.state !== '確定済' ? '（' + x.state + '）' : ''); })));
      add(g, chartCard('月別の稼働人数', '支給がある講師の数', barChart(trend, 'people', function (v) { return v + '名'; }, st.ym, tip, function (x) { return ymLabel(x.ym) + '分　' + x.people + '名'; })));
      add(g, chartCard('報酬項目別の構成（' + mLabel(m.ym) + '分）', '支給額に占める割合', composition(paid, tip)));
      add(root, g);

      // ③ 講師別一覧
      add(root, table(m));
      add(root, tip);
    }

    function dedSum(rows, name) { return rows.reduce(function (a, r) { return a + (r.dedItems || []).filter(function (d) { return d.name === name; }).reduce(function (b, d) { return b + d.amount; }, 0); }, 0); }

    function table(m) {
      var card = add(el('div', 'pa-panel'), el('h2', null, '講師別一覧（' + ymLabel(m.ym) + '分）'));
      var tools = el('div', 'pa-tools');
      var type = el('select', 'pa-select'); type.setAttribute('aria-label', '雇用区分');
      var types = {}; m.rows.forEach(function (r) { types[r.empType || '（未設定）'] = 1; });
      add(type, opt('', 'すべての雇用区分'));
      Object.keys(types).sort().forEach(function (t) { add(type, opt(t, t)); });
      type.value = st.type in types ? st.type : '';
      type.onchange = function () { st.type = type.value; fill(); };
      var q = el('input', 'pa-input'); q.type = 'search'; q.placeholder = '氏名・講師IDで検索'; q.value = st.q; q.setAttribute('aria-label', '氏名・講師IDで検索');
      q.oninput = function () { st.q = q.value; fill(); };
      var count = el('span', 'pa-count');
      add(card, add(tools, type, q, count));

      var wrap = el('div', 'pa-tablewrap');
      var t = el('table', 'pa-table');
      var cols = [['id', '講師ID'], ['name', '氏名'], ['empType', '雇用区分'], ['taxable', '課税計', 1], ['nontax', '非課税計', 1], ['dedTotal', '控除計', 1], ['net', '差引支給額', 1], ['status', '発行ステータス']];
      var tr = el('tr');
      cols.forEach(function (c) {
        var th = el('th', c[2] ? 'n' : null);
        if (c[2]) {
          var b = el('button', 'pa-sort', c[1] + (st.sort === c[0] ? (st.dir < 0 ? ' ▼' : ' ▲') : ''));
          b.type = 'button'; b.setAttribute('aria-label', c[1] + 'で並べ替え');
          b.onclick = function () { st.dir = st.sort === c[0] ? -st.dir : -1; st.sort = c[0]; draw(); };
          th.appendChild(b);
        } else th.textContent = c[1];
        tr.appendChild(th);
      });
      var tbody = el('tbody');
      add(t, add(el('thead'), tr), tbody);
      add(card, add(wrap, t));

      function fill() {
        clear(tbody);
        var key = st.q.trim().toLowerCase();
        var rows = m.rows.filter(function (r) {
          return (!st.type || (r.empType || '（未設定）') === st.type) && (!key || String(r.name).toLowerCase().indexOf(key) !== -1 || String(r.id).toLowerCase().indexOf(key) !== -1);
        });
        rows.sort(function (a, b) { var x = num(a[st.sort]) ? a[st.sort] : -Infinity, y = num(b[st.sort]) ? b[st.sort] : -Infinity; return x === y ? (a.id < b.id ? -1 : 1) : (x - y) * st.dir; });
        rows.forEach(function (r) {
          var row = el('tr', 'pa-row'); row.tabIndex = 0; row.setAttribute('role', 'button'); row.setAttribute('aria-label', r.name + 'の明細を開く');
          add(row, el('td', 'mono', r.id), el('td', null, r.name), el('td', null, r.empType || '—'),
              el('td', 'n', yen(r.taxable)), el('td', 'n', yen(r.nontax)), el('td', 'n', yen(r.dedTotal)), el('td', 'n b', yen(r.net)),
              add(el('td'), badge(r.status)));
          row.onclick = function () { detail(m, r); };
          row.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); detail(m, r); } };
          tbody.appendChild(row);
        });
        if (!rows.length) { var td = el('td', 'pa-empty', '該当する講師がいません。'); td.colSpan = cols.length; add(tbody, add(el('tr'), td)); }
        count.textContent = rows.length + '名を表示（合計 差引 ' + yen(sum(rows, 'net')) + '）';
      }
      fill();
      return card;
    }

    function detail(m, r) {
      var back = el('div', 'pa-modal');
      var box = el('div', 'pa-dialog'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', r.name + 'の明細');
      var close = el('button', 'pa-close', '閉じる'); close.type = 'button';
      function shut() { document.removeEventListener('keydown', esc); back.remove(); }
      function esc(e) { if (e.key === 'Escape') shut(); }
      close.onclick = shut; back.onclick = function (e) { if (e.target === back) shut(); };
      document.addEventListener('keydown', esc);
      add(box, add(el('div', 'pa-dhead'), add(el('div'), el('h2', null, r.name + '（' + r.id + '）'), el('div', 'pa-sub', ymLabel(m.ym) + '分・' + (r.empType || '雇用区分 未設定'))), close));
      add(box, add(el('div', 'pa-dstatus'), badge(r.status), r.note ? el('span', 'pa-note', r.note) : null));
      if (!num(r.gross)) add(box, el('div', 'pa-msg', '金額はまだ確定していません。'));
      else {
        var sec = function (title, list, total, label) {
          var d = add(el('div', 'pa-dsec'), el('h3', null, title));
          (list || []).forEach(function (x) { add(d, add(el('div', 'pa-line'), el('span', null, x.name), el('span', 'n', yen(x.amount)))); });
          if (!(list || []).length) add(d, el('div', 'pa-note', 'なし'));
          add(d, add(el('div', 'pa-line t'), el('span', null, label), el('span', 'n', yen(total))));
          return d;
        };
        var cols = el('div', 'pa-dcols');
        add(cols, sec('課税支給', r.taxItems, r.taxable, '課税 計'), sec('非課税支給', r.nontaxItems, r.nontax, '非課税 計'), sec('控除', r.dedItems, r.dedTotal, '控除 計'));
        add(box, cols);
        add(box, add(el('div', 'pa-net'), el('span', null, '差引支給額（総支給 ' + yen(r.gross) + ' − 控除 ' + yen(r.dedTotal) + '）'), el('strong', null, yen(r.net))));
        var w = (r.work || []).filter(function (x) { return x.unit !== '式'; });
        if (w.length) {
          var wd = add(el('div', 'pa-dsec'), el('h3', null, '稼働'));
          var chips = el('div', 'pa-chips');
          w.forEach(function (x) { add(chips, el('span', 'pa-chip', x.name + ' ' + x.qty + x.unit)); });
          add(box, add(wd, chips));
        }
      }
      add(back, box); root.appendChild(back); close.focus();   // .pa の中に置く（色・文字の設定を引き継ぐ）
    }

    function badge(s) { return el('span', 'pa-badge ' + (STATUS[s] || 'info'), s || '—'); }
    function opt(v, t) { var o = el('option', null, t); o.value = v; return o; }

    function chartCard(title, sub, body) { return add(el('div', 'pa-panel'), el('h2', null, title), el('div', 'pa-sub', sub), body); }

    /** 縦棒（1系列）。値のラベルは選択中の月と最大の月だけ。ホバーで値 */
    function barChart(list, key, fmt, cur, tip, tipText) {
      var W = 360, H = 190, L = 8, B = 26, T = 22;
      var max = Math.max.apply(null, list.map(function (x) { return x[key]; }).concat([1]));
      var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'pa-chart', role: 'img', 'aria-label': list.map(tipText).join('、') });
      add(s, svg('line', { x1: L, x2: W - L, y1: H - B, y2: H - B, class: 'pa-axis' }));
      var slot = (W - 2 * L) / Math.max(list.length, 1), bw = Math.min(44, slot * 0.56);
      var maxIdx = list.reduce(function (bi, x, i) { return x[key] > list[bi][key] ? i : bi; }, 0);
      list.forEach(function (x, i) {
        var h = Math.max(2, (H - B - T) * x[key] / max), cx = L + slot * (i + 0.5);
        var cls = 'pa-bar' + (x.ym === cur ? ' on' : '') + (x.state !== '確定済' ? ' pre' : '');
        var r = Math.min(4, bw / 2, h);
        var y0 = H - B, y1 = y0 - h, x0 = cx - bw / 2, x1 = cx + bw / 2;
        add(s, svg('path', { d: 'M' + x0 + ',' + y0 + 'V' + (y1 + r) + 'Q' + x0 + ',' + y1 + ' ' + (x0 + r) + ',' + y1 + 'H' + (x1 - r) + 'Q' + x1 + ',' + y1 + ' ' + x1 + ',' + (y1 + r) + 'V' + y0 + 'Z', class: cls }));
        var lab = svg('text', { x: cx, y: H - 8, class: 'pa-tick', 'text-anchor': 'middle' }); lab.textContent = mLabel(x.ym); s.appendChild(lab);
        if (x.ym === cur || i === maxIdx) { var v = svg('text', { x: cx, y: y1 - 6, class: 'pa-val', 'text-anchor': 'middle' }); v.textContent = fmt(x[key]); s.appendChild(v); }
        var hit = svg('rect', { x: cx - slot / 2, y: 0, width: slot, height: H - B, class: 'pa-hit' });
        hover(hit, tip, function () { return tipText(x); });
        s.appendChild(hit);
      });
      return s;
    }

    /** 報酬項目別：横棒（大きい順・割合） */
    function composition(rows, tip) {
      var m = {};
      rows.forEach(function (r) { (r.taxItems || []).concat(r.nontaxItems || []).forEach(function (x) { m[x.name] = (m[x.name] || 0) + x.amount; }); });
      var list = Object.keys(m).map(function (k) { return { name: k, v: m[k] }; }).sort(function (a, b) { return b.v - a.v; });
      var total = list.reduce(function (a, x) { return a + x.v; }, 0) || 1;
      var box = el('div', 'pa-comp');
      if (!list.length) return add(box, el('div', 'pa-note', 'データがありません。'));
      if (list.length > 7) { var rest = list.slice(6).reduce(function (a, x) { return a + x.v; }, 0); list = list.slice(0, 6).concat([{ name: 'その他', v: rest }]); }
      list.forEach(function (x) {
        var pct = Math.round(x.v / total * 1000) / 10;
        var row = add(el('div', 'pa-crow'), el('span', 'nm', x.name));
        var track = el('span', 'tr'), bar = el('span', 'br'); bar.style.width = Math.max(1, x.v / list[0].v * 100) + '%'; add(track, bar);
        add(row, track, el('span', 'pc', pct + '%'));
        hover(row, tip, function () { return x.name + '　' + yen(x.v) + '（' + pct + '%）'; });
        box.appendChild(row);
      });
      return box;
    }

    function hover(target, tip, text) {
      target.addEventListener('mousemove', function (e) { tip.textContent = text(); tip.hidden = false; tip.style.left = (e.clientX + 12) + 'px'; tip.style.top = (e.clientY + 12) + 'px'; });
      target.addEventListener('mouseleave', function () { tip.hidden = true; });
    }

    draw();
  }

  /** 最初に表示する月：確定済の最新月（無ければ最新月） */
  function latestUseful(months) {
    var done = months.filter(function (m) { return m.state === '確定済'; });
    return (done.length ? done[done.length - 1] : months[months.length - 1]).ym;
  }

  window.PayrollAdmin = { mount: mount };
})();
