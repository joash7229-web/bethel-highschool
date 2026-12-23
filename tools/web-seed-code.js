/* ------------------------------ 웹 주소 기본값 ------------------------------ */
/* 이 화면을 처음 여는 사람(폰에 저장값이 없는 사람)에게 보이는 기본 데이터는
   흥국 님 미니앱 저장값 그대로다. <script id="seed-state"> 에 들어 있고,
   tools/seed-state.json 을 고쳐 tools/bake-seed.py 로 다시 채운다. */
function cloneJson(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }

function readSeedState() {
  if (readSeedState.cache !== undefined) return readSeedState.cache;
  let seed = null;
  try {
    const el = document.getElementById('seed-state');
    seed = el && el.textContent ? JSON.parse(el.textContent) : null;
  } catch (e) { seed = null; }
  if (!seed || !Array.isArray(seed.students) || !seed.students.length) seed = null;
  readSeedState.cache = seed;
  return seed;
}

function markSeedApplied() {
  try { localStorage.setItem(SEED_MARK_KEY, '1'); } catch (e) { /* 무시 */ }
}

/* 저장값이 전혀 없는 폰에 처음 보여 줄 상태 — 흥국 님 저장값 */
function buildSeedState(deletedEvents) {
  const seed = readSeedState();
  if (!seed) return buildFactoryState(deletedEvents);
  const src = cloneJson(seed);
  return {
    deptName: normalizeDeptName(src.deptName),
    hiddenTabs: normalizeHiddenTabs(src.hiddenTabs),
    classes: normalizeClasses(src.classes),
    students: normalizeStudents(src.students),
    attendance: src.attendance || {},
    visitations: Array.isArray(src.visitations) ? src.visitations : [],
    teacherVisitations: Array.isArray(src.teacherVisitations) ? src.teacherVisitations : [],
    events: filterByTombstones(Array.isArray(src.events) ? src.events
      : (deletedEvents.length ? [] : createInitialEvents()), deletedEvents),
    announcements: Array.isArray(src.announcements) ? src.announcements : createInitialAnnouncements(),
    notice: normalizeNotice(src.notice),
    teachers: normalizeTeachers(src.teachers),
    teacherAttendance: normalizeTeacherAttendance(src.teacherAttendance),
    meetings: normalizeMeetings(src.meetings),
    offerings: normalizeOfferings(src.offerings),
    evangelism: normalizeEvangelism(src.evangelism),
    bulletins: normalizeBulletins(src.bulletins),
    ledger: normalizeLedger(src.ledger),
    duty: normalizeDuty(src.duty),
    budgets: normalizeBudgets(src.budgets),
    budgetPlans: normalizeBudgetPlans(src.budgetPlans),
    carryovers: normalizeCarryovers(src.carryovers),
    reportNotes: normalizeReportNotes(src.reportNotes),
    polls: normalizePolls(src.polls),
    classNotes: normalizeClassNotes(src.classNotes),
    tabOrder: normalizeTabOrder(src.tabOrder),
    mediaGallery: normalizeMediaGallery(src.mediaGallery),
    instaProfile: normalizeInstaProfile(src.instaProfile),
    cafeUrl: normalizeCafeUrl(src.cafeUrl),
    lifeUrl: (typeof normalizeLifeUrl === 'function') ? normalizeLifeUrl(src.lifeUrl) : '',
    prayerRequests: normalizePrayerRequests(src.prayerRequests),
    pastorWord: (typeof normalizePastorWord === 'function') ? normalizePastorWord(src.pastorWord) : null,
    deletedEvents: deletedEvents,
    lastTeacherName: src.lastTeacherName || '',
    security: normalizeSecurity(src.security)
  };
}

