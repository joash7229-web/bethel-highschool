#!/usr/bin/env python3
"""웹 배포용 기본값( seed-state.json )을 app.html 안의 <script id="seed-state"> 블록에 채운다.

사용법:
    python3 tools/bake-seed.py                 # tools/seed-state.json → app.html
    python3 tools/bake-seed.py --from-state    # 미니앱 저장값을 새로 읽어 seed-state.json 을 갱신한 뒤 채운다

흥국 님 앱 저장값이 바뀌면 --from-state 로 다시 구워 올리면 된다.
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
MINI_APP_ID = "43a78296-655d-4ad4-8ed8-f1d9338b28c2"
STATE_KEY = "attendance_pastoral_app_v5_sunday"
FIELDS = ["deptName", "hiddenTabs", "classes", "students", "attendance", "visitations", "teacherVisitations", "events", "announcements",
          "teachers", "teacherAttendance", "meetings", "offerings", "evangelism",
          "bulletins", "ledger", "duty", "budgets", "budgetPlans", "carryovers", "reportNotes",
          "polls", "classNotes", "tabOrder", "mediaGallery", "instaProfile", "cafeUrl", "prayerRequests", "pastorWord", "lastTeacherName", "security"]


def refresh_from_json(path):
    """저장된 상태 JSON 파일(백업 등)에서 기본값을 만든다 — 사진·PDF 원본(base64)은 뺀다.
    (2026-12-21 긴급 보강 : 라이브 DB가 옛 93명으로 덮인 사고 뒤, 웹 배포본 기본값을
     work/bethel-data-backup/state_after_sec_off_fixed_20261220.json 의 최신 96명·담임 8명으로 맞춘다)"""
    state = json.load(open(path, encoding="utf-8"))
    if isinstance(state, dict) and isinstance(state.get("bethel_state"), dict):
        state = state["bethel_state"]
    seed = {}
    for k in FIELDS:
        if k not in state:
            continue
        # 🔒 security(잠금 설정)는 기본값에 굽지 않는다 — 기본은 잠금 켜짐이고, 웹 주소판은 접속 때
        #    서버의 security.lock 을 확인해 꺼져 있으면 잠금 없이 연다(나중에 잠금을 켜면 그대로 막힌다).
        if k == "security":
            continue
        v = state.get(k)
        if k in ("students", "teachers") and isinstance(v, list):
            v = [{kk: vv for kk, vv in (x or {}).items() if kk != "photo"} for x in v]
        elif k == "bulletins" and isinstance(v, list):
            v = [{kk: vv for kk, vv in (b or {}).items() if kk not in ("files", "images")} for b in v]
        seed[k] = v
    # 빈 칸은 배열/객체 기본값으로 채워 둔다 — buildSeedState 가 그대로 읽는다
    for k in FIELDS:
        if k in seed:
            continue
        if k == "security":
            continue
        if k in ("deptName", "instaProfile", "cafeUrl", "lastTeacherName"):
            seed[k] = ""
        elif k in ("attendance", "teacherAttendance", "budgets", "budgetPlans", "carryovers", "reportNotes"):
            seed[k] = {}
        else:
            seed[k] = []
    with open(SEED_JSON, "w", encoding="utf-8") as f:
        json.dump(seed, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print("seed-state.json 갱신(%s): 학생 %d명 · 교사 %d명 · 헌금 %d건 · 반 %d개" % (
        os.path.basename(path), len(seed.get("students") or []), len(seed.get("teachers") or []),
        len(seed.get("offerings") or []), len(seed.get("classes") or [])))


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


def main():
    if "--from-state" in sys.argv:
        refresh_from_mini_app()
    if "--from-json" in sys.argv:
        refresh_from_json(sys.argv[sys.argv.index("--from-json") + 1])

    with open(SEED_JSON, encoding="utf-8") as f:
        seed = json.load(f)

    payload = json.dumps(seed, ensure_ascii=False, separators=(",", ":"))
    # <script> 안에 넣어도 태그가 닫히지 않게, JSON 에서 허용되는 \/ 표기로 바꾼다
    payload = payload.replace("</", "<\\/").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")

    with open(HTML, encoding="utf-8") as f:
        html = f.read()

    pattern = re.compile(
        r'(<script type="application/json" id="seed-state">)(.*?)(</script>)', re.S)
    if not pattern.search(html):
        raise SystemExit('app.html 에 <script type="application/json" id="seed-state"> 블록이 없습니다.')

    html = pattern.sub(lambda m: m.group(1) + payload + m.group(3), html, count=1)
    with open(HTML, "w", encoding="utf-8") as f:
        f.write(html)
    print("app.html 기본값 채움: %d bytes · 학생 %d명 · 교사 %d명 · 헌금 %d건" % (
        len(payload), len(seed.get("students") or []), len(seed.get("teachers") or []),
        len(seed.get("offerings") or [])))


if __name__ == "__main__":
    main()
