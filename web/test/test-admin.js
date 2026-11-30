/* テスト用：架空データで管理者ダッシュボードを表示する */
(function () {
  'use strict';
  PayrollAdmin.mount(document.getElementById('root'), function (ok) { setTimeout(function () { ok(window.PAYROLL_DUMMY.adminData()); }, 300); });
})();