/* 전체 초기화 때 돌아가는 빈 상태 — 9개 반 · 88명, 교사·헌금 기록 없음 */
function buildFactoryState(deletedEvents) {
  return {
    deptName: DEFAULT_DEPT_NAME,
    hiddenTabs: [],
    classes: createInitialClasses(),
    students: createInitialStudents(),
    attendance: {},
    visitations: [],
    teacherVisitations: [],
    events: filterByTombstones(createInitialEvents(), deletedEvents),
    announcements: createInitialAnnouncements(),
    notice: null,
    teachers: [],
    teacherAttendance: {},
    meetings: [],
    offerings: [],
    evangelism: [],
    bulletins: [],
    ledger: [],
    duty: [],
    budgets: {},
    budgetPlans: {},
    carryovers: {},
    reportNotes: {},
    polls: [],
    classNotes: [],
    tabOrder: TAB_ORDER_DEFAULT.slice(),
    mediaGallery: [],
    instaProfile: '',
    cafeUrl: '',
    lifeUrl: '',
    prayerRequests: [],
    pastorWord: (typeof normalizePastorWord === 'function') ? normalizePastorWord(null) : null,
    deletedEvents: deletedEvents,
    lastTeacherName: '',
    security: normalizeSecurity(null)
  };
}

/* 반·교사·신상 어느 것도 건드리지 않은 빈 화면인지 (오늘 이 주소를 먼저 열어 둔 폰) */
function looksUntouchedState(state) {
  const empty = function (v) { return !Array.isArray(v) || v.length === 0; };
  if (!empty(state.teachers) || !empty(state.offerings) || !empty(state.visitations) ||
      !empty(state.teacherVisitations) || !empty(state.meetings) || !empty(state.bulletins) || !empty(state.evangelism)) return false;
  if (state.classes.some(function (c) { return c && (c.teacher || c.teacherPhone); })) return false;
  return !state.students.some(function (s) {
    return s && (s.phone || s.parentPhone || s.birth || s.school || s.address || s.memo);
  });
}

/* 빈 화면에만 흥국 님 저장값을 더한다 — 이미 있는 값은 지우지 않는다 */
function mergeSeedInto(state, seed) {
  if (!state || !seed) return;
  const has = function (v) { return Array.isArray(v) && v.length > 0; };
  if (has(seed.teachers)) state.teachers = normalizeTeachers(cloneJson(seed.teachers));
  if (has(seed.offerings)) state.offerings = normalizeOfferings(cloneJson(seed.offerings));
  if (has(seed.evangelism)) state.evangelism = normalizeEvangelism(cloneJson(seed.evangelism));
  if (has(seed.visitations)) state.visitations = cloneJson(seed.visitations);
  if (has(seed.teacherVisitations)) state.teacherVisitations = cloneJson(seed.teacherVisitations);
  if (has(seed.meetings)) state.meetings = normalizeMeetings(cloneJson(seed.meetings));
  if (has(seed.bulletins)) state.bulletins = normalizeBulletins(cloneJson(seed.bulletins));
  if (has(seed.ledger)) state.ledger = normalizeLedger(cloneJson(seed.ledger));
  if (seed.budgets && typeof seed.budgets === 'object' && !has(Object.keys(state.budgets || {}))) {
    state.budgets = normalizeBudgets(cloneJson(seed.budgets));
  }
  if (has(seed.duty)) state.duty = normalizeDuty(cloneJson(seed.duty));
  if (seed.budgetPlans && typeof seed.budgetPlans === 'object' && !has(Object.keys(state.budgetPlans || {}))) {
    state.budgetPlans = normalizeBudgetPlans(cloneJson(seed.budgetPlans));
  }
  if (seed.carryovers && typeof seed.carryovers === 'object' && !has(Object.keys(state.carryovers || {}))) {
    state.carryovers = normalizeCarryovers(cloneJson(seed.carryovers));
  }
  if (seed.reportNotes && !has(Object.keys(state.reportNotes || {}))) {
    state.reportNotes = normalizeReportNotes(cloneJson(seed.reportNotes));
  }
  if (seed.teacherAttendance && !has(Object.keys(state.teacherAttendance || {}))) {
    state.teacherAttendance = normalizeTeacherAttendance(cloneJson(seed.teacherAttendance));
  }
  if (has(seed.mediaGallery) && !has(state.mediaGallery)) state.mediaGallery = normalizeMediaGallery(cloneJson(seed.mediaGallery));
  if (!String(state.instaProfile || '').trim() && String(seed.instaProfile || '').trim()) state.instaProfile = normalizeInstaProfile(seed.instaProfile);
  if (!String(state.cafeUrl || '').trim() && String(seed.cafeUrl || '').trim()) state.cafeUrl = normalizeCafeUrl(seed.cafeUrl);
  if (has(seed.prayerRequests) && !has(state.prayerRequests)) state.prayerRequests = normalizePrayerRequests(cloneJson(seed.prayerRequests));
  /* 주일 출결 : 비어 있는 칸만 채운다( 누군가 체크한 것은 그대로 ) */
  Object.keys(seed.attendance || {}).forEach(function (date) {
    const day = seed.attendance[date] || {};
    const ids = Object.keys(day).filter(function (id) {
      const rec = day[id] || {};
      return rec && (rec.status || rec.note);
    });
    if (!ids.length) return;
    if (!state.attendance[date]) state.attendance[date] = {};
    ids.forEach(function (id) {
      if (!state.attendance[date][id]) state.attendance[date][id] = cloneJson(day[id]);
    });
  });
  /* 학생 신상 : 비어 있는 칸만 채운다 */
  const seedStudents = {};
  (seed.students || []).forEach(function (s) { if (s && s.id) seedStudents[s.id] = s; });
  const fields = ['phone', 'parentPhone', 'birth', 'school', 'address', 'memo'];
  state.students.forEach(function (s) {
    const src = seedStudents[s.id];
    if (!src) return;
    fields.forEach(function (k) {
      if (!String(s[k] == null ? '' : s[k]).trim() && String(src[k] == null ? '' : src[k]).trim()) s[k] = src[k];
    });
    if ((!s.officerRoles || !s.officerRoles.length) && src.officerRoles && src.officerRoles.length) {
      s.officerRoles = cloneJson(src.officerRoles);
      if (!s.officerRole && src.officerRole) s.officerRole = src.officerRole;
      if (!s.officerTerm && src.officerTerm) s.officerTerm = src.officerTerm;
      if (!s.officerNote && src.officerNote) s.officerNote = src.officerNote;
    }
  });
  /* 반 담당 선생님 : 비어 있을 때만 */
  (seed.classes || []).forEach(function (c) {
    const target = state.classes.find(function (x) { return x.id === c.id; });
    if (!target) return;
    if (!target.teacher && c.teacher) target.teacher = c.teacher;
    if (!target.teacherPhone && c.teacherPhone) target.teacherPhone = c.teacherPhone;
  });
}

