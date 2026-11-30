/* テストページ用の架空データ（本番の講師・金額とは無関係）。乱数の種を固定しているので、毎回同じ内容になる */
(function () {
  'use strict';
  var seed = 20261130;
  function rnd() { seed = (seed + 0x6D2B79F5) | 0; var t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  function pick(a) { return a[Math.floor(rnd() * a.length)]; }
  function int(a, b) { return a + Math.floor(rnd() * (b - a + 1)); }

  var MONTHS = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
  var ITEMS = [   // 報酬項目（架空の単価）
    { name: '個別指導', unit: '時間', rate: 3000, kind: 'tax' },
    { name: '集団授業', unit: 'コマ', rate: 5000, kind: 'tax' },
    { name: '自習室管理（昼）', unit: '回', rate: 4000, kind: 'tax' },
    { name: '自習室管理（夜）', unit: '回', rate: 4500, kind: 'tax' },
    { name: '担任業務', unit: '式', rate: 10000, kind: 'tax' },
    { name: '教材作成', unit: '時間', rate: 2000, kind: 'tax' }
  ];
  var TYPES = ['アルバイト', 'アルバイト', 'アルバイト', 'パートタイム', '社員'];
  var N = 24;
  var teachers = [];
  for (var i = 1; i <= N; i++) {
    var id = 'X' + String(9000 + i);                       // 本番の講師ID（T＋数字）と形を変えている
    var type = i <= 2 ? '社員' : pick(TYPES);
    var skills = ITEMS.filter(function (x, k) { return k === 0 || rnd() < 0.45; });
    teachers.push({ id: id, name: 'テスト講師' + ('0' + i).slice(-2), empType: type, skills: skills, joined: i > 21 ? '2026-09' : '2026-07' });
  }

  function slipFor(t, ym) {
    if (ym < t.joined || rnd() < 0.08) return null;         // その月は稼働なし
    var tax = [], work = [];
    t.skills.forEach(function (it) {
      if (rnd() < 0.25 && it.name !== '個別指導') return;
      var q = it.unit === '式' ? 1 : (it.unit === '時間' ? int(2, 40) / 2 * 2 : int(1, 10));
      if (t.empType === '社員' && it.unit !== '式') q = Math.round(q * 1.8);
      var amt = Math.round(q * it.rate);
      tax.push({ name: it.name, amount: amt });
      work.push({ name: it.name, qty: q, unit: it.unit });
    });
    if (!tax.length) return null;
    var nontax = rnd() < 0.6 ? [{ name: '交通費', amount: int(4, 20) * 500 }] : [];
    var taxable = tax.reduce(function (a, x) { return a + x.amount; }, 0);
    var non = nontax.reduce(function (a, x) { return a + x.amount; }, 0);
    var ded = [{ name: '所得税', amount: Math.floor(taxable * 0.03063) }, { name: '住民税', amount: t.empType === '社員' ? 8000 : 0 }];
    if (t.empType === '社員') ded.push({ name: '雇用保険', amount: Math.floor(taxable * 0.006) });
    var dedTotal = ded.reduce(function (a, x) { return a + x.amount; }, 0);
    var p = ym.split('-').map(Number), py = p[1] === 12 ? p[0] + 1 : p[0], pm = p[1] === 12 ? 1 : p[1] + 1;
    return { payDate: py + '-' + ('0' + pm).slice(-2) + '-25', taxable: taxable, nontax: non, gross: taxable + non, dedTotal: dedTotal, net: taxable + non - dedTotal,
             taxItems: tax, nontaxItems: nontax, dedItems: ded, work: work };
  }

  // 月ごとの全員分（7〜10月は確定、11月は速報）
  var byMonth = {};
  MONTHS.forEach(function (ym) {
    byMonth[ym] = [];
    teachers.forEach(function (t) { var s = slipFor(t, ym); if (s) byMonth[ym].push({ t: t, slip: s }); });
  });

  function status(ym, idx, n) {
    if (ym === '2026-11') return idx === 3 ? '要確認' : '速報';
    if (ym === '2026-10') return idx === n - 1 ? 'エラー' : (idx === n - 2 ? '未発行' : '発行済');
    return '発行済';
  }
  var NOTES = { 'エラー': '電子交付の同意が未記入（紙で交付してください）', '要確認': '業務別計算 12行目：課税区分「空」が項目マスタ（課税支給）と違う', '未発行': '確定済み・まだ発行していません' };

  /** 管理者ダッシュボードに渡す形（本番の adminDashboardData() と同じ形） */
  function adminData() {
    return {
      env: 'TEST', dummy: true, generatedAt: '2026-11-30 09:00:00',
      months: MONTHS.map(function (ym) {
        var list = byMonth[ym];
        return {
          ym: ym, state: ym === '2026-11' ? '速報中' : '確定済', payDate: list.length ? list[0].slip.payDate : '', target: list.length, problems: ym === '2026-11' ? 1 : 0,
          rows: list.map(function (x, i) {
            var st = status(ym, i, list.length), s = x.slip, has = st !== '要確認';
            return { id: x.t.id, name: x.t.name, empType: x.t.empType, status: st, note: NOTES[st] || '', pdf: st === '発行済',
                     taxable: has ? s.taxable : null, nontax: has ? s.nontax : null, gross: has ? s.gross : null, dedTotal: has ? s.dedTotal : null, net: has ? s.net : null,
                     taxItems: has ? s.taxItems : [], nontaxItems: has ? s.nontaxItems : [], dedItems: has ? s.dedItems : [], work: has ? s.work : [] };
          })
        };
      })
    };
  }

  /** 講師画面のテスト用：1人分（API の data の応答と同じ形） */
  function teacherData(idx) {
    var t = teachers[idx || 0], slips = [], prelim = null;
    MONTHS.forEach(function (ym) {
      var hit = byMonth[ym].filter(function (x) { return x.t === t; })[0];
      if (!hit) return;
      var s = hit.slip;
      if (ym === '2026-11') { prelim = { ym: ym, at: '2026-11-30 02:00', total: s.gross, checking: false, work: s.work }; return; }
      slips.push({ ym: ym, payDate: s.payDate, gross: s.gross, net: s.net, dedTotal: s.dedTotal, taxItems: s.taxItems, nontaxItems: s.nontaxItems, dedItems: s.dedItems, work: s.work, pdf: '' });
    });
    slips.sort(function (a, b) { return a.ym < b.ym ? 1 : -1; });
    return { ok: true, code: 'OK', message: '', name: t.name, slips: slips, prelim: prelim };
  }

  window.PAYROLL_DUMMY = { adminData: adminData, teacherData: teacherData, teacherCount: N };
})();
