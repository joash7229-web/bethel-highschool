/* ===== Firebase 실시간 공유 ===== */
/* 이 웹 주소판은 흥국 님 Firebase Realtime Database 와 이어져 있다.
   한 사람이 등록·수정하면 서버에 바로 올라가고, 링크로 들어온 모든 사람의 화면이
   실시간으로 함께 바뀐다. 서버에 닿지 않을 때는 이 폰(localStorage)에 먼저 저장하고
   연결이 돌아오면 밀린 변경을 올린다.
   tools/rebuild-site.py 가 이 파일을 웹 주소판(index.html)에 넣는다.
   미니앱(mini-apps/church-sunday-admin/index.html)은 이 코드 없이 그대로 둔다(외부 연결 없음). */
var BethelSync = (function () {
  'use strict';

  var DB_URL = 'https://bethel-highschool-default-rtdb.firebaseio.com';
  var STATE_PATH = '/bethel_state';
  var STATE_URL = DB_URL + STATE_PATH + '.json';
  var META_URL = DB_URL + STATE_PATH + '/_meta.json';   /* ⚡ 280) 보내기 직전 서버 _meta 만 가볍게 확인 (오래된 탭 덮어쓰기 차단) */

  /* 이 폰이 서버와 마지막으로 맞춘 상태 — 다음에 열 때 "아직 못 올린 변경"을 가려낸다 */
  var SNAPSHOT_KEY = 'bethel_sync_snapshot_v1';
  var CLIENT_KEY = 'bethel_sync_client_v1';
  var MAX_DEPTH = 3;              /* 이 깊이까지는 칸별로 올린다(출석 날짜·학생 칸까지) */
  var PUSH_DELAY = 250;           /* 저장 후 서버로 보내기까지 잠깐 모은다 */
  var POLL_MS = 15000;            /* 실시간 연결이 막힌 곳을 위한 가벼운 확인 주기 */
  var RETRY_MS = 20000;           /* 연결 실패 뒤 다시 시도하는 간격 */
  var CHUNK_CHARS = 1200000;      /* 한 번에 보내는 최대 크기(넘으면 나눠 보낸다) */

  var ARRAY_FIELDS = ['classes', 'students', 'visitations', 'teacherVisitations', 'events', 'announcements',
    'teachers', 'meetings', 'offerings', 'evangelism', 'bulletins', 'ledger', 'duty', 'deletedEvents', 'hiddenTabs',
    'polls', 'classNotes', 'tabOrder', 'mediaGallery', 'prayerRequests'];
  var OBJECT_FIELDS = ['attendance', 'teacherAttendance', 'reportNotes', 'security', 'budgets', 'budgetPlans', 'carryovers', 'pastorWord'];
  /* 값이 없을 수 있는 칸 — 서버에 없으면 null 로 두어 빈 값을 올리지 않는다 */
  var NULLABLE_OBJECT_FIELDS = ['notice'];
  var STRING_FIELDS = ['lastTeacherName', 'deptName', 'instaProfile', 'cafeUrl', 'kakaoRoomUrl', 'lifeUrl'];

  var clientId = '';
  var seq = 0;
  var started = false;
  var applyingRemote = false;
  var syncedSnapshot = null;      /* 서버에 들어 있다고 아는 상태 */
  var remoteSnapshot = null;      /* 서버의 최신 상태( _meta 포함 ) */
  var es = null;
  var sseOk = false;
  var pushTimer = null;
  var pushInFlight = false;
  var pollTimer = null;
  var retryTimer = null;
  var flushTimer = null;
  var pendingRender = false;
  var statusEl = null;
  var statusKind = '';
  var lastError = '';
  var lastSyncedAt = 0;
  var firstSyncDone = false;
  /* 🛡️ 덮어쓰기 방지 (2026-12-20)
     - initialPullDone : 서버에서 최초로 자료를 받아 본 뒤에만 이 폰 자료를 올린다
     - serverEmptyConfirmed : 서버가 정말 비어 있다고 확인된 경우(첫 자료 올리기)
     - prePullBase : 최초 동기화 전에 이 폰이 들고 있던 상태 — 그 사이에 바꾼 것만 서버 위에 얹는다
     - syncedSnapshotWasLite : 저장된 스냅샷이 사진·첨부를 뺀 경량본이었는지 */
  var initialPullDone = false;
  var serverEmptyConfirmed = false;
  var prePullBase = null;
  var pendingPushAfterPull = false;
  var syncedSnapshotWasLite = false;
  var lastBlocked = null;
  /* 🔄 내 PATCH 가 성공할 때마다 1씩 오른다 — PATCH 를 보낸 뒤 늦게 돌아온 옛 GET/SSE 응답이
     방금 올린 내용(예: 명시적 심방 해제)을 잠깐이라도 되돌리지 않게 refresh/pullNow 가 비교한다 (2026-12-22) */
  var stateEpoch = 0;
  var lastSentOkSeq = 0;   /* 서버로 실제로 나간 내 PATCH 의 마지막 _meta.s — 그보다 작은 내 _meta 는 늦게 온 옛 echo */
  /* ⚡ 280) 오래된 탭 덮어쓰기 차단 — 보내기 직전에 서버 _meta 와 이 탭이 마지막으로 읽은 _meta 를 비교한다.
     다른 기기가 먼저 바꿨으면(이 탭이 뒤처진 stale) 쓰기를 거부하고 최신 자료를 다시 받아 화면을 갱신한 뒤 안내만 띄운다. */
  var staleBlockedCount = 0;
  var lastStaleBlockedAt = 0;
  var staleMergedCount = 0;   /* 🚨 289b) 뒤처진 탭이지만 바뀐 깊은 칸 하나만 고친 경우 — 최신 자료를 먼저 pull 하고 그 칸만 다시 얹어 보낸 횟수 */
  var lastStaleMergedAt = 0;
  var lastRemoteSignalAt = 0;   /* 마지막으로 서버 소식(SSE 이벤트·폴링)을 받은 시각 — 이게 오래됐으면 보내기 전에 _meta 를 확인한다 */
  var suppressPendingOnce = false;   /* ⚡ 280) 오래된 탭 쓰기 차단 뒤 최신 자료로 갈아끼울 때 — 이 탭의 옛 로컬 변경은 얹지 않는다 */

  /* ------------------------------ 작은 도구 ------------------------------ */
  function clone(value) { return value === undefined || value === null ? value : JSON.parse(JSON.stringify(value)); }
  function isObj(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
  function sizeOf(value) { try { return JSON.stringify(value).length; } catch (e) { return 0; } }

  /* 🔑 2026-12-27 덮어쓰기 근본 수정 — 내용이 같으면 키 순서가 달라도 같은 문자열이 되게 정렬해 직렬화한다.
     배열은 요소 순서를 그대로 두고, 객체만 키를 Object.keys(v).sort() 로 재귀 정렬한다.
     (protectMediaInState 가 lite 저장본에 사진을 되살릴 때 item.photo 가 키 맨 끝에 붙어 키 순서만 달라지는 것을
      "바뀐 내용"으로 잘못 판정해 옛 배열을 서버에 덮어쓰던 문제를 막는다) */
  function canonJson(value) {
    if (value === null || value === undefined) return 'null';
    if (Array.isArray(value)) {
      var arr = [];
      for (var i = 0; i < value.length; i++) arr.push(canonJson(value[i]));
      return '[' + arr.join(',') + ']';
    }
    if (typeof value === 'object') {
      var keys = Object.keys(value).sort();
      var parts = [];
      for (var j = 0; j < keys.length; j++) {
        var v = value[keys[j]];
        if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
        parts.push(JSON.stringify(keys[j]) + ':' + canonJson(v));
      }
      return '{' + parts.join(',') + '}';
    }
    var out = JSON.stringify(value);
    return out === undefined ? 'null' : out;
  }

  function pickState(src) {
    var out = {};
    var i;
    for (i = 0; i < ARRAY_FIELDS.length; i++) {
      out[ARRAY_FIELDS[i]] = Array.isArray(src[ARRAY_FIELDS[i]]) ? clone(src[ARRAY_FIELDS[i]]) : [];
    }
    for (i = 0; i < OBJECT_FIELDS.length; i++) {
      out[OBJECT_FIELDS[i]] = isObj(src[OBJECT_FIELDS[i]]) ? clone(src[OBJECT_FIELDS[i]]) : {};
    }
    for (i = 0; i < NULLABLE_OBJECT_FIELDS.length; i++) {
      out[NULLABLE_OBJECT_FIELDS[i]] = isObj(src[NULLABLE_OBJECT_FIELDS[i]]) ? clone(src[NULLABLE_OBJECT_FIELDS[i]]) : null;
    }
    for (i = 0; i < STRING_FIELDS.length; i++) {
      out[STRING_FIELDS[i]] = typeof src[STRING_FIELDS[i]] === 'string' ? src[STRING_FIELDS[i]] : '';
    }
    return out;
  }

  /* 바뀐 칸만 뽑는다 — { "attendance/2026-12-13/stu_001": {...}, "students": [...] } */
  function diffValues(base, cur, path, out, depth) {
    var b = base === undefined ? null : base;
    var c = cur === undefined ? null : cur;
    if (depth < MAX_DEPTH && isObj(b) && isObj(c)) {
      var keys = {};
      Object.keys(b).forEach(function (k) { keys[k] = 1; });
      Object.keys(c).forEach(function (k) { keys[k] = 1; });
      Object.keys(keys).forEach(function (k) {
        diffValues(b[k], c[k], path + '/' + k, out, depth + 1);
      });
      return;
    }
    if (canonJson(b) !== canonJson(c)) out[path] = c;
  }

  function diffState(base, cur) {
    var out = {};
    var keys = {};
    (base ? Object.keys(base) : []).forEach(function (k) { keys[k] = 1; });
    Object.keys(cur).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) {
      diffValues(base ? base[k] : null, cur[k], k, out, 0);
    });
    return out;
  }

  /* ------------------------------ 🛡️ 덮어쓰기 방지 도구 ------------------------------ */
  function isPhotoData(v) {
    return typeof v === 'string' && /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(v);
  }
  function explicitDeleted(kind, id) {
    try { return typeof isExplicitMediaDelete === 'function' && isExplicitMediaDelete(kind, id); }
    catch (e) { return false; }
  }
  function clearMediaMarks() {
    try { if (typeof clearExplicitMediaDeletes === 'function') clearExplicitMediaDeletes(); } catch (e) { /* 무시 */ }
  }
  function itemIdOf(x) { return x && x.id != null ? String(x.id) : ''; }
  function indexById(list) {
    var map = {};
    (Array.isArray(list) ? list : []).forEach(function (x) { var id = itemIdOf(x); if (id) map[id] = x; });
    return map;
  }

  /* 서버가 가진 사진·주보 첨부·행사 이미지·인스타 사진·영수증을,
     이 폰의 경량 저장(lite) 때문에 빠졌거나(값이 빈 칸) 사용자가 직접 지운 표시(explicitDeleted)가 있을 때만 빼고
     서버 값으로 채워 돌려준다. 비교(diff)는 항상 이 함수를 거친 값으로 해서, 빈 사진 칸이 서버 사진을 지우지 못하게 한다. */
  function protectMediaInState(serverState, raw) {
    var cur = clone(raw);
    if (!isObj(cur)) cur = {};
    var srv = isObj(serverState) ? serverState : {};
    var i;
    /* 학생·교사 사진 */
    ['students', 'teachers'].forEach(function (key) {
      if (!Array.isArray(cur[key])) return;
      var kind = key === 'students' ? 'student' : 'teacher';
      var srvById = indexById(srv[key]);
      cur[key] = cur[key].map(function (item) {
        if (!isObj(item)) return item;
        var id = itemIdOf(item);
        var base = id ? srvById[id] : null;
        if (base && isPhotoData(base.photo) && !isPhotoData(item.photo) && !(id && explicitDeleted(kind, id))) {
          item = clone(item); item.photo = base.photo;
        }
        return item;
      });
    });
    /* 행사·설교 이미지 */
    if (Array.isArray(cur.events)) {
      var srvEv = indexById(srv.events);
      cur.events = cur.events.map(function (ev) {
        if (!isObj(ev)) return ev;
        var id = itemIdOf(ev);
        var base = id ? srvEv[id] : null;
        if (base && isPhotoData(base.image) && !isPhotoData(ev.image) && !(id && explicitDeleted('event', id))) {
          ev = clone(ev); ev.image = base.image;
        }
        return ev;
      });
    }
    /* 📸 이미지·인스타 사진 — 경량 저장 때 image:'' 로 남고, 다시 읽을 때 normalizeMediaGallery 가 아예 빼 버리기도 한다 */
    if (Array.isArray(cur.mediaGallery)) {
      var srvMed = indexById(srv.mediaGallery);
      var medOut = cur.mediaGallery.map(function (m) {
        if (!isObj(m)) return m;
        var id = itemIdOf(m);
        var base = id ? srvMed[id] : null;
        if (base && isPhotoData(base.image) && !isPhotoData(m.image) && !(id && explicitDeleted('media', id))) {
          m = clone(m); m.image = base.image; delete m.imageOmitted;
        }
        return m;
      });
      var presentMed = indexById(medOut);
      (Array.isArray(srv.mediaGallery) ? srv.mediaGallery : []).forEach(function (m) {
        var id = itemIdOf(m);
        if (id && !presentMed[id] && isPhotoData(m.image) && !explicitDeleted('media', id)) medOut.push(clone(m));
      });
      cur.mediaGallery = medOut;
    }
    /* 주보 사진·첨부 */
    if (Array.isArray(cur.bulletins)) {
      var srvBul = indexById(srv.bulletins);
      cur.bulletins = cur.bulletins.map(function (b) {
        if (!isObj(b)) return b;
        var id = itemIdOf(b);
        var base = id ? srvBul[id] : null;
        if (!base) return b;
        b = clone(b);
        if (Array.isArray(base.images) && base.images.length &&
            (!Array.isArray(b.images) || !b.images.length) && !(id && explicitDeleted('bulletinImages', id))) {
          b.images = clone(base.images);
        }
        var files = Array.isArray(b.files) ? b.files : [];
        var fileById = {};
        files.forEach(function (f) { if (f && f.id != null) fileById[String(f.id)] = f; });
        (Array.isArray(base.files) ? base.files : []).forEach(function (f) {
          if (!f || f.id == null) return;
          var fid = String(f.id);
          if (!(typeof f.dataUrl === 'string' && /^data:/i.test(f.dataUrl))) return;
          if (explicitDeleted('bulletinFile', id + ':' + fid)) return;
          var mine = fileById[fid];
          if (mine) {
            if (!/^data:/i.test(String(mine.dataUrl || ''))) mine.dataUrl = f.dataUrl;
          } else {
            files.push(clone(f));
            fileById[fid] = files[files.length - 1];
          }
        });
        b.files = files;
        return b;
      });
    }
    /* 회계 영수증 사진 */
    if (Array.isArray(cur.ledger)) {
      var srvLed = indexById(srv.ledger);
      cur.ledger = cur.ledger.map(function (r) {
        if (!isObj(r)) return r;
        var id = itemIdOf(r);
        var base = id ? srvLed[id] : null;
        if (base && isPhotoData(base.receipt) && !isPhotoData(r.receipt) && !(id && explicitDeleted('ledger', id))) {
          r = clone(r); r.receipt = base.receipt;
        }
        return r;
      });
    }
    return cur;
  }

  var GUARD_ARRAY_FIELDS = ['students', 'teachers', 'visitations', 'teacherVisitations', 'events', 'bulletins',
    'announcements', 'meetings', 'offerings', 'evangelism', 'ledger', 'duty', 'mediaGallery', 'polls',
    'prayerRequests', 'classNotes', 'classes'];

  function filledStudentInfo(stu) {
    if (!isObj(stu)) return 0;
    var n = 0;
    ['phone', 'parentPhone', 'parentName', 'birth', 'school', 'address', 'memo'].forEach(function (k) {
      if (String(stu[k] == null ? '' : stu[k]).trim()) n += 1;
    });
    if (isPhotoData(stu.photo)) n += 1;
    return n;
  }

  /* 🙏 명시적 심방 체크 해제 허가 (2026-12-22 흥국 님 "심방 체크 다시 반복 동작")
     출석 화면에서 사용자가 직접 [🙏 심방 한번에 체크] 해제·개별 [🙏 심방 ✓] 해제를 누르면
     앱의 markExplicitVisitationDelete() 가 window._bethelExplicitVisDeleteUntil = now + 15초 로 표시한다.
     그 표시가 살아 있는 동안의 visitations 감소만 차단을 풀고, 실제로 서버 PATCH 가 나간 뒤 pushNow 가 소비한다.
     표시가 없는 기기·자동 동기화의 급감(예: 64→0)은 지금처럼 차단해 덮어쓰기 사고 방지력을 그대로 둔다. */
  function explicitVisDeleteFlagOn() {
    try { return Number(window._bethelExplicitVisDeleteUntil || 0) > Date.now(); }
    catch (e) { return false; }
  }
  function consumeExplicitVisDeleteFlag() {
    try {
      window._bethelExplicitVisDeleteUntil = 0;
      window._bethelExplicitVisDeleteCount = 0;
    } catch (e) { /* 무시 */ }
  }

  /* 핵심 배열이 서버보다 갑자기 크게 줄어드는 비정상 변경은 자동으로 올리지 않는다.
     (예: 96명→88명, 신상 정보 0건, 심방 0건 — 오래된/기본값 기기가 서버를 덮는 사고 방지)
     명시적인 개별 삭제(학생 1명·교사 1명·주보 1건 등)는 그대로 올라간다. */
  function guardDiff(serverState, curState, diff) {
    var srv = isObj(serverState) ? serverState : {};
    var cur = isObj(curState) ? curState : {};
    var blocked = [];
    function len(v) { return Array.isArray(v) ? v.length : 0; }
    function block(key, why) { delete diff[key]; blocked.push(key + ' (' + why + ')'); }
    Object.keys(diff || {}).forEach(function (key) {
      var top = String(key).split('/')[0];
      var sLen = len(srv[top]);
      var cLen = Array.isArray(diff[key]) ? diff[key].length
        : (Array.isArray(cur[top]) ? cur[top].length : 0);
      if (key === 'students') {
        if (sLen >= 10 && cLen < sLen - Math.max(2, Math.floor(sLen * 0.05))) { block(key, sLen + '→' + cLen); return; }
        var sFilled = (srv.students || []).reduce(function (a, x) { return a + filledStudentInfo(x); }, 0);
        var cFilled = (cur.students || []).reduce(function (a, x) { return a + filledStudentInfo(x); }, 0);
        if (sFilled >= 8 && cFilled < sFilled * 0.5 && (sFilled - cFilled) >= 5) { block(key, '신상 ' + sFilled + '→' + cFilled); return; }
      } else if (key === 'teachers') {
        if (sLen >= 5 && cLen < sLen - Math.max(1, Math.floor(sLen * 0.1))) block(key, sLen + '→' + cLen);
      } else if (key === 'visitations' || key === 'teacherVisitations') {
        if (key === 'visitations' && explicitVisDeleteFlagOn()) {
          /* 🙏 명시적 해제 — 차단하지 않고 허용한다(실제 PATCH 가 나간 뒤 pushNow 가 플래그를 소비) */
        } else if (sLen >= 3 && (cLen === 0 || cLen < sLen * 0.5)) block(key, sLen + '→' + cLen);
      } else if (key === 'events') {
        if (sLen >= 4 && cLen < sLen - 2 && cLen < sLen * 0.75) block(key, sLen + '→' + cLen);
      } else if (key === 'bulletins') {
        if (sLen >= 2 && cLen === 0) block(key, sLen + '→' + cLen);
        else if (sLen >= 4 && cLen < sLen * 0.5) block(key, sLen + '→' + cLen);
      } else if (key === 'classes') {
        if (sLen >= 3 && cLen < sLen - 1) block(key, sLen + '→' + cLen);
      } else if (key === top && GUARD_ARRAY_FIELDS.indexOf(top) !== -1) {
        if (sLen >= 3 && cLen === 0) block(key, sLen + '→' + cLen);
        else if (sLen >= 6 && cLen < Math.ceil(sLen * 0.4)) block(key, sLen + '→' + cLen);
      } else if (/^attendance\/[^\/]+$/.test(key) && (diff[key] === null || diff[key] === undefined)) {
        var day = srv.attendance && srv.attendance[String(key).split('/')[1]];
        if (isObj(day) && Object.keys(day).length >= 3) block(key, '출석 ' + Object.keys(day).length + '건 삭제');
      }
    });
    if (blocked.length) lastBlocked = blocked;
    return diff;
  }

  function setPath(root, path, value) {
    var parts = String(path == null ? '' : path).split('/').filter(function (p) { return p !== ''; });
    if (!parts.length) return root;
    var cur = root;
    for (var i = 0; i < parts.length - 1; i++) {
      var key = parts[i];
      if (!isObj(cur[key]) && !Array.isArray(cur[key])) cur[key] = {};
      cur = cur[key];
    }
    var last = parts[parts.length - 1];
    if (value === null || value === undefined) delete cur[last];
    else cur[last] = clone(value);
    return root;
  }

  function applyDiff(target, diff) {
    if (!target) target = {};
    Object.keys(diff || {}).forEach(function (p) { setPath(target, p, diff[p]); });
    return target;
  }

  /* 🔐 settings — 서버에 아직 없는 칸(restrictAdminMode 등)은 이 폰이 알고 있던 값을 그대로 둔다.
     (새로 들어온 칸 때문에 화면이 깜빡이거나 기기별 설정이 덮이지 않게) */
  function mergeRemoteSettings(remoteSettings) {
    var local = (typeof appState !== 'undefined' && appState && isObj(appState.settings))
      ? appState.settings : normalizeSettings(null);
    var src = isObj(remoteSettings) ? remoteSettings : {};
    var out = normalizeSettings(src);
    if (typeof src.requireDeviceApproval !== 'boolean' && typeof local.requireDeviceApproval === 'boolean') {
      out.requireDeviceApproval = local.requireDeviceApproval;
    }
    if (typeof src.restrictAdminMode !== 'boolean' && typeof local.restrictAdminMode === 'boolean') {
      out.restrictAdminMode = local.restrictAdminMode;
    }
    /* 🧩 탭 표시/숨김(삭제) — 서버 settings 값을 따른다. 빈 배열([])은 Firebase 가 지우므로
       서버 settings 에 이 칸이 없으면 '숨긴 탭 없음'으로 본다(초기화도 다른 기기에 반영).
       settings 자체가 아직 없는 서버(예전 저장값)일 때만 이 폰 값을 그대로 둔다. */
    if (!isObj(remoteSettings) && typeof normalizeSettingsHiddenTabs === 'function') {
      out.hiddenTabs = normalizeSettingsHiddenTabs(local.hiddenTabs);
    }
    /* ➕ 탭 등록·복원 — 사용자 정의 탭도 같은 규칙. 서버 settings 에 customTabs 가 없으면 빈 배열(모두 삭제됨)로 본다. */
    if (!isObj(remoteSettings) && typeof normalizeSettingsCustomTabs === 'function') {
      out.customTabs = normalizeSettingsCustomTabs(local.customTabs);
    }
    /* 👀 비담임 교사 첫 화면 — 서버 settings 에 값이 있으면 그대로 따르고(없으면 기본 'overview'),
       settings 자체가 아직 없는 서버(예전 저장값)일 때만 이 폰 값을 그대로 둔다. */
    if (!isObj(remoteSettings) && typeof normalizeNonHomeroomHomeTab === 'function') {
      out.nonHomeroomHomeTab = normalizeNonHomeroomHomeTab(local.nonHomeroomHomeTab);
    }
    /* 👤 선생님별 첫 화면 개별 지정 — 서버 settings.teacherHomeTabs 값을 따른다.
       서버 settings 에 이 칸이 없으면 빈 객체(모두 자동)로 본다(개별 지정 전부 해제도 다른 기기에 반영).
       settings 자체가 아직 없는 서버(예전 저장값)일 때만 이 폰 값을 그대로 둔다. */
    if (!isObj(remoteSettings) && typeof normalizeTeacherHomeTabs === 'function') {
      out.teacherHomeTabs = normalizeTeacherHomeTabs(local.teacherHomeTabs);
    }
    /* ✏️ 239) 수정·삭제 권한 지정 — 서버 settings.editDeleteAllowed(교사 이름·ID 배열)를 따른다.
       서버에 이 칸이 없으면 미설정(= 관리자 전원 허용, 하위 호환)으로 본다.
       settings 자체가 아직 없는 서버(예전 저장값)일 때만 이 폰 값을 그대로 둔다. */
    if (!isObj(remoteSettings) && typeof normalizeEditDeleteAllowed === 'function') {
      out.editDeleteAllowed = normalizeEditDeleteAllowed(local.editDeleteAllowed);
    }
    return out;
  }
  /* teacherHomeTabs 지도 비교용 서명 — 키 순서와 무관하게 같은지 본다 */
  function teacherHomeTabsSig(settings) {
    var m = (settings && isObj(settings.teacherHomeTabs)) ? settings.teacherHomeTabs : {};
    return Object.keys(m).sort().map(function (k) { return k + ':' + m[k]; }).join('|');
  }
  /* ✏️ 239) editDeleteAllowed 비교용 서명 — 없으면 '' (미설정) */
  function editDeleteAllowedSig(settings) {
    var a = (settings && Array.isArray(settings.editDeleteAllowed)) ? settings.editDeleteAllowed : [];
    return a.map(function (v) { return String(v == null ? '' : v); }).join('|');
  }

  /* ------------------------------ 서버 ↔ 화면 ------------------------------ */
  function remoteToState(remote) {
    if (!isObj(remote)) return null;
    /* 학생 명단이 없는 값은 "서버에 자료가 없다"로 본다 — 화면을 비우지 않는다 */
    if (!Array.isArray(remote.students) || !remote.students.length) return null;
    var deleted = mergeDeletedEvents(normalizeDeletedEvents(remote.deletedEvents), readDeletedEventsKey());
    return {
      deptName: normalizeDeptName(remote.deptName),
      hiddenTabs: normalizeHiddenTabs(remote.hiddenTabs),
      classes: normalizeClasses(remote.classes),
      students: normalizeStudents(remote.students),
      attendance: isObj(remote.attendance) ? clone(remote.attendance) : {},
      visitations: Array.isArray(remote.visitations) ? remote.visitations : [],
      teacherVisitations: Array.isArray(remote.teacherVisitations) ? remote.teacherVisitations : [],
      events: filterByTombstones(Array.isArray(remote.events) ? remote.events : [], deleted),
      announcements: Array.isArray(remote.announcements) ? remote.announcements : [],
      notice: normalizeNotice(remote.notice),
      teachers: normalizeTeachers(remote.teachers),
      teacherAttendance: normalizeTeacherAttendance(remote.teacherAttendance),
      meetings: normalizeMeetings(remote.meetings),
      offerings: normalizeOfferings(remote.offerings),
      evangelism: normalizeEvangelism(remote.evangelism),
      bulletins: normalizeBulletins(remote.bulletins),
      ledger: normalizeLedger(remote.ledger),
      duty: normalizeDuty(remote.duty),
      deletedEvents: deleted,
      budgets: normalizeBudgets(remote.budgets),
      budgetPlans: normalizeBudgetPlans(remote.budgetPlans),
      carryovers: normalizeCarryovers(remote.carryovers),
      reportNotes: normalizeReportNotes(remote.reportNotes),
      polls: normalizePolls(remote.polls),
      classNotes: normalizeClassNotes(remote.classNotes),
      tabOrder: normalizeTabOrder(remote.tabOrder),
      mediaGallery: normalizeMediaGallery(remote.mediaGallery),
      instaProfile: normalizeInstaProfile(remote.instaProfile),
      cafeUrl: normalizeCafeUrl(remote.cafeUrl),
      kakaoRoomUrl: (typeof normalizeKakaoRoomUrl === 'function') ? normalizeKakaoRoomUrl(remote.kakaoRoomUrl) : (typeof remote.kakaoRoomUrl === 'string' ? remote.kakaoRoomUrl : ''),
      lifeUrl: (typeof normalizeLifeUrl === 'function') ? normalizeLifeUrl(remote.lifeUrl) : (typeof remote.lifeUrl === 'string' ? remote.lifeUrl : ''),
      prayerRequests: normalizePrayerRequests(remote.prayerRequests),
      pastorWord: (typeof normalizePastorWord === 'function') ? normalizePastorWord(remote.pastorWord) : (isObj(remote.pastorWord) ? clone(remote.pastorWord) : { text: '', author: '', date: '', updatedAt: 0, amens: {}, messages: [] }),
      lastTeacherName: typeof remote.lastTeacherName === 'string' ? remote.lastTeacherName : '',
      security: normalizeSecurity(remote.security),
      /* 🔐 새 기기 승인 — 이 두 칸은 **읽기만** 한다(아래 pickState 에 넣지 않아 위로 올리지 않는다).
         켜고 끄는 값과 승인 기록은 index.html 의 승인 기능이 직접 PATCH 로 쓴다.
         서버에 아직 그 칸이 없으면 이 폰이 알고 있던 값을 그대로 둔다(화면이 깜빡이지 않게). */
      settings: mergeRemoteSettings(remote.settings),
      deviceApprovals: isObj(remote.deviceApprovals) ? normalizeDeviceApprovals(remote.deviceApprovals)
        : (appState && appState.deviceApprovals ? clone(appState.deviceApprovals) : {})
    };
  }

  function hasStudents(state) { return !!state && Array.isArray(state.students) && state.students.length > 0; }

  function isUserBusy() {
    /* 📝 헌금 노트를 고치는 동안에는 화면을 다시 그리지 않는다 — 저장 단추를 누르는 순간 다시 그려져
       누른 것이 사라지거나 적던 노트·커서가 날아가지 않게(저장·취소한 뒤에 그린다) */
    try { if (typeof offeringNoteEditActive === 'function' && offeringNoteEditActive()) return true; } catch (e) { /* 무시 */ }
    var ae = document.activeElement;
    if (ae && ae !== document.body) {
      var tag = String(ae.tagName || '').toUpperCase();
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!ae.isContentEditable;
      if (typing) {
        var modal = ae.closest ? ae.closest('.modal') : null;
        if (!modal || modal.classList.contains('open')) return true;
      }
    }
    return !!document.querySelector('.modal.open');
  }

  /* 지금 보고 있는 탭만 다시 그린다 — 입력 중이거나 창이 열려 있으면 미뤄 둔다 */
  function renderAll() {
    if (isUserBusy()) { pendingRender = true; return; }
    pendingRender = false;
    try { updateGlobalBadges(); } catch (e) { /* 무시 */ }
    try { updateGlobalBriefingBar(); } catch (e) { /* 무시 */ }
    try { renderBirthdayPanels(); } catch (e) { /* 무시 */ }
    try { if (typeof renderSecurityPanel === 'function') renderSecurityPanel(); } catch (e) { /* 무시 */ }
    /* 🔐 지정 관리자만 관리자모드 허용 — 다른 기기에서 관리자 지정/해제가 바뀌면 이 화면에도 바로 반영 */
    try { if (typeof syncAdminAccessUI === 'function') syncAdminAccessUI(); } catch (e) { /* 무시 */ }
    var t = currentTab;
    try {
      if (t === 'attendance') { populateTeamFilterSelect('att'); renderAttendanceView(); }
      else if (t === 'students') { populateTeamFilterSelect('stu'); renderStudentsView(); }
      else if (t === 'teachers') { populateTeacherClassFilter(); renderTeachersView(); }
      else if (t === 'bulletins') renderBulletinsView();
      else if (t === 'officers') renderOfficersView();
      else if (t === 'visitation') renderVisitationView();
      else if (t === 'pastor') { if (typeof renderPastorView === 'function') renderPastorView(); }
      else if (t === 'events') renderEventsView();
      else if (t === 'announcements') renderAnnouncementsView();
      else if (t === 'meetings') renderMeetingsView();
      else if (t === 'offerings') renderOfferingsView();
      else if (t === 'ledger') renderLedgerView();
      else if (t === 'duty') renderDutyView();
    } catch (e) { /* 한 화면이 실패해도 나머지는 그대로 */ }
    /* 📢 다른 선생님이 새 공지를 올렸으면 이 화면에도 바로 띄운다(확인한 기기는 건너뛴다) */
    try { if (typeof maybeShowNoticePopup === 'function') maybeShowNoticePopup(); } catch (e) { /* 무시 */ }
  }

  function flushTick() {
    if (pendingRender && !isUserBusy()) renderAll();
  }

  function adoptState(state) {
    if (!state) return false;
    applyingRemote = true;
    try {
      appState = state;
      /* 다른 사람이 바꾼 부서 이름·꺼 둔 메뉴도 이 화면에 바로 반영한다 */
      try { if (typeof applyDeptConfig === 'function') applyDeptConfig(); } catch (e) { /* 무시 */ }
      /* 다른 사람의 변경을 받아들일 때는 이 폰의 '실수 되돌리기' 기록을 만들지 않는다 */
      window.__bethelApplyingRemote = true;
      try { saveState(); } finally { window.__bethelApplyingRemote = false; }   /* 이 폰 저장값(오프라인 캐시)도 함께 맞춘다 */
    } finally {
      applyingRemote = false;
    }
    renderAll();
    /* 🧩👤 탭 등록·복원·선생님별 첫 화면 — 다른 기기에서 바꾼 settings 를 설정 화면 카드에도 바로 반영 */
    try { if (typeof renderSettingsTabPanel === 'function') renderSettingsTabPanel(); } catch (e) { /* 무시 */ }
    /* 👀 비담임 교사 첫 화면 — 사용자가 아직 탭을 누르지 않았으면 서버의 nonHomeroomHomeTab·hiddenTabs·teacherHomeTabs 에 맞춰 맞춘다 */
    try { if (typeof reevaluateTeacherInitialHomeTab === 'function') reevaluateTeacherInitialHomeTab(); } catch (e) { /* 무시 */ }
    /* 🔒🌐 서버가 명시적으로 켠 잠금(security.lock: true)·새 기기 승인(settings.requireDeviceApproval: true)을
       자료를 받아 온 직후 확인한다 — 기본값은 둘 다 꺼짐(2026-12-22). */
    try { if (typeof enforceRemoteAccess === 'function') enforceRemoteAccess(); } catch (e) { /* 무시 */ }
    return true;
  }

  /* ------------------------------ 상태 표시 ------------------------------ */
  /* 2026-12-23 18:15 — 밝은 흰 바탕(mast-tool-row)에서도 또렷하게 보이도록 진한 글씨 + 연한 민트/파란/주황 배경으로
     (흥국 님 캡처 : 연한 민트 배경 위 흰 글씨가 거의 안 보이던 '🟢 공유 중' 배지) */
  var PILL_CSS = [
    '.bethel-sync-pill{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:800;',
    'letter-spacing:-.2px;padding:5px 10px;border-radius:999px;border:1px solid #cbd5e1;',
    'background:#f1f5f9;color:#334155;cursor:pointer;white-space:nowrap;line-height:1.2;',
    'font-family:inherit;-webkit-tap-highlight-color:transparent}',
    '.bethel-sync-pill.live{background:#d1fae5;border-color:#5ec98f;color:#065f46;font-weight:800}',
    '.bethel-sync-pill.saving{background:#dbeafe;border-color:#93c5fd;color:#1d4ed8;font-weight:800}',
    '.bethel-sync-pill.offline{background:#ffedd5;border-color:#fdba74;color:#9a3412;font-weight:800}',
    '.bethel-sync-pill.connecting{background:#f1f5f9;border-color:#cbd5e1;color:#475569;font-weight:800}',
    '@media (max-width:519px){.bethel-sync-pill{font-size:10.5px;padding:4px 7px;letter-spacing:-.2px}}'
  ].join('');

  function timeLabel(ts) {
    try {
      return new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function installStatusPill() {
    if (document.getElementById('bethel-sync-status')) {
      statusEl = document.getElementById('bethel-sync-status');
      return;
    }
    /* 상태 알약은 보조 버튼줄에 넣는다 — 고정 머리말은 제목·모드·탭만 남겨 얇게 유지한다(2026-12-17) */
    var actions = document.querySelector('.mast-tool-row') || document.querySelector('.mast-actions');
    if (!actions) return;
    if (!document.getElementById('bethel-sync-style')) {
      var style = document.createElement('style');
      style.id = 'bethel-sync-style';
      style.textContent = PILL_CSS;
      document.head.appendChild(style);
    }
    var el = document.createElement('button');
    el.type = 'button';
    el.id = 'bethel-sync-status';
    el.className = 'bethel-sync-pill connecting';
    el.setAttribute('aria-live', 'polite');
    el.textContent = '⚪ 연결 중…';
    el.title = '링크로 들어온 모든 사람과 자료를 함께 쓰는 중입니다';
    el.onclick = function () { manualRetry(); };
    actions.insertBefore(el, actions.firstChild);
    statusEl = el;
  }

  function narrowScreen() { return (window.innerWidth || 999) < 520; }

  function setStatus(kind, err) {
    var changed = kind !== statusKind;
    statusKind = kind;
    if (err) lastError = String((err && err.message) || err);
    if (kind === 'live') lastSyncedAt = Date.now();
    if (!statusEl) installStatusPill();
    if (!statusEl) return;
    var text = '⚪ 연결 중…';
    var title = '링크로 들어온 모든 사람과 자료를 함께 쓰는 중입니다';
    var narrow = narrowScreen();
    if (kind === 'live') {
      text = narrow ? '🟢 공유 중' : '🟢 실시간 공유 중';
      title = '링크로 들어온 모든 사람이 같은 자료를 봅니다' +
        (lastSyncedAt ? ' · 마지막 동기화 ' + timeLabel(lastSyncedAt) : '') +
        ' · 눌러서 다시 연결';
    } else if (kind === 'saving') {
      text = '🔄 저장 중…';
      title = '바뀐 내용을 서버로 보내는 중입니다';
    } else if (kind === 'offline') {
      text = narrow ? '🟠 오프라인' : '🟠 오프라인 (임시 저장)';
      title = '서버에 연결하지 못해 이 폰에 먼저 저장했습니다' +
        (lastError ? ' · ' + lastError : '') +
        ' · 연결되면 자동으로 올라갑니다 · 눌러서 다시 시도';
    } else {
      text = '⚪ 연결 중…';
    }
    if (statusEl.textContent !== text) statusEl.textContent = text;
    if (statusEl.title !== title) statusEl.title = title;
    var cls = 'bethel-sync-pill ' + kind;
    if (statusEl.className !== cls) statusEl.className = cls;
    if (changed && kind === 'live' && lastSyncedAt) {
      statusEl.setAttribute('title', title);
    }
  }

  /* ------------------------------ 서버와 주고받기 ------------------------------ */
  function request(url, options) {
    var opt = options || {};
    return fetch(url, {
      method: opt.method || 'GET',
      headers: opt.headers || undefined,
      body: opt.body,
      cache: 'no-store',
      keepalive: !!opt.keepalive,
      credentials: 'omit',
      mode: 'cors'
    }).then(function (res) {
      if (!res.ok) {
        var err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return res.text();
    });
  }

  function fetchRemote(cacheBust) {
    /* 🔄 289) cacheBust=true 이면 ?t=지금시각 을 붙여 캐시를 건너뛰고 서버 값을 강제로 다시 읽는다 ([🔄 새로고침] 단추) */
    var url = STATE_URL + (cacheBust ? ('?t=' + Date.now()) : '');
    return request(url).then(function (text) {
      if (!text) return null;
      try { return JSON.parse(text); } catch (e) { throw new Error('응답을 읽지 못했습니다'); }
    });
  }

  /* 🌐 잠금 화면을 띄우기 전에 서버의 보안 설정만 가볍게 확인한다.
     이 기기에 예전에 남은 잠금 켜짐(security.lock)이 있어도 서버가 security.lock === false 이면
     1004 잠금 없이 입장한다. 서버가 lock:true 이거나 닿지 않으면 null — 잠금 화면을 그대로 둔다.
     (2026-12-22 부터 기본값이 잠금 꺼짐이라 처음 여는 기기는 잠금 화면을 띄우지 않는다.) */
  var SECURITY_URL = DB_URL + STATE_PATH + '/security.json';
  function remoteSecurity(callback) {
    var done = false;
    function finish(sec) { if (done) return; done = true; try { callback(sec); } catch (e) { /* 무시 */ } }
    try {
      request(SECURITY_URL).then(function (text) {
        var sec = null;
        try { sec = text ? JSON.parse(text) : null; } catch (e) { sec = null; }
        finish(isObj(sec) ? sec : null);
      }, function () { finish(null); });
    } catch (e) { finish(null); }
  }

  function splitPatch(body) {
    var parts = [];
    var pack = {};
    var packed = 0;
    Object.keys(body).forEach(function (key) {
      var piece = sizeOf(body[key]) + key.length + 4;
      if (packed && packed + piece > CHUNK_CHARS) {
        parts.push(pack);
        pack = {};
        packed = 0;
      }
      pack[key] = body[key];
      packed += piece;
    });
    if (Object.keys(pack).length) parts.push(pack);
    return parts;
  }

  function sendPatch(body) {
    var parts = splitPatch(body);
    var chain = Promise.resolve();
    parts.forEach(function (part) {
      chain = chain.then(function () {
        return request(STATE_URL, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(part)
        });
      });
    });
    return chain;
  }

  function readSnapshot() {
    try {
      var text = localStorage.getItem(SNAPSHOT_KEY);
      var snap = text ? JSON.parse(text) : null;
      syncedSnapshotWasLite = false;
      if (isObj(snap)) {
        if (snap.__liteStorage === true) syncedSnapshotWasLite = true;
        delete snap.__liteStorage;
        delete snap.__liteAt;
      }
      return snap;
    } catch (e) { return null; }
  }

  function liteSnapshotForStorage(state) {
    var lite = pickState(state);
    try {
      if (typeof buildLiteStateForStorage === 'function') lite = buildLiteStateForStorage(lite);
    } catch (e) { /* 무시 */ }
    lite.__liteStorage = true;
    lite.__liteAt = Date.now();
    return lite;
  }

  function saveSnapshot() {
    try {
      if (!syncedSnapshot) { localStorage.removeItem(SNAPSHOT_KEY); return; }
      try {
        localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(syncedSnapshot));
      } catch (e) {
        /* 저장 공간이 꽉 찼을 때 — 사진·첨부를 뺀 경량 스냅샷으로 남긴다(lite 표시).
           예전처럼 사진 있는 옛 스냅샷이 그대로 남아 빈 사진 칸을 삭제로 오해하는 일을 막는다. */
        syncedSnapshotWasLite = true;
        try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(liteSnapshotForStorage(syncedSnapshot))); } catch (e2) { /* 다음에 다시 */ }
      }
    } catch (e) { /* 저장 공간이 부족해도 화면은 그대로 */ }
  }

  function getClientId() {
    try {
      var saved = sessionStorage.getItem(CLIENT_KEY);
      if (saved) return saved;
      var made = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem(CLIENT_KEY, made);
      return made;
    } catch (e) {
      return 'c' + Math.random().toString(36).slice(2, 10);
    }
  }

  /* ⚡ 280) 서버 _meta(c·s·t) 확인 도구 — 오래된 탭의 통째 덮어쓰기(PATCH) 차단 */
  function fetchRemoteMeta() {
    return request(META_URL).then(function (text) {
      if (!text) return null;
      try { return JSON.parse(text); } catch (e) { return null; }
    });
  }
  /* 🚨 289) 2026-12-26 18:10 흥국 님 제보 — 18:07:05 복구 PATCH(_meta pickle_restore_1803, s=4) 뒤
     12초 뒤 다른 탭(cmy474dixjsqqa1, s=1)과 18:08:20 탭(cmy475q55a47xxq, s=1)이 옛 상태로 서버를 다시 덮었다.
     원인: 실시간 연결(SSE)이 살아 있으면(keep-alive 로 lastRemoteSignalAt 이 새로워지면) 보내기 전 서버 _meta 확인을
     건너뛰어, 그 사이 다른 기기·복구 PATCH 로 서버 _meta 가 새로워진 것을 모른 채 뒤처진 옛 상태를 그대로 보냈다.
     고침: ① 보내기 전 _meta 확인을 절대 건너뛰지 않는다(SSE 신선 신호와 무관하게 매번 확인)
           ② 서버 _meta(c·s·t)가 이 탭이 마지막으로 받아온 _meta 와 다르면(더 새로우면) — 내 마지막 PATCH 그대로인 경우 말고는 —
              전체 쓰기를 보내지 않고 차단 → 최신 자료를 먼저 pull 해 화면을 다시 맞춘다. */
  function metaSig(m) { return m ? (String(m.c == null ? '' : m.c) + '|' + String(m.s == null ? '' : m.s) + '|' + String(m.t == null ? '' : m.t)) : ''; }
  function isRemoteMetaStale(fresh, base) {
    if (!isObj(fresh)) return false;                       /* 서버에 _meta 가 없으면(빈 DB·옛 자료) 기존대로 보낸다 */
    var fSig = metaSig(fresh), bSig = base ? metaSig(base) : '';
    if (fSig === bSig) return false;                       /* 이 탭이 마지막으로 읽은 그대로 — 최신 탭 */
    if (String(fresh.c || '') === clientId && Number(fresh.s) === Number(lastSentOkSeq)) return false;   /* 내 마지막 PATCH 그대로 */
    /* 서버 _meta.t 가 이 탭이 마지막으로 받아온 _meta.t 보다 새롭거나(또는 이 탭이 아직 _meta 를 못 받았거나) → 뒤처진 탭 */
    var ft = Number(fresh.t) || 0, bt = isObj(base) ? (Number(base.t) || 0) : 0;
    if (ft > bt) return true;
    return true;                                           /* _meta 가 다르면(같은 시각·다른 작성자 포함) 보수적으로 막고 다시 받는다 */
  }
  function noteRemoteSignal() { lastRemoteSignalAt = Date.now(); }
  function remoteSignalFresh() { return !!sseOk && lastRemoteSignalAt > 0 && (Date.now() - lastRemoteSignalAt) < 30000; }   /* 참고용 — 쓰기 전 _meta 확인을 건너뛰는 데는 쓰지 않는다 */
  /* 🚨 289b) 오래된 탭이라도 '바뀐 칸 하나'만 보내는 깊은 칸(출석/<날짜>/<학생> 등)만 고쳤으면
     전체 덮어쓰기가 아니므로, 최신 자료를 먼저 pull 해 화면을 맞춘 뒤 그 칸만 최신 자료 위에 얹어 다시 보낸다.
     (두 사람이 거의 동시에 출석 체크해도 둘 다 남는다. 배열·문자열처럼 통째로 바뀌는 칸은 이 길을 쓰지 않고 blockStalePush 로 막는다) */
  function isLeafOnlyObjectDiff(keys, baseFull) {
    if (!baseFull) return false;
    if (!keys || !keys.length) return false;
    for (var i = 0; i < keys.length; i++) {
      var parts = String(keys[i]).split('/');
      if (parts.length < 2) return false;
      if (OBJECT_FIELDS.indexOf(parts[0]) < 0) return false;
    }
    return true;
  }
  function resyncThenPush() {
    staleMergedCount += 1;
    lastStaleMergedAt = Date.now();
    setStatus('live');
    /* 📥 최신 자료를 먼저 받아 화면을 맞추고, 이 탭의 아직 못 올린 변경은 onRemoteState 가 최신 자료 위에 얹어 다시 보낸다 */
    return fetchRemote().then(function (remote) {
      if (!isObj(remote) || !hasStudents(remote)) { setStatus('live'); return null; }
      try { onRemoteState(remote); } finally { /* pending local diff merged & rescheduled */ }
      setStatus('live');
      return remote;
    }, function () { scheduleRetry(); return null; });
  }
  function blockStalePush() {
    staleBlockedCount += 1;
    lastStaleBlockedAt = Date.now();
    setStatus('live');
    try { if (typeof showToast === 'function') showToast('다른 기기에서 먼저 수정되어 최신 자료를 불러왔습니다', 'warning'); } catch (e) { /* 무시 */ }
    /* 📥 원격 최신 자료를 다시 받아 화면을 갱신한다 (뒤처진 이 탭의 옛 저장값으로 서버를 덮지 않는다) */
    return fetchRemote().then(function (remote) {
      if (!isObj(remote) || !hasStudents(remote)) { setStatus('live'); return null; }
      suppressPendingOnce = true;
      try { onRemoteState(remote); } finally { suppressPendingOnce = false; }
      setStatus('live');
      return remote;
    }, function () { scheduleRetry(); return null; });
  }

  /* 아직 서버에 못 올린 내 변경(이 폰에서만 바뀐 칸).
     서버에 실제로 들어 있는 자료(serverState)를 기준으로 사진·첨부를 채워 비교하고,
     비정상적으로 크게 줄어드는 변경은 빼 버린다. */
  function pendingLocalDiff(serverState) {
    var base = syncedSnapshot || prePullBase;
    if (!base) return null;
    var basePicked = pickState(base);
    var rich = isObj(serverState) ? pickState(serverState)
      : (remoteSnapshot ? pickState(remoteSnapshot) : basePicked);
    var safeBase = protectMediaInState(rich, basePicked);
    var safeCur = protectMediaInState(rich, pickState(appState));
    var pending = diffState(safeBase, safeCur);
    return guardDiff(rich, safeCur, pending);
  }

  function schedulePush() {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      pushNow(false);
    }, PUSH_DELAY);
  }

  function pushNow(keepalive) {
    if (pushInFlight) { schedulePush(); return; }
    /* 🛡️ 서버 최초 동기화를 끝내기 전에는 이 폰의 기본값·옛 저장값을 절대 올리지 않는다 (2026-12-20) */
    if (!initialPullDone && !serverEmptyConfirmed) { pendingPushAfterPull = true; return; }
    var current = pickState(appState);
    if (!hasStudents(current) && !syncedSnapshot) return;   /* 빈 화면을 서버에 올리지는 않는다 */
    var base = syncedSnapshot || remoteSnapshot || null;
    var baseFull = base && isObj(base) ? pickState(base) : null;
    var serverFull = remoteSnapshot && isObj(remoteSnapshot) ? pickState(remoteSnapshot) : baseFull;
    if (!serverFull) serverFull = baseFull;
    var safeBase = baseFull ? protectMediaInState(serverFull, baseFull) : {};
    var safeCur = protectMediaInState(serverFull || {}, current);
    var diff = diffState(baseFull ? safeBase : null, safeCur);
    diff = guardDiff(serverFull || safeCur, safeCur, diff);
    var keys = Object.keys(diff);
    if (!keys.length) { if (statusKind !== 'offline') setStatus('live'); return; }
    /* 이번 PATCH 에 명시적 해제 허가로 통과한 visitations 변경이 들어 있으면, 서버로 나간 뒤 소비한다 */
    var explicitVisPush = Object.prototype.hasOwnProperty.call(diff, 'visitations') && explicitVisDeleteFlagOn();

    var pushed = baseFull ? clone(safeBase) : {};
    applyDiff(pushed, diff);

    pushInFlight = true;
    setStatus('saving');
    /* ⚡ 280 · 🚨 289) 보내기 직전에 서버 _meta 를 먼저 확인 — 이 탭이 마지막으로 읽은 _meta 와 다르면(뒤처진 옛 탭) 쓰기를 거부한다.
       🚨 289) SSE 신선 신호(keep-alive 포함)로 이 확인을 건너뛰지 않는다 — 항상 서버 _meta(c·s·t)를 읽어 비교하고,
       서버가 더 새로우면 전체 쓰기를 차단한 뒤 최신 자료를 먼저 pull(blockStalePush) 한다. */
    var baseMeta = (remoteSnapshot && isObj(remoteSnapshot._meta)) ? remoteSnapshot._meta : null;
    fetchRemoteMeta().then(function (freshMeta) {
      if (isRemoteMetaStale(freshMeta, baseMeta)) {
        pushInFlight = false;
        /* 🚨 289b) 바뀐 깊은 칸 하나(출석/<날짜>/<학생> 등)만 고친 동시 편집이면 — 최신을 먼저 pull 해 맞춘 뒤 그 칸만 다시 보낸다.
           그 밖(전체 덮어쓰기·배열·문자열 통째 쓰기)은 절대 보내지 않고 차단한다. */
        if (isLeafOnlyObjectDiff(keys, baseFull) && remoteSnapshot) {
          resyncThenPush();
          return;
        }
        blockStalePush();
        return;
      }
      seq = Math.max(seq + 1, (Number(freshMeta && freshMeta.s) || 0) + 1);
      var meta = { c: clientId, s: seq, t: Date.now() };
      var body = {};
      keys.forEach(function (p) { body[p] = diff[p]; });
      body._meta = meta;
      return sendPatch(body).then(function () {
        pushInFlight = false;
        /* 서버 PATCH 가 실제로 끝난 뒤에만 명시적 해제 허가를 소비한다(실패하면 남아 있어 재시도에 쓴다) */
        if (explicitVisPush) consumeExplicitVisDeleteFlag();
        lastSentOkSeq = seq;
        noteRemoteSignal();
        stateEpoch += 1;
        syncedSnapshot = pickState(pushed);
        remoteSnapshot = clone(pushed);
        remoteSnapshot._meta = meta;
        saveSnapshot();
        clearMediaMarks();
        setStatus('live');
        announceFirstSync();
        /* 보내는 사이에 또 바뀌었으면 한 번 더 */
        var again = diffState(syncedSnapshot, pickState(appState));
        if (Object.keys(again).length) schedulePush();
      }, function (err) {
        pushInFlight = false;
        setStatus('offline', err);
        /* 명시적 심방 해제가 실패하면 15초 허가가 살아 있는 동안은 짧게 다시 시도해 재시도로 마무리되게 한다 */
        scheduleRetry((explicitVisPush && explicitVisDeleteFlagOn()) ? 2500 : undefined);
      });
    }, function (err) {
      /* _meta 확인 자체가 안 되면(연결 불안정) 보내지 않고 다음에 다시 시도한다 */
      pushInFlight = false;
      setStatus('offline', err);
      scheduleRetry((explicitVisPush && explicitVisDeleteFlagOn()) ? 2500 : undefined);
    });
  }

  function announceFirstSync() {
    if (firstSyncDone) return;
    firstSyncDone = true;
    /* 🔕 275) 정상 연결 안내 토스트는 띄우지 않는다 — 실제 연결 실패·오프라인 경고만 그대로 보여 준다 */
    try { console.info('[실시간 공유] 연결되었습니다. 링크로 들어온 모든 사람이 같은 자료를 봅니다.'); } catch (e) { /* 무시 */ }
  }

  /* 서버 내용을 받아들인다 — 아직 못 올린 내 변경은 그 위에 얹는다 */
  function onRemoteState(remote) {
    if (!isObj(remote)) return;
    /* 내가 보낸 옛 번호(_meta.s)로 돌아온 응답은 늦게 도착한 옛 echo 이므로 무시한다 */
    var rm = remote._meta;
    if (isObj(rm) && rm.c === clientId && typeof rm.s === 'number' && rm.s < lastSentOkSeq) {
      if (!pushInFlight && statusKind !== 'saving') setStatus('live');
      return;
    }
    var state = remoteToState(remote);
    if (!state) return;
    initialPullDone = true;
    serverEmptyConfirmed = false;
    noteRemoteSignal();
    var pending = suppressPendingOnce ? null : pendingLocalDiff(state);
    var candidate = clone(state);
    if (pending) applyDiff(candidate, pending);

    var currentJson = canonJson(pickState(appState));
    var candidateJson = canonJson(pickState(candidate));
    /* 🧩 탭 등록·복원 — pickState 밖(settings.hiddenTabs·settings.customTabs)만 바뀐 경우도 화면에 반영한다 */
    var currentHiddenTabs = JSON.stringify((appState && appState.settings && Array.isArray(appState.settings.hiddenTabs)) ? appState.settings.hiddenTabs : []);
    var candidateHiddenTabs = JSON.stringify((candidate && candidate.settings && Array.isArray(candidate.settings.hiddenTabs)) ? candidate.settings.hiddenTabs : []);
    var currentCustomTabs = JSON.stringify((appState && appState.settings && Array.isArray(appState.settings.customTabs)) ? appState.settings.customTabs : []);
    var candidateCustomTabs = JSON.stringify((candidate && candidate.settings && Array.isArray(candidate.settings.customTabs)) ? candidate.settings.customTabs : []);
    /* 👀 비담임 교사 첫 화면 설정(nonHomeroomHomeTab)만 바뀐 경우도 화면에 반영한다 */
    var currentNhHome = (appState && appState.settings) ? String(appState.settings.nonHomeroomHomeTab || '') : '';
    var candidateNhHome = (candidate && candidate.settings) ? String(candidate.settings.nonHomeroomHomeTab || '') : '';
    /* 👤 선생님별 첫 화면 개별 지정(teacherHomeTabs)만 바뀐 경우도 화면에 반영한다 */
    var currentTeacherTabs = teacherHomeTabsSig(appState && appState.settings);
    var candidateTeacherTabs = teacherHomeTabsSig(candidate && candidate.settings);
    /* ✏️ 239) 수정·삭제 권한 지정(editDeleteAllowed)만 바뀐 경우도 화면에 반영한다 */
    var currentEdAllow = editDeleteAllowedSig(appState && appState.settings);
    var candidateEdAllow = editDeleteAllowedSig(candidate && candidate.settings);
    var oldRemote = JSON.stringify(remoteSnapshot);
    remoteSnapshot = clone(remote);
    syncedSnapshot = pickState(state);       /* 서버에 실제로 들어 있는 것 */
    prePullBase = null;
    pendingPushAfterPull = false;
    saveSnapshot();

    if (candidateJson === currentJson && currentHiddenTabs === candidateHiddenTabs && currentCustomTabs === candidateCustomTabs && currentNhHome === candidateNhHome && currentTeacherTabs === candidateTeacherTabs && currentEdAllow === candidateEdAllow) {
      setStatus('live');
      if (pending && Object.keys(pending).length) schedulePush();
      return;
    }
    adoptState(candidate);
    setStatus('live');
    announceFirstSync();
    if (pending && Object.keys(pending).length) schedulePush();
    if (oldRemote !== JSON.stringify(remote)) { /* 화면은 위에서 이미 다시 그렸다 */ }
  }

  /* Firebase 스트림 한 줄은 { "path": "/", "data": ... } 모양이다.
     (patch 는 data 안에 "바뀐 칸 경로 → 값" 을 담아 보낸다) */
  function parseStreamEvent(text) {
    var obj = null;
    try { obj = text ? JSON.parse(text) : null; } catch (e) { return null; }
    if (obj === null || obj === undefined) return null;
    if (isObj(obj) && Object.prototype.hasOwnProperty.call(obj, 'path') &&
        Object.prototype.hasOwnProperty.call(obj, 'data')) {
      return { path: String(obj.path == null ? '/' : obj.path), data: obj.data };
    }
    return { path: '/', data: obj };   /* 경로 없이 값만 오는 서버도 받아 준다 */
  }

  function relPath(path) { return String(path == null ? '' : path).replace(/^\/+/, '').replace(/\/+$/, ''); }

  function onSSEPut(text) {
    var ev = parseStreamEvent(text);
    if (!ev) return;
    var base = relPath(ev.path);
    var next;
    if (!base) {
      if (!isObj(ev.data)) return;
      next = clone(ev.data);
    } else {
      next = clone(remoteSnapshot || {});
      setPath(next, base, ev.data);
    }
    var meta = next._meta;
    remoteSnapshot = next;
    if (meta && meta.c === clientId) {   /* 내가 방금 올린 것이 되돌아온 것 */
      if (!pushInFlight && statusKind !== 'saving') setStatus('live');
      return;
    }
    onRemoteState(next);
  }

  function onSSEPatch(text) {
    var ev = parseStreamEvent(text);
    if (!ev || !isObj(ev.data)) return;
    var base = relPath(ev.path);
    var next = clone(remoteSnapshot || {});
    var touchesSettings = false;
    Object.keys(ev.data).forEach(function (p) {
      var path = base ? base + '/' + relPath(p) : relPath(p);
      if (path) setPath(next, path, ev.data[p]);
      /* 🧩 탭 표시/숨김(삭제) 등 settings 는 _meta 를 올리지 않고 따로 PATCH 하므로
         내 _meta 가 남아 있어도 내 것으로 넘기지 않고 화면에 반영한다 */
      if (path === 'settings' || path.indexOf('settings/') === 0) touchesSettings = true;
    });
    var meta = next._meta;
    remoteSnapshot = next;
    if (!touchesSettings && meta && meta.c === clientId) {
      if (!pushInFlight && statusKind !== 'saving') setStatus('live');
      return;
    }
    onRemoteState(next);
  }

  function closeSSE() {
    if (es) {
      try { es.close(); } catch (e) { /* 무시 */ }
      es = null;
    }
    sseOk = false;
  }

  function connectSSE() {
    if (typeof EventSource === 'undefined') return;
    closeSSE();
    try {
      es = new EventSource(STATE_URL);
    } catch (e) {
      return;
    }
    es.addEventListener('open', function () { sseOk = true; noteRemoteSignal(); });
    es.addEventListener('put', function (ev) { noteRemoteSignal(); onSSEPut(ev && ev.data); });
    es.addEventListener('patch', function (ev) { noteRemoteSignal(); onSSEPatch(ev && ev.data); });
    es.addEventListener('keep-alive', function () { sseOk = true; noteRemoteSignal(); });
    es.addEventListener('cancel', function () { closeSSE(); scheduleRetry(); });
    es.addEventListener('auth_revoked', function () { closeSSE(); setStatus('offline'); });
    es.onerror = function () {
      var wasOk = sseOk;
      closeSSE();
      if (wasOk || statusKind !== 'offline') setStatus(statusKind === 'saving' ? 'saving' : 'offline');
      scheduleRetry();
    };
  }

  function scheduleRetry(delay) {
    if (retryTimer) return;
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      refresh();
    }, delay === undefined ? RETRY_MS : delay);
  }

  /* 서버 내용을 다시 확인하고, 밀린 변경이 있으면 올린다 */
  function refresh() {
    if (pushInFlight) return;
    var epochAtStart = stateEpoch;
    fetchRemote().then(function (remote) {
      if (remote && isObj(remote)) noteRemoteSignal();
      if (epochAtStart !== stateEpoch) {
        /* 이 GET 을 보낸 뒤 내 PATCH 가 성공했다 — 방금 응답은 PATCH 전 옛 서버 모습일 수 있으니 버리고 다시 받는다 */
        refresh();
        return;
      }
      if (!isObj(remote) || !hasStudents(remote)) {
        initialPullDone = true;
        serverEmptyConfirmed = true;
        if (hasStudents(pickState(appState))) pushNow(false);
        else setStatus('live');
        return;
      }
      if (!initialPullDone) initialPullDone = true;
      if (remoteSnapshot && canonJson(remote) === canonJson(remoteSnapshot)) {
        setStatus('live');
        var pending = pendingLocalDiff();
        if (pending && Object.keys(pending).length) schedulePush();
        return;
      }
      onRemoteState(remote);
    }, function (err) {
      setStatus('offline', err);
      scheduleRetry(RETRY_MS * 1.5);
    });
  }

  /* 🔄 서버의 최신 스냅샷을 간격 제한 없이 곧바로 다시 받아 화면에 반영한다.
     아이폰 BFCache(뒤로 가기·앱 다시 열기)로 되살아난 화면이나 탭 전환 직후 옛 화면이 남지 않게 한다 (2026-12-21). */
  function pullNow() {
    /* 🔄 289) Promise 를 돌려준다 — [🔄 새로고침] 단추가 최신 자료를 다 받은 뒤 결과를 알 수 있게.
       ?t=지금시각 으로 캐시를 건너뛰고 서버 값을 강제로 다시 읽는다. 성공하면 받은 원격 자료, 실패하면 null 로 끝난다. */
    if (!started) return Promise.resolve(null);
    if (pushInFlight) {
      return new Promise(function (resolve) {
        setTimeout(function () { pullNow().then(resolve); }, 350);
      });
    }
    var epochAtStart = stateEpoch;
    return fetchRemote(true).then(function (remote) {
      if (remote && isObj(remote)) noteRemoteSignal();
      if (epochAtStart !== stateEpoch) {
        /* 이 GET 을 보낸 뒤 내 PATCH 가 성공했다 — 옛 응답으로 화면을 되돌리지 않고 새로 받는다 */
        return pullNow();
      }
      if (!isObj(remote) || !hasStudents(remote)) {
        initialPullDone = true;
        serverEmptyConfirmed = true;
        if (hasStudents(pickState(appState))) pushNow(false);
        else setStatus('live');
        return remote;
      }
      initialPullDone = true;
      onRemoteState(remote);
      setStatus('live');
      if (!sseOk) connectSSE();
      return remote;
    }, function (err) {
      setStatus('offline', err);
      scheduleRetry(RETRY_MS * 1.5);
      return null;
    });
  }

  function manualRetry() {
    setStatus('connecting');
    lastError = '';
    refresh();
    setTimeout(function () { if (!sseOk) connectSSE(); }, 500);
  }

  /* ------------------------------ 시작 ------------------------------ */
  function onSave() {
    if (!started || applyingRemote) return;
    /* 🛡️ 서버 최초 동기화 전에는 올리지 않는다 — 기본값(88명)이 서버 자료를 덮지 않게 (2026-12-20) */
    if (!initialPullDone && !serverEmptyConfirmed) { pendingPushAfterPull = true; return; }
    if (!syncedSnapshot) { pushNow(false); return; }   /* 아직 한 번도 못 맞춘 폰 */
    schedulePush();
  }

  function onFirstFetch(remote) {
    if (!isObj(remote) || !hasStudents(remote)) {
      /* 서버가 비어 있다 — 이 폰의 자료(흥국 님 저장값)를 처음으로 올린다 */
      serverEmptyConfirmed = true;
      initialPullDone = true;
      remoteSnapshot = null;
      syncedSnapshot = null;
      if (hasStudents(pickState(appState))) pushNow(false);
      else setStatus('live');
      return;
    }
    initialPullDone = true;
    onRemoteState(remote);
    setStatus('live');
    connectSSE();
  }

  function start() {
    if (started) return;
    /* 🔒 잠금 화면이 떠 있는 동안에는 서버 자료를 받아 오지 않는다.
       잠금을 풀면 앱이 다시 BethelSync.start() 를 부른다. */
    try {
      if (typeof lockShouldShow === 'function' && lockShouldShow()) return;
    } catch (e) { /* 무시 */ }
    /* 🔐 처음 쓰는 폰이 부장님·목사님 승인을 기다리는 동안에는 서버 자료를 받거나 올리지 않는다.
       승인되면 passDeviceGate 가 다시 BethelSync.start() 를 부른다. */
    try {
      if (typeof deviceBlockingEntry === 'function' && deviceBlockingEntry()) return;
    } catch (e) { /* 무시 */ }
    started = true;
    clientId = getClientId();
    installStatusPill();
    setStatus('connecting');
    syncedSnapshot = readSnapshot();
    if (syncedSnapshot && !isObj(syncedSnapshot)) syncedSnapshot = null;
    /* 최초 동기화 전에 이 폰이 들고 있던 상태 — 동기화가 끝나기 전에 고친 칸만 서버 위에 얹으려고 찍어 둔다 */
    prePullBase = (typeof appState !== 'undefined' && appState) ? pickState(appState) : null;

    fetchRemote().then(onFirstFetch, function (err) {
      setStatus('offline', err);
      connectSSE();          /* 실시간 연결도 한 번 시도해 본다 */
      scheduleRetry(RETRY_MS);
    });

    connectSSE();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(function () {
      if (document.visibilityState === 'visible') refresh();
    }, POLL_MS);
    if (flushTimer) clearInterval(flushTimer);
    flushTimer = setInterval(flushTick, 700);

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        pullNow();
        if (!sseOk) connectSSE();
      }
    });
    /* 📱 아이폰 사파리·카톡 안쪽 창에서 뒤로 가기·앱 다시 열기로 BFCache 복원(pageshow.persisted)돼도
       곧바로 최신 서버 스냅샷을 다시 받아 그린다 (2026-12-21) */
    window.addEventListener('pageshow', function (e) {
      if (!(e && e.persisted)) return;   /* 처음 열 때는 start() 의 fetchRemote 가 이미 최신 스냅샷을 받는다 */
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      closeSSE();
      pullNow();
    });
    window.addEventListener('online', function () { manualRetry(); });
    window.addEventListener('resize', function () { if (statusKind) setStatus(statusKind); });
    window.addEventListener('pagehide', function () {
      try { pushNow(true); } catch (e) { /* 무시 */ }
    });
  }

  return {
    start: start,
    onSave: onSave,
    remoteSecurity: remoteSecurity,
    flushRender: function () { if (pendingRender) setTimeout(flushTick, 60); },
    refresh: refresh,
    pullNow: pullNow,
    status: function () { return statusKind; },
    debug: function () {
      return {
        clientId: clientId, status: statusKind, sse: sseOk, lastError: lastError,
        synced: !!syncedSnapshot, remote: !!remoteSnapshot, lastSyncedAt: lastSyncedAt,
        initialPullDone: initialPullDone, serverEmpty: serverEmptyConfirmed,
        snapshotLite: syncedSnapshotWasLite, lastBlocked: lastBlocked,
        stateEpoch: stateEpoch,
        staleBlocked: staleBlockedCount, lastStaleBlockedAt: lastStaleBlockedAt,
        staleMerged: staleMergedCount, lastStaleMergedAt: lastStaleMergedAt,
        remoteMeta: (remoteSnapshot && isObj(remoteSnapshot._meta)) ? remoteSnapshot._meta : null,
        explicitVisUntil: (function () { try { return Number(window._bethelExplicitVisDeleteUntil || 0); } catch (e) { return 0; } })()
      };
    }
  };
})();

/* 원래 함수에 실시간 공유를 덧붙인다 — 시작 직후·저장 직후·창을 닫을 때 */
(function () {
  var originalBoot = boot;
  boot = function () {
    var result = originalBoot.apply(this, arguments);
    try { BethelSync.start(); } catch (e) { /* 공유가 실패해도 앱은 그대로 쓴다 */ }
    return result;
  };
  var originalSaveState = saveState;
  saveState = function () {
    var ok = originalSaveState.apply(this, arguments);
    if (ok !== false) {
      try { BethelSync.onSave(); } catch (e) { /* 무시 */ }
    }
    return ok;
  };
  var originalCloseModal = closeModal;
  closeModal = function (id) {
    var result = originalCloseModal.apply(this, arguments);
    try { BethelSync.flushRender(); } catch (e) { /* 무시 */ }
    return result;
  };
})();
