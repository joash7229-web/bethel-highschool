/* ===== 새 판 자동 반영 =====
   웹 주소(GitHub Pages)에 새 판을 올리면, 흥국 님이 새로고침을 누르지 않아도 그 판을 바로 불러온다.
   · 같은 판이면 아무 것도 하지 않는다.
   · 적던 내용을 잃지 않도록 입력·확인 창(.modal.open)이 떠 있으면 다음 기회로 미룬다.
   · 이미 같은 판으로 한 번 새로고침했으면 다시 하지 않는다(sessionStorage) — 무한 반복 방지.
   · 주소에 ?v=<판> 을 붙여 iOS 사파리·삼성 인터넷·인앱 브라우저의 index.html 캐시까지 함께 뚫는다.
   · 내려받은 .html 파일(file:)과 피클 미니앱 화면에서는 서버 판을 확인하지 않는다.
   📱 2026-12-21 보강 — 아이폰 사파리·카톡 안쪽 창에서 뒤로 가기·다시 열기로 되살아난(BFCache)
   화면(pageshow.persisted)과 탭으로 다시 돌아올 때(visibilitychange)도 간격 제한 없이 곧바로
   version.json?t=..., cache:'no-store' 를 확인해 새 판이면 ?v=<최신판> 으로 자동 재로딩한다. */
const AUTO_BUILD_KEY = 'bethel_page_autobuild_v1';
const AUTO_BUILD_GAP_MS = 30000;
let autoBuildLastAt = 0;
let autoBuildBusy = false;
let autoBuildPending = false;

function autoBuildEligible() {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return false;
  if (window.pickleMiniApp || window.__PICKLE_MINI_APP__ || window.PickleMiniApp) return false;
  return true;
}

function autoBuildModalOpen() {
  return !!document.querySelector('.modal.open');
}

/* 적던 글을 잃지 않도록, 무언가 적어 둔 칸에 커서가 있으면 이번에는 넘긴다 */
function autoBuildTyping() {
  /* 📝 헌금 노트를 고치는 중에는 새 판으로 새로고침하지 않고 기다린다(적던 노트를 지키려고) */
  try { if (typeof offeringNoteEditActive === 'function' && offeringNoteEditActive()) return true; } catch (e) { /* 무시 */ }
  const el = document.activeElement;
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
  return !!String(el.value == null ? '' : el.value).trim();
}

function autoBuildReload(build) {
  let done = '';
  try { done = sessionStorage.getItem(AUTO_BUILD_KEY) || ''; } catch (e) { done = ''; }
  if (done === build) return false;
  try { sessionStorage.setItem(AUTO_BUILD_KEY, build); } catch (e) { /* 기억하지 못하면 이번만 새로고침한다 */ }
  let target = location.pathname + '?v=' + encodeURIComponent(build) + location.hash;
  try {
    const u = new URL(location.href);
    const params = new URLSearchParams(u.search);
    params.delete('v');
    const rest = params.toString();
    target = u.pathname + '?v=' + encodeURIComponent(build) + (rest ? '&' + rest : '') + u.hash;
  } catch (e) { /* 예전 기본 주소 */ }
  location.replace(target);
  return true;
}

function checkForNewBuild(force) {
  if (!autoBuildEligible()) return;
  const now = Date.now();
  if (!force && (autoBuildBusy || (now - autoBuildLastAt) < AUTO_BUILD_GAP_MS)) return;
  if (autoBuildBusy) { if (force) autoBuildPending = true; return; }
  autoBuildLastAt = now;
  autoBuildBusy = true;
  fetch('./version.json?t=' + now, { cache: 'no-store', credentials: 'omit' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      autoBuildBusy = false;
      if (autoBuildPending) { autoBuildPending = false; checkForNewBuild(true); return; }
      const build = (j && j.build) ? String(j.build) : '';
      if (!build) return;                                   /* 판 표시가 없으면 그대로 쓴다 */
      if (build === APP_BUILD) {                            /* 이미 최신 판 — 다음 새 판을 기다린다 */
        try { sessionStorage.removeItem(AUTO_BUILD_KEY); } catch (e) { /* 무시 */ }
        return;
      }
      if (autoBuildModalOpen() || autoBuildTyping()) return;   /* 적던 내용을 지키고 다음 기회에 */
      autoBuildReload(build);
    })
    .catch(function () { autoBuildBusy = false; autoBuildPending = false; });
}

/* 탭으로 다시 돌아올 때 — 보이는 화면이면 곧바로 최신 판을 확인한다 */
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible') checkForNewBuild(true);
});
/* iOS BFCache(뒤로 가기·앱 다시 열기)·첫 로딩·탭 전환·연결 복구 때도 지체 없이 확인 */
window.addEventListener('pageshow', function (e) {
  if (document.visibilityState && document.visibilityState !== 'visible') return;
  checkForNewBuild(true);
});
window.addEventListener('load', function () { checkForNewBuild(true); });
window.addEventListener('focus', function () { checkForNewBuild(true); });
window.addEventListener('online', function () { checkForNewBuild(true); });
/* 30초마다 보이는 동안에도 확인 — 새 판을 올리면 화면을 켜 둔 폰도 저절로 바뀐다 */
setInterval(function () {
  if (document.visibilityState !== 'hidden') checkForNewBuild(false);
}, AUTO_BUILD_GAP_MS);
/* 앱을 그리자마자 한 번 — 이전 화면(캐시)을 오래 보여 주지 않는다 */
setTimeout(function () { checkForNewBuild(true); }, 60);
