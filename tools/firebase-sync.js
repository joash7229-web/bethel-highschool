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
    'polls', 'pastorComments', 'tabOrder', 'mediaGallery', 'prayerRequests'];
  var OBJECT_FIELDS = ['attendance', 'teacherAttendance', 'reportNotes', 'security', 'budgets', 'budgetPlans', 'carryovers'];
  /* 값이 없을 수 있는 칸 — 서버에 없으면 null 로 두어 빈 값을 올리지 않는다 */
  var NULLABLE_OBJECT_FIELDS = ['notice'];
  var STRING_FIELDS = ['lastTeacherName', 'deptName', 'instaProfile', 'cafeUrl'];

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

  /* ------------------------------ 작은 도구 ------------------------------ */
  function clone(value) { return value === undefined || value === null ? value : JSON.parse(JSON.stringify(value)); }
  function isObj(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
  function sizeOf(value) { try { return JSON.stringify(value).length; } catch (e) { return 0; } }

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
    if (JSON.stringify(b) !== JSON.stringify(c)) out[path] = c;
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
    return out;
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
      pastorComments: normalizePastorComments(remote.pastorComments),
      tabOrder: normalizeTabOrder(remote.tabOrder),
      mediaGallery: normalizeMediaGallery(remote.mediaGallery),
      instaProfile: normalizeInstaProfile(remote.instaProfile),
      cafeUrl: normalizeCafeUrl(remote.cafeUrl),
      prayerRequests: normalizePrayerRequests(remote.prayerRequests),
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
      else if (t === 'chat') { if (typeof renderChatTab === 'function') renderChatTab(); }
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
    return true;
  }

  /* ------------------------------ 상태 표시 ------------------------------ */
  var PILL_CSS = [
    '.bethel-sync-pill{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;',
    'letter-spacing:-.2px;padding:5px 9px;border-radius:999px;border:1px solid rgba(255,255,255,.22);',
    'background:rgba(255,255,255,.1);color:#dbe3f0;cursor:pointer;white-space:nowrap;line-height:1.2;',
    'font-family:inherit;-webkit-tap-highlight-color:transparent}',
    '.bethel-sync-pill.live{background:rgba(72,187,128,.2);border-color:rgba(110,214,160,.55);color:#c7f2da}',
    '.bethel-sync-pill.saving{background:rgba(120,158,246,.22);border-color:rgba(150,180,255,.6);color:#dbe6ff}',
    '.bethel-sync-pill.offline{background:rgba(226,158,60,.22);border-color:rgba(240,183,101,.6);color:#ffe0b0}',
    '.bethel-sync-pill.connecting{background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.22);color:#cfd8e8}',
    '@media (max-width:519px){.bethel-sync-pill{font-size:10px;padding:4px 6px;letter-spacing:-.3px}}'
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

  function fetchRemote() {
    return request(STATE_URL).then(function (text) {
      if (!text) return null;
      try { return JSON.parse(text); } catch (e) { throw new Error('응답을 읽지 못했습니다'); }
    });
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
      return text ? JSON.parse(text) : null;
    } catch (e) { return null; }
  }

  function saveSnapshot() {
    try {
      if (syncedSnapshot) localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(syncedSnapshot));
      else localStorage.removeItem(SNAPSHOT_KEY);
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

  /* 아직 서버에 못 올린 내 변경(이 폰에서만 바뀐 칸) */
  function pendingLocalDiff() {
    if (!syncedSnapshot) return null;
    return diffState(syncedSnapshot, pickState(appState));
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
    var current = pickState(appState);
    if (!hasStudents(current) && !syncedSnapshot) return;   /* 빈 화면을 서버에 올리지는 않는다 */
    var base = syncedSnapshot || remoteSnapshot || null;
    var useBase = base && isObj(base) ? base : null;
    var diff = diffState(useBase, current);
    var keys = Object.keys(diff);
    if (!keys.length) { if (statusKind !== 'offline') setStatus('live'); return; }

    seq += 1;
    var meta = { c: clientId, s: seq, t: Date.now() };
    var body = {};
    keys.forEach(function (p) { body[p] = diff[p]; });
    body._meta = meta;

    var pushed = useBase ? clone(useBase) : {};
    applyDiff(pushed, diff);

    pushInFlight = true;
    setStatus('saving');
    sendPatch(body).then(function () {
      pushInFlight = false;
      syncedSnapshot = pickState(pushed);
      remoteSnapshot = clone(pushed);
      remoteSnapshot._meta = meta;
      saveSnapshot();
      setStatus('live');
      announceFirstSync();
      /* 보내는 사이에 또 바뀌었으면 한 번 더 */
      var again = diffState(syncedSnapshot, pickState(appState));
      if (Object.keys(again).length) schedulePush();
    }, function (err) {
      pushInFlight = false;
      setStatus('offline', err);
      scheduleRetry();
    });
  }

  function announceFirstSync() {
    if (firstSyncDone) return;
    firstSyncDone = true;
    try {
      showToast('실시간 공유에 연결되었습니다. 링크로 들어온 모든 사람이 같은 자료를 봅니다.');
    } catch (e) { /* 무시 */ }
  }

  /* 서버 내용을 받아들인다 — 아직 못 올린 내 변경은 그 위에 얹는다 */
  function onRemoteState(remote) {
    if (!isObj(remote)) return;
    var state = remoteToState(remote);
    if (!state) return;
    var pending = pendingLocalDiff();
    var candidate = clone(state);
    if (pending) applyDiff(candidate, pending);

    var currentJson = JSON.stringify(pickState(appState));
    var candidateJson = JSON.stringify(pickState(candidate));
    var oldRemote = JSON.stringify(remoteSnapshot);
    remoteSnapshot = clone(remote);
    syncedSnapshot = pickState(state);       /* 서버에 실제로 들어 있는 것 */
    saveSnapshot();

    if (candidateJson === currentJson) {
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
    Object.keys(ev.data).forEach(function (p) {
      var path = base ? base + '/' + relPath(p) : relPath(p);
      if (path) setPath(next, path, ev.data[p]);
    });
    var meta = next._meta;
    remoteSnapshot = next;
    if (meta && meta.c === clientId) {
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
    es.addEventListener('open', function () { sseOk = true; });
    es.addEventListener('put', function (ev) { onSSEPut(ev && ev.data); });
    es.addEventListener('patch', function (ev) { onSSEPatch(ev && ev.data); });
    es.addEventListener('keep-alive', function () { sseOk = true; });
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
    fetchRemote().then(function (remote) {
      if (!isObj(remote) || !hasStudents(remote)) {
        if (hasStudents(pickState(appState))) pushNow(false);
        else setStatus('live');
        return;
      }
      if (remoteSnapshot && JSON.stringify(remote) === JSON.stringify(remoteSnapshot)) {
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

  function manualRetry() {
    setStatus('connecting');
    lastError = '';
    refresh();
    setTimeout(function () { if (!sseOk) connectSSE(); }, 500);
  }

  /* ------------------------------ 시작 ------------------------------ */
  function onSave() {
    if (!started || applyingRemote) return;
    if (!syncedSnapshot) { pushNow(false); return; }   /* 아직 한 번도 못 맞춘 폰 */
    schedulePush();
  }

  function onFirstFetch(remote) {
    if (!isObj(remote) || !hasStudents(remote)) {
      /* 서버가 비어 있다 — 이 폰의 자료(흥국 님 저장값)를 처음으로 올린다 */
      remoteSnapshot = null;
      syncedSnapshot = null;
      if (hasStudents(pickState(appState))) pushNow(false);
      else setStatus('live');
      return;
    }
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
        refresh();
        if (!sseOk) connectSSE();
      }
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
    flushRender: function () { if (pendingRender) setTimeout(flushTick, 60); },
    refresh: refresh,
    status: function () { return statusKind; },
    debug: function () {
      return {
        clientId: clientId, status: statusKind, sse: sseOk, lastError: lastError,
        synced: !!syncedSnapshot, remote: !!remoteSnapshot, lastSyncedAt: lastSyncedAt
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
