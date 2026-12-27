#!/usr/bin/env python3
"""미니앱 원본 → 웹 주소판 전체 앱(app.html) 만들기.

   🧊 동결됨 (2026-12-28) — 2026-12-27 12:58 이후 app.html 은 이 스크립트로 만들지 않고 직접 수정합니다.
      이 스크립트는 구판 미니앱 원본으로 app.html 을 덮어써 313~319판 변경을 소실시키므로,
      --force-dangerously-overwrite 플래그 없이는 실행 즉시 중단합니다.

   🏠 242) 루트 주소(/)는 새 한 화면 홈(index.html)이 차지하고, 전체 앱은 app.html 에 쓴다.
   (예전에는 전체 앱을 index.html 에 썼으니 이 스크립트를 돌려도 포털 홈을 덮어쓰지 않는다.)

미니앱(church-sunday-admin)을 고친 뒤 이 스크립트를 돌리면 웹 주소판이 같은 내용으로 다시 만들어지고,
흥국 님 저장값(tools/seed-state.json)이 그 화면의 **기본값**으로 함께 들어간다.

사용법:
    python3 tools/rebuild-site.py                     # ../mini-apps/church-sunday-admin/index.html 로 다시 만들기
    python3 tools/rebuild-site.py --source <파일>      # 다른 원본 파일로 만들기
    python3 tools/rebuild-site.py --from-state        # 저장값을 미니앱에서 새로 읽어 함께 갱신

웹 주소판이 미니앱 원본과 다른 곳은 아래 일곱 가지뿐이고, 모두 이 스크립트가 넣는다.
  1) noindex 메타 태그 (검색 노출 방지)
  2) <script type="application/json" id="seed-state"> 기본값 블록
  3) SEED_MARK_KEY 상수
  4) 웹 주소 기본값 코드 묶음(tools/web-seed-code.js) — 처음 여는 화면에 흥국 님 저장값을 채운다
  5) 저장값 읽기(loadState)에서 기본값을 쓰고, 비어 있던 폰에만 한 번 합치기 + 전체 초기화는 빈 상태로
  6) Firebase 실시간 공유 코드(tools/firebase-sync.js) — 링크로 들어온 모든 사람이 같은 자료를 함께 쓴다
  7) 새 판 자동 반영 코드(tools/auto-refresh.js) + 같은 판 표시 version.json — 새로고침 없이 새 판을 불러온다
  8) 홈 화면 아이콘 : 미니앱 원본의 data URI 아이콘 묶음을 같은 폴더의 아이콘 파일(icon-192.png ·
     icon-512.png · apple-touch-icon.png · favicon-32.png · manifest.json)을 가리키는 링크로 바꾼다
     (아이폰 사파리·안드로이드 크롬은 data URI 아이콘보다 파일 주소를 더 확실하게 알아본다)
"""
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(os.path.dirname(SITE))
HTML = os.path.join(SITE, "app.html")
SEED_JSON = os.path.join(HERE, "seed-state.json")
CODE_JS = os.path.join(HERE, "web-seed-code.js")
SYNC_JS = os.path.join(HERE, "firebase-sync.js")
SYNC_MARKER = "/* ===== Firebase 실시간 공유 ===== */"
AUTO_JS = os.path.join(HERE, "auto-refresh.js")
AUTO_MARKER = "/* ===== 새 판 자동 반영 ===== */"
VERSION_JSON = os.path.join(SITE, "version.json")
BOOT_TRIGGER = ("if (document.readyState === 'loading') document.addEventListener"
                "('DOMContentLoaded', boot);")
DEFAULT_SOURCE = os.path.join(WORKSPACE, "mini-apps", "church-sunday-admin", "index.html")
MINI_APP_ID = "43a78296-655d-4ad4-8ed8-f1d9338b28c2"
STATE_KEY = "attendance_pastoral_app_v5_sunday"
FIELDS = ["deptName", "hiddenTabs", "classes", "students", "attendance", "visitations", "teacherVisitations", "events", "announcements",
          "teachers", "teacherAttendance", "meetings", "offerings", "evangelism",
          "bulletins", "ledger", "duty", "budgets", "budgetPlans", "carryovers", "reportNotes",
          "polls", "classNotes", "tabOrder", "mediaGallery", "instaProfile", "cafeUrl", "prayerRequests", "pastorWord", "lastTeacherName", "security"]

