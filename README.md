# 벧엘교회 고등부 — 주일 출석·심방 수첩 (웹 주소판)

벧엘교회 고등부 교사용 출석·심방·헌금 관리 페이지입니다.

- 주소: https://joash7229-web.github.io/bethel-highschool/
- **실시간 공유**: 자료는 흥국 님 Firebase Realtime Database
  (`https://bethel-highschool-default-rtdb.firebaseio.com` 의 `bethel_state`)에 모입니다.
  한 사람이 등록·수정하면 바로 올라가고, 링크로 들어온 모든 사람의 화면이 실시간으로 함께 바뀝니다.
  머리말의 표시로 상태를 알 수 있습니다 — `🟢 실시간 공유 중` · `🔄 저장 중…` · `🟠 오프라인 (임시 저장)`.
- 서버에 닿지 않을 때(지하철·비행기·규칙이 잠긴 동안)는 그 폰 브라우저(localStorage)에 먼저 저장하고,
  연결이 돌아오면 밀린 변경만 골라 올립니다. 지운 행사는 `deletedEvents` 로 함께 올라가 되살아나지 않습니다.
- 검색 노출 방지를 위해 `robots.txt` 와 `noindex` 메타 태그가 들어 있습니다.
- **이 화면을 처음 여는 사람에게는 흥국 님 미니앱에 들어 있던 내용(반 9개 · 학생 88명 · 교사 · 헌금 기록 · 학생 임원 5명)이 기본값으로 채워져 있습니다.** (`tools/seed-state.json`)
- 이미 이 주소를 쓰던 폰에도 **학생 임원 직책만은 한 번** 채워집니다(직책이 비어 있는 학생만, 다른 입력은 그대로). 표식은 `bethel_web_seed_applied_v2` 입니다.

## Firebase 규칙 (처음 한 번)

Realtime Database 의 `규칙` 탭이 잠금 상태(`.read`/`.write` 거부)면 페이지는 `🟠 오프라인 (임시 저장)` 으로 뜨고
서버 공유가 되지 않습니다. 아래로 바꾸고 `게시` 하면 링크를 아는 사람은 누구나 함께 읽고 저장할 수 있습니다.

```json
{
  "rules": {
    ".read": true,
    ".write": true
  }
}
```

- 테스트 모드(30일)와 달리 기간 제한이 없습니다.
- 규칙을 열어 둔 채로 페이지를 처음 열면, 그 폰에 있던 자료가 서버의 빈 자리에 **자동으로 한 번 올라갑니다**(씨앗 심기).
  서버에 이미 자료가 있으면 서버 자료를 먼저 받아 오고, 아직 못 올린 내 변경만 그 위에 얹어 올립니다.

## 미니앱 원본과 다른 점

`app.html` 은 `mini-apps/church-sunday-admin/index.html` 을 바탕으로 만들어집니다. (루트 `index.html` 은 새 한 화면 홈 포털이고, 전체 앱은 `app.html` 입니다.) 다른 곳은 여섯 가지뿐입니다.

1. `noindex` 메타 태그 (검색 노출 방지)
2. `<script type="application/json" id="seed-state">` 기본값 블록
3. `SEED_MARK_KEY` 상수
4. 웹 주소 기본값 코드 묶음 (`tools/web-seed-code.js`)
5. 저장값 읽기(`loadState`)에서 기본값을 쓰고, 예전 빈 화면이 저장된 폰에는 한 번만 합치기 · 전체 초기화는 빈 상태로
6. Firebase 실시간 공유 코드 (`tools/firebase-sync.js`) — 시작 지점 바로 앞에 들어갑니다

> 미니앱(`mini-apps/church-sunday-admin/index.html`)은 외부 연결이 없는 그대로 둡니다. 실시간 공유는 웹 주소판에만 들어갑니다.

## 고친 뒤 다시 올리는 방법

```bash
# 미니앱을 고쳤다면: 웹 주소판을 같은 내용으로 다시 만들고(기본값·실시간 공유 포함) 올린다
cd work/bethel-site
python3 tools/rebuild-site.py            # 미니앱 원본 → app.html (기본값 다시 채움 + 실시간 공유 코드 삽입)
git add -A && git commit -m "..." && git push

# 미니앱 화면은 그대로 두고 저장 데이터만 새로 구울 때
python3 tools/bake-seed.py --from-state  # 미니앱 저장값 → seed-state.json → app.html
```

## 동작 확인

```bash
python3 tools/test-seed.py                       # 기본값 · 빈 폰 합치기 · 손댄 자료 보존 · 전체 초기화
LD_LIBRARY_PATH=/workspace/.cache/libs/root/usr/lib/x86_64-linux-gnu \
  python3 ../../tests-church/test_realtime_sync.py   # 가짜 Firebase 로 교사 A/B 실시간 공유 시험
```

`tests-church/test_realtime_sync.py` 는 `tests-church/mock-rtdb.py`(가짜 Firebase, REST+스트리밍)를 띄워
브라우저 두 개로 ① 첫 접속 씨앗 심기 ② 서버 자료 받기 ③ A 체크 → B 반영 ④ B 해제 → A 반영
⑤ 서로 다른 학생 동시 편집 ⑥ 창을 열어 둔 사람 화면 보호 ⑦ 지운 행사 되살아나지 않음 ⑧ 규칙이 잠겼을 때(오프라인) 를 확인합니다.

## 📲 학생용 참석 응답 링크 (rsvp.html)

행사·수련회 참석 여부를 학생이 직접 보내는 가벼운 페이지입니다.

- 주소: `https://joash7229-web.github.io/bethel-highschool/rsvp.html?event={행사번호}`
- 교사 앱의 [행사] → 행사 카드 `📲 참석 확인` 또는 행사 상세 `📲 응답 링크 복사`로 카톡에 붙일 글을 만듭니다.
  (링크 안에 행사 제목·날짜·장소가 함께 담겨 서버에 닿지 않아도 학생 화면이 채워집니다)
- 학생 응답은 `bethel_rsvp/{행사번호}/{반+이름}` 에만 저장되고, 행사 안내는 `bethel_rsvp_meta/{행사번호}`
  (제목·날짜·장소·안내만)에 둡니다. **교회 자료(`bethel_state`)와 완전히 분리**되어 출석·신상·헌금은 건드리지 않습니다.
- 같은 이름·반으로 다시 보내면 같은 열쇠라 앞 응답을 덮어씁니다.
- 이 페이지에는 학생 명단·연락처·교사 비밀번호가 없습니다(`noindex` 포함).