/* 임원 직책만 채운다 — 이미 이 주소를 쓰던 폰에도 한 번은 들어가게 한다.
   직책이 비어 있는 학생만 채우고, 이미 적힌 직책·다른 입력은 그대로 둔다. */
function mergeSeedOfficers(state, seed) {
  if (!state || !seed || !Array.isArray(state.students)) return 0;
  const seedOfficers = {};
  (seed.students || []).forEach(function (s) {
    if (s && s.id && Array.isArray(s.officerRoles) && s.officerRoles.length) seedOfficers[s.id] = s;
  });
  let filled = 0;
  state.students.forEach(function (s) {
    const src = seedOfficers[s.id];
    if (!src) return;
    if (Array.isArray(s.officerRoles) && s.officerRoles.length) return;
    if (String(s.officerRole || '').trim()) return;
    s.officerRoles = cloneJson(src.officerRoles);
    s.officerRole = src.officerRole || s.officerRoles.join(' · ');
    if (!String(s.officerTerm || '').trim() && src.officerTerm) s.officerTerm = src.officerTerm;
    if (!String(s.officerNote || '').trim() && src.officerNote) s.officerNote = src.officerNote;
    filled++;
  });
  return filled;
}

/* 폰에 빈 기본 화면이 이미 저장돼 있으면(오늘 이 주소를 먼저 열어 둔 경우) 흥국 님 저장값을 한 번만 채운다.
   이미 자료를 넣어 둔 폰에도 임원 직책만은 한 번 채운다(직책이 비어 있는 학생만). */
function mergeSeedOnce(state) {
  try {
    let done = '';
    try { done = localStorage.getItem(SEED_MARK_KEY) || ''; } catch (e) { done = ''; }
    if (done) return state;
    const seed = readSeedState();
    if (seed) {
      if (looksUntouchedState(state)) {
        try { mergeSeedInto(state, seed); } catch (e) { /* 합치기가 실패해도 화면은 그대로 연다 */ }
      }
      try { mergeSeedOfficers(state, seed); } catch (e) { /* 직책 합치기가 실패해도 화면은 그대로 연다 */ }
    }
    markSeedApplied();
  } catch (e) { /* 무시 */ }
  return state;
}

