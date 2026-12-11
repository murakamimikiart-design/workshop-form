/**
 * ワークショップ申し込みフォームの受け取り口（Google Apps Script）
 *
 * このコードは、回答を保存したい Google スプレッドシートの
 * 「拡張機能 → Apps Script」に貼り付けて使います。
 * 回答はこのスプレッドシートだけに保存されます（メール送信・ログ出力はしません）。
 *
 * キャンセルが出たら、「参加申込」シートのその人の行を削除すると、
 * その立場の 1 人分の空きができます（「参加の立場」の列で人数を数えています）。
 */

// 定員：失語症のある方 4 名、それ以外（サポーター・作業療法士・言語聴覚士・その他）4 名
var SEATS = { aphasia: 4, others: 4 };
var APHASIA_ROLE = '失語症のある方';
var JOIN_SHEET = '参加申込';
var INFO_SHEET = '今後の案内';
var MAX_PER_10MIN = 30;           // 10分あたりの受付上限（いたずらの連続送信対策）
var MIN_ELAPSED_MS = 3000;        // ページを開いてから送信までの最短時間

var JOIN_HEADERS = ['受付日時', '名前', '年代', '電話番号', 'メールアドレス', '参加の立場', '立場（その他）', '顔が映りにくい席', '配慮してほしいこと', '撮影の説明', '問い合わせ'];
var INFO_HEADERS = ['受付日時', '名前', '電話番号', 'メールアドレス', '参加の立場', '立場（その他）', '問い合わせ'];

var AGES = ['10代（18歳未満）', '18〜19歳', '20代', '30代', '40代'];
var ROLES = ['失語症のある方', '失語症サポーター', '作業療法士', '言語聴覚士', 'その他'];
var FACES = ['はい', 'いいえ'];

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'status') {
    return json_(statusOf_(joinCounts_()));
  }
  return json_({ ok: true });
}

function doPost(e) {
  var d;
  try {
    d = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, reason: 'invalid' });
  }
  if (!d || typeof d !== 'object') return json_({ ok: false, reason: 'invalid' });

  // 人には見えない欄に何か入っていたら機械の送信とみなし、保存せずに「受付済み」と返す
  if (d.website) return json_({ ok: true });
  if (!(Number(d.elapsed) >= MIN_ELAPSED_MS)) return json_({ ok: false, reason: 'invalid' });
  if (!rateOk_()) return json_({ ok: false, reason: 'busy' });

  var v = validate_(d);
  if (!v) return json_({ ok: false, reason: 'invalid' });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return json_({ ok: false, reason: 'busy' });
  try {
    var now = new Date();
    if (v.kind === 'join') {
      var sh = sheet_(JOIN_SHEET, JOIN_HEADERS);
      if (isDuplicate_(sh, v, 4, 5)) return json_({ ok: true }); // 二重送信は 1 件として扱う
      var c = joinCounts_();
      var st = statusOf_(c);
      if (st.full) return json_({ ok: false, reason: 'full' });
      var grp = group_(v.role);
      if (c[grp] >= SEATS[grp]) {
        st.ok = false; st.reason = 'groupfull'; st.group = grp;
        return json_(st);
      }
      sh.appendRow([now, safe_(v.name), v.age, tel_(v.tel), safe_(v.email), v.role, safe_(v.roleOther), v.face, safe_(v.care), '理解しました', safe_(v.ask)]);
    } else {
      var sh2 = sheet_(INFO_SHEET, INFO_HEADERS);
      if (isDuplicate_(sh2, v, 3, 4)) return json_({ ok: true });
      sh2.appendRow([now, safe_(v.name), tel_(v.tel), safe_(v.email), v.role, safe_(v.roleOther), safe_(v.ask)]);
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}

// ---------- 入力の確認 ----------
function validate_(d) {
  var kind = d.kind === 'join' ? 'join' : d.kind === 'info' ? 'info' : null;
  if (!kind) return null;
  var v = {
    kind: kind,
    name: str_(d.name, 60),
    tel: str_(d.tel, 20),
    email: str_(d.email, 120),
    role: str_(d.role, 20),
    roleOther: d.role === 'その他' ? str_(d.roleOther, 60) : '',
    ask: str_(d.ask, 1000)
  };
  if (!v.name) return null;
  if (!v.tel && !v.email) return null;
  if (v.tel) {
    var digits = v.tel.replace(/[^0-9]/g, '');
    if (!/^[0-9+\-() ]+$/.test(v.tel) || digits.length < 10 || digits.length > 15) return null;
  }
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) return null;
  if (ROLES.indexOf(v.role) < 0) return null;

  if (kind === 'join') {
    v.age = str_(d.age, 20);
    v.face = str_(d.face, 10);
    v.care = str_(d.care, 1000);
    if (AGES.indexOf(v.age) < 0) return null;
    if (FACES.indexOf(v.face) < 0) return null;
    if (!d.film) return null;
  }
  return v;
}

function str_(x, max) {
  if (x === undefined || x === null) return '';
  return String(x).trim().slice(0, max);
}

// 「=」などで始まる文字が数式として動かないようにする
function safe_(s) {
  if (!s) return '';
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

// 電話番号の先頭の 0 が消えないように文字として保存する
function tel_(s) {
  return s ? "'" + s : '';
}

function isDuplicate_(sh, v, telCol, emailCol) {
  var rows = sh.getLastRow() - 1;
  if (rows < 1) return false;
  var tel = v.tel.replace(/[^0-9]/g, '');
  var email = v.email.toLowerCase();
  var vals = sh.getRange(2, 1, rows, Math.max(telCol, emailCol)).getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    var t = String(vals[i][telCol - 1]).replace(/[^0-9]/g, '');
    var m = String(vals[i][emailCol - 1]).toLowerCase();
    if ((tel && t === tel) || (email && m === email)) return true;
  }
  return false;
}

// ---------- いたずら対策：短い時間にたくさん届いたら受け付けない ----------
function rateOk_() {
  var cache = CacheService.getScriptCache();
  var key = 'rate_' + Math.floor(Date.now() / 600000);
  var n = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(n), 700);
  return n <= MAX_PER_10MIN;
}

// ---------- シート ----------
function sheet_(name, headers) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
  return sh;
}

function group_(role) {
  return role === APHASIA_ROLE ? 'aphasia' : 'others';
}

// 「参加申込」シートの「参加の立場」（6 列目）を数える
function joinCounts_() {
  var c = { aphasia: 0, others: 0 };
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(JOIN_SHEET);
  if (!sh || sh.getLastRow() < 2) return c;
  var roles = sh.getRange(2, 6, sh.getLastRow() - 1, 1).getDisplayValues();
  for (var i = 0; i < roles.length; i++) {
    var r = String(roles[i][0]).trim();
    if (!r) continue;
    c[group_(r)]++;
  }
  return c;
}

function statusOf_(c) {
  var a = c.aphasia >= SEATS.aphasia, o = c.others >= SEATS.others;
  return { ok: true, full: a && o, aphasiaFull: a, othersFull: o };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** 最初に 1 回だけ実行：2 つのシートを作ります（エディタ上部の「実行」で setup を選ぶ） */
function setup() {
  sheet_(JOIN_SHEET, JOIN_HEADERS);
  sheet_(INFO_SHEET, INFO_HEADERS);
}