NOINDEX = ('<meta name="robots" content="noindex, nofollow, noarchive, nosnippet" />\n'
           '<meta name="googlebot" content="noindex, nofollow, noarchive, nosnippet" />\n')

SEED_TAG_EMPTY = ('<!-- 웹 주소 기본 화면의 기본값 : 흥국 님 미니앱 저장값 '
                  '(tools/seed-state.json · tools/bake-seed.py 로 다시 채운다) -->\n'
                  '<script type="application/json" id="seed-state">{}</script>\n\n')

MARK_CONST_ANCHOR = "const DELETED_EVENTS_KEY = 'attendance_deleted_events_v1';"
MARK_CONST_ADD = ("\n/* 웹 주소판 : 이 폰에서 흥국 님 저장값을 기본값으로 한 번 채웠는지 적어 두는 칸 */\n"
                  "const SEED_MARK_KEY = 'bethel_web_seed_applied_v2';\n"
                  "/* v2 : 학생 임원 5명(회장·부회장·총무·서기·부장)을 이미 쓰던 폰에도 한 번 채우려고 표식을 올렸다 */")

LOAD_SAVED_OLD = """          polls: normalizePolls(parsed.polls),
          classNotes: normalizeClassNotes(parsed.classNotes),
          tabOrder: normalizeTabOrder(parsed.tabOrder),
          mediaGallery: normalizeMediaGallery(parsed.mediaGallery),
          instaProfile: normalizeInstaProfile(parsed.instaProfile),
          cafeUrl: normalizeCafeUrl(parsed.cafeUrl),
          lifeUrl: normalizeLifeUrl(parsed.lifeUrl),
          prayerRequests: normalizePrayerRequests(parsed.prayerRequests),
          pastorWord: normalizePastorWord(parsed.pastorWord),
          deletedEvents: deletedEvents,
          lastTeacherName: parsed.lastTeacherName || '',
          security: normalizeSecurity(parsed.security),
          settings: normalizeSettings(parsed.settings),
          deviceApprovals: normalizeDeviceApprovals(parsed.deviceApprovals)
        };
        saveState();
        return;
      }
    TenPlaceholder"""
LOAD_SAVED_NEW = """          polls: normalizePolls(parsed.polls),
          classNotes: normalizeClassNotes(parsed.classNotes),
          tabOrder: normalizeTabOrder(parsed.tabOrder),
          mediaGallery: normalizeMediaGallery(parsed.mediaGallery),
          instaProfile: normalizeInstaProfile(parsed.instaProfile),
          cafeUrl: normalizeCafeUrl(parsed.cafeUrl),
          lifeUrl: normalizeLifeUrl(parsed.lifeUrl),
          prayerRequests: normalizePrayerRequests(parsed.prayerRequests),
          pastorWord: normalizePastorWord(parsed.pastorWord),
          deletedEvents: deletedEvents,
          lastTeacherName: parsed.lastTeacherName || '',
          security: normalizeSecurity(parsed.security),
          settings: normalizeSettings(parsed.settings),
          deviceApprovals: normalizeDeviceApprovals(parsed.deviceApprovals)
        };
        mergeSeedOnce(appState);
        saveState();
        return;
      }
    TenPlaceholder"""

FRESH_OLD = """  const freshDeleted = readDeletedEventsKey();
  localStateLite = false;
  appState = {
    deptName: DEFAULT_DEPT_NAME,
    hiddenTabs: [],
    classes: createInitialClasses(),
    students: createInitialStudents(),
    attendance: {},
    visitations: [],
    teacherVisitations: [],
    events: filterByTombstones(createInitialEvents(), freshDeleted),
    announcements: createInitialAnnouncements(),
    notice: null,
    teachers: createInitialTeachers(),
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
    pastorWord: normalizePastorWord(null),
    deletedEvents: freshDeleted,
    lastTeacherName: '',
    security: normalizeSecurity(null)
  };
  saveState();
}"""
FRESH_NEW = """  const freshDeleted = readDeletedEventsKey();
  localStateLite = false;
  appState = buildSeedState(freshDeleted);
  markSeedApplied();
  saveState();
}"""

RESET_OLD = """      LEGACY_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    } catch (e) { /* 무시 */ }
    loadState();"""
RESET_NEW = """      LEGACY_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    } catch (e) { /* 무시 */ }
    appState = buildFactoryState(readDeletedEventsKey());
    markSeedApplied();
    saveState();"""


