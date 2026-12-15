import json, re, quickjs, sys

h = open('/workspace/work/bethel-site/index.html', encoding='utf-8').read()
script = re.findall(r'<script>([\s\S]*?)</script>', h)[0]
seed = re.search(r'<script type="application/json" id="seed-state">([\s\S]*?)</script>', h).group(1)

stub_js = """
function makeStub() {
  const f = function () { return stub; };
  const stub = new Proxy(f, {
    get(t, k) {
      if (k === 'textContent') return '';
      if (k === 'value') return '';
      if (k === 'length') return 0;
      if (k === 'childNodes') return [];
      if (k === 'classList') return { add() {}, remove() {}, toggle() {}, contains() { return false; } };
      if (k === 'style') return {};
      if (k === 'dataset') return {};
      if (k === 'files') return [];
      if (k === 'parentNode') return stub;
      if (k === Symbol.toPrimitive) return () => '';
      if (k === 'then') return undefined;
      return stub;
    },
    set() { return true; },
    has() { return true; },
    apply() { return stub; },
    construct() { return stub; }
  });
  return stub;
}
globalThis.__stub = makeStub();
globalThis.__store = new Map();
globalThis.localStorage = {
  getItem(k) { return globalThis.__store.has(k) ? globalThis.__store.get(k) : null; },
  setItem(k, v) { globalThis.__store.set(k, String(v)); },
  removeItem(k) { globalThis.__store.delete(k); },
  clear() { globalThis.__store.clear(); }
};
globalThis.document = {
  readyState: 'loading',
  getElementById(id) { return id === 'seed-state' ? { textContent: globalThis.__SEED } : globalThis.__stub; },
  querySelector() { return globalThis.__stub; },
  querySelectorAll() { return []; },
  createElement() { return globalThis.__stub; },
  addEventListener() {},
  removeEventListener() {},
  body: globalThis.__stub,
  documentElement: globalThis.__stub
};
globalThis.window = { addEventListener() {}, innerWidth: 400, matchMedia() { return { matches: false, addEventListener() {} }; }, location: { href: '' } };
globalThis.navigator = { userAgent: 'test' };
globalThis.alert = function () {};
globalThis.confirm = function () { return false; };
globalThis.FileReader = function () {};
globalThis.Blob = function () {};
globalThis.URL = { createObjectURL() { return ''; } };
"""

ctx = quickjs.Context()
ctx.eval(stub_js)
ctx.set_memory_limit(512 * 1024 * 1024)
ctx.eval("globalThis.__SEED = " + json.dumps(seed))
try:
    ctx.eval(script)
    print('script load: loaded')
except Exception as e:
    print('script load ERR', e)
    sys.exit(1)

def call(js):
    return ctx.eval('(function(){ try { ' + js + ' } catch (e) { return "ERR " + e.message; } })()')

# 1) fresh visitor
out = call("""
loadState();
const s = JSON.parse(localStorage.getItem('attendance_pastoral_app_v5_sunday'));
return JSON.stringify({
  teachers: s.teachers.map(t => t.name + '/' + (t.roles || []).join(',')),
  offerings: s.offerings.map(o => o.name + '/' + o.type + '/' + o.date),
  students: s.students.length,
  classes: s.classes.length,
  stu001: s.students[0].name + '/' + s.students[0].phone,
  events: s.events.length,
  attendance: Object.keys(s.attendance),
  ann: s.announcements.length,
  officers: s.students.filter(x => (x.officerRoles||[]).length).length,
  mark: localStorage.getItem('bethel_web_seed_applied_v1')
});
""")
print('fresh:', out)

# 2) untouched factory storage already saved earlier today -> merge once
out = call("""
localStorage.clear();
const factory = { classes: createInitialClasses(), students: createInitialStudents(), attendance: {},
  visitations: [], events: createInitialEvents(), announcements: createInitialAnnouncements(),
  teachers: [], teacherAttendance: {}, meetings: [], offerings: [], evangelism: [], bulletins: [], lastTeacherName: '' };
localStorage.setItem('attendance_pastoral_app_v5_sunday', JSON.stringify(factory));
loadState();
const s = JSON.parse(localStorage.getItem('attendance_pastoral_app_v5_sunday'));
return JSON.stringify({
  teachers: s.teachers.map(t => t.name),
  offerings: s.offerings.map(o => o.name + '/' + o.type),
  students: s.students.length,
  stu001phone: s.students[0].phone,
  attendance: Object.keys(s.attendance),
  d13: JSON.stringify((s.attendance['2026-12-13']||{})),
  events: s.events.length,
  mark: localStorage.getItem('bethel_web_seed_applied_v1')
});
""")
print('merge untouched:', out)

# 3) teacher already typed data -> must NOT be overwritten
out = call("""
localStorage.clear();
const worked = { classes: createInitialClasses(), students: createInitialStudents(), attendance: {},
  visitations: [], events: createInitialEvents(), announcements: createInitialAnnouncements(),
  teachers: [], teacherAttendance: {}, meetings: [], offerings: [], evangelism: [], bulletins: [], lastTeacherName: '' };
worked.students[0].phone = '010-1111-2222';
worked.students[1].memo = '기도제목';
worked.attendance['2026-12-13'] = { stu_001: { status: '출석A', note: '직접 체크' } };
localStorage.setItem('attendance_pastoral_app_v5_sunday', JSON.stringify(worked));
loadState();
const s = JSON.parse(localStorage.getItem('attendance_pastoral_app_v5_sunday'));
return JSON.stringify({
  stu001phone: s.students[0].phone,
  stu001status: (s.attendance['2026-12-13']||{}).stu_001,
  teachers: s.teachers.length, offerings: s.offerings.length, mark: localStorage.getItem('bethel_web_seed_applied_v1')
});
""")
print('worked-on seed (should keep 010-1111-2222, no teachers):', out)

# 4) reset goes back to empty factory, and stays empty after reload
out = call("""
localStorage.clear();
loadState();
appState = buildFactoryState([]);
markSeedApplied();
saveState();
loadState();
const s = JSON.parse(localStorage.getItem('attendance_pastoral_app_v5_sunday'));
return JSON.stringify({ teachers: s.teachers.length, offerings: s.offerings.length, students: s.students.length });
""")
print('after reset + reload (0/0/88 expected):', out)

# 5) seed applied twice stays identical (no duplication)
out = call("""
localStorage.clear();
loadState(); loadState(); loadState();
const s = JSON.parse(localStorage.getItem('attendance_pastoral_app_v5_sunday'));
return JSON.stringify({ teachers: s.teachers.length, offerings: s.offerings.length, students: s.students.length, events: s.events.length });
""")
print('three loads fresh (1/1/88):', out)
