#!/usr/bin/env python3
"""웹 배포용 기본값( seed-state.json )을 index.html 안의 <script id="seed-state"> 블록에 채운다.

사용법:
    python3 tools/bake-seed.py                 # tools/seed-state.json → index.html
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
HTML = os.path.join(SITE, "index.html")
SEED_JSON = os.path.join(HERE, "seed-state.json")
MINI_APP_ID = "43a78296-655d-4ad4-8ed8-f1d9338b28c2"
STATE_KEY = "attendance_pastoral_app_v5_sunday"
FIELDS = ["deptName", "hiddenTabs", "classes", "students", "attendance", "visitations", "teacherVisitations", "events", "announcements",
          "teachers", "teacherAttendance", "meetings", "offerings", "evangelism",
          "bulletins", "ledger", "duty", "budgets", "budgetPlans", "carryovers", "reportNotes",
          "polls", "tabOrder", "mediaGallery", "instaProfile", "cafeUrl", "prayerRequests", "lastTeacherName", "security"]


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
        raise SystemExit('index.html 에 <script type="application/json" id="seed-state"> 블록이 없습니다.')

    html = pattern.sub(lambda m: m.group(1) + payload + m.group(3), html, count=1)
    with open(HTML, "w", encoding="utf-8") as f:
        f.write(html)
    print("index.html 기본값 채움: %d bytes · 학생 %d명 · 교사 %d명 · 헌금 %d건" % (
        len(payload), len(seed.get("students") or []), len(seed.get("teachers") or []),
        len(seed.get("offerings") or [])))


if __name__ == "__main__":
    main()