def refresh_from_mini_app():
    raw = subprocess.run(["mini-app", "state", "get", MINI_APP_ID],
                         capture_output=True, text=True, check=True).stdout
    start = raw.find('{"ok": true')
    if start < 0:
        raise SystemExit("mini-app state get 결과를 읽지 못했습니다.")
    body = raw[start:]
    end = body.find("<<<END")
    if end > 0:
        body = body[:end]
    obj, _ = json.JSONDecoder().raw_decode(body.strip())
    value = obj["data"]["values"][STATE_KEY]
    # 저장값이 크면 CLI 가 {omitted, saved_to} 로 돌려준다 — 그 파일에서 읽는다
    if isinstance(value, dict) and value.get("saved_to"):
        path = value["saved_to"]
        if not os.path.isabs(path):
            path = os.path.join(WORKSPACE, path)
        text = open(path, encoding="utf-8").read()
        idx = text.find('{"')
        if idx > 0:
            text = text[idx:]
        value = json.loads(text)
    state = json.loads(value) if isinstance(value, str) else value
    seed = {k: state.get(k) for k in FIELDS}
    with open(SEED_JSON, "w", encoding="utf-8") as f:
        json.dump(seed, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print("seed-state.json 갱신: 학생 %d명 · 교사 %d명 · 헌금 %d건" % (
        len(seed.get("students") or []), len(seed.get("teachers") or []),
        len(seed.get("offerings") or [])))


def replace_once(text, old, new, what):
    if old not in text:
        raise SystemExit("웹 주소판 만들기 실패 — %s 자리를 찾지 못했습니다. 미니앱 원본이 많이 바뀌었는지 확인해 주세요." % what)
    if text.count(old) != 1:
        raise SystemExit("웹 주소판 만들기 실패 — %s 자리가 여러 곳입니다." % what)
    return text.replace(old, new, 1)


def apply_firebase_sync(html):
    """실시간 공유 코드를 시작 지점 바로 앞에 넣는다(이미 들어 있으면 그대로)."""
    if SYNC_MARKER in html:
        return html
    with open(SYNC_JS, encoding="utf-8") as f:
        code = f.read()
    return replace_once(html, BOOT_TRIGGER, code + "\n" + BOOT_TRIGGER, "실시간 공유 코드 자리")


def apply_auto_refresh(html):
    """새 판 자동 반영 코드를 넣고, 같은 판 표시(version.json)를 함께 만든다.

    화면을 열 때·다시 볼 때 서버의 version.json 을 확인해, 지금 화면의 APP_BUILD 와 다르면
    ?v=<판> 을 붙여 새 판을 불러온다(무한 반복 방지·입력 창이 뜬 때는 미룸).
    """
    with open(AUTO_JS, encoding="utf-8") as f:
        code = f.read()
    if AUTO_MARKER not in html:
        html = replace_once(html, BOOT_TRIGGER, code + "\n" + BOOT_TRIGGER, "새 판 자동 반영 코드 자리")
    match = re.search(r"const APP_BUILD = '([^']*)';", html)
    build = match.group(1) if match else ""
    with open(VERSION_JSON, "w", encoding="utf-8") as f:
        json.dump({"build": build}, f, ensure_ascii=False)
        f.write("\n")
    print("version.json : %s" % (build or "(판 표시 없음)"))
    return html


ICONS_START = "<!-- ICONS:BEGIN -->"
ICONS_END = "<!-- ICONS:END -->"
SITE_ICON_FILES = ["favicon-32.png", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "manifest.json"]
SITE_ICON_VERSION = "?v=20261224"


def apply_site_icons(html):
    """미니앱 원본의 아이콘 묶음(data URI)을 웹 주소판에서는 같은 폴더의 아이콘 파일 링크로 바꾼다."""
    i = html.find(ICONS_START)
    j = html.find(ICONS_END)
    if i < 0 or j < 0 or j < i:
        raise SystemExit("웹 주소판 만들기 실패 — 아이콘 묶음(ICONS:BEGIN/END) 자리를 찾지 못했습니다.")
    j += len(ICONS_END)
    block = html[i:j]
    missing = [f for f in SITE_ICON_FILES if not os.path.exists(os.path.join(SITE, f))]
    if missing:
        raise SystemExit("웹 주소판 만들기 실패 — work/bethel-site 에 아이콘 파일이 없습니다: " + ", ".join(missing))
    # 🏠 242) 최강고등부 공식 로고로 바뀐 아이콘이 브라우저 캐시에 남지 않도록 ?v=20261224 를 붙인다.
    #           인라인 SVG favicon(data URI)은 넣지 않고 PNG 아이콘 하나로 통일한다.
    v = SITE_ICON_VERSION
    new_block = "\n".join([
        '<!-- ICONS:BEGIN (웹 주소판 : 홈 화면 아이콘은 같은 폴더의 아이콘 파일을 가리킨다) -->',
        '<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png' + v + '" />',
        '<link rel="icon" type="image/png" sizes="192x192" href="icon-192.png' + v + '" />',
        '<link rel="icon" type="image/png" sizes="512x512" href="icon-512.png' + v + '" />',
        '<link rel="apple-touch-icon" sizes="180x180" href="apple-touch-icon.png' + v + '" />',
        '<link rel="manifest" href="manifest.json' + v + '" />',
        ICONS_END,
    ])
    return html[:i] + new_block + html[j:]


def main():
    # 🧊 동결 가드 (2026-12-28 P0 안정화) — 구판 스크립트가 app.html 을 덮어쓰는 사고 방지.
    #    --force-dangerously-overwrite 를 명시하지 않으면 무조건 실행을 중단한다.
    if "--force-dangerously-overwrite" not in sys.argv:
        sys.exit("동결됨: 2026-12-27 12:58 이후 app.html을 직접 수정합니다. 실행 시 313~319판 변경이 소실됩니다.")

    if "--from-state" in sys.argv:
        refresh_from_mini_app()

    source = DEFAULT_SOURCE
    if "--source" in sys.argv:
        source = sys.argv[sys.argv.index("--source") + 1]
    with open(source, encoding="utf-8") as f:
        html = f.read()
    with open(CODE_JS, encoding="utf-8") as f:
        code = f.read()

    # 1) noindex
    if "noindex" not in html:
        anchor = '<meta name="color-scheme" content="light only" />\n'
        html = replace_once(html, anchor, anchor + NOINDEX + "\n", "noindex 메타 자리")

    # 2) 기본값 블록 (본문 스크립트 바로 앞)
    marker = "<!-- 웹 주소 기본 화면의 기본값"
    if marker not in html:
        anchor = '<button type="submit" class="btn btn-green">전도 기록 저장</button>\n      </div>\n    </form>\n  </div>\n</div>\n\n<script>'
        html = replace_once(html, anchor, anchor.replace("\n\n<script>", "\n\n" + SEED_TAG_EMPTY + "<script>"),
                            "기본값 블록 자리")

    # 3) 표식 상수
    if "SEED_MARK_KEY" not in html:
        html = replace_once(html, MARK_CONST_ANCHOR, MARK_CONST_ANCHOR + MARK_CONST_ADD, "표식 상수 자리")

    # 4) 기본값 코드 묶음
    if "function buildSeedState(" not in html:
        html = replace_once(html, "function loadState() {", code + "function loadState() {", "기본값 코드 자리")

    # 5) loadState · 전체 초기화
    html = replace_once(html, LOAD_SAVED_OLD.replace("TenPlaceholder", "} catch (e) { /* 저장값이 깨졌으면 기본값으로 시작 */ }"),
                        LOAD_SAVED_NEW.replace("TenPlaceholder", "} catch (e) { /* 저장값이 깨졌으면 기본값으로 시작 */ }"),
                        "저장값 읽기(합치기) 자리")
    html = replace_once(html, FRESH_OLD, FRESH_NEW, "기본 화면 만들기 자리")
    html = replace_once(html, RESET_OLD, RESET_NEW, "전체 초기화 자리")

    # 6) Firebase 실시간 공유
    html = apply_firebase_sync(html)

    # 7) 새 판 자동 반영 + version.json
    html = apply_auto_refresh(html)

    # 8) 홈 화면 아이콘 — 웹 주소판은 같은 폴더의 아이콘 파일을 가리킨다
    html = apply_site_icons(html)

    # 9) 🏠 242) 전체 앱(app.html)의 [← 홈으로] 슬림 바 링크는 루트 홈(/)으로 (루트 = 새 한 화면 홈)
    html = html.replace('id="solo-home-link" href="./home.html"', 'id="solo-home-link" href="./"')

    with open(HTML, "w", encoding="utf-8") as f:
        f.write(html)
    print("app.html 생성 완료 (%d bytes)" % len(html))

    subprocess.run([sys.executable, os.path.join(HERE, "bake-seed.py")], check=True)


if __name__ == "__main__":
    main()
