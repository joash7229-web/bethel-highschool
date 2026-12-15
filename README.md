# 벧엘교회 고등부 — 주일 출석·심방 수첩 (웹 주소판)

벧엘교회 고등부 교사용 출석·심방·헌금 관리 페이지입니다.

- 주소: https://joash7229-web.github.io/bethel-highschool/
- 모든 자료는 각 기기(브라우저) 안에만 저장됩니다. 서버로 모이지 않습니다.
- 검색 노출 방지를 위해 `robots.txt` 와 `noindex` 메타 태그가 들어 있습니다.
- **이 화면을 처음 여는 사람에게는 흥국 님 미니앱에 들어 있던 내용(반 9개 · 학생 88명 · 교사 · 헌금 기록 · 학생 임원 5명)이 기본값으로 채워져 있습니다.** (`tools/seed-state.json`)
- 이미 이 주소를 쓰던 폰에도 **학생 임원 직책만은 한 번** 채워집니다(직책이 비어 있는 학생만, 다른 입력은 그대로). 표식은 `bethel_web_seed_applied_v2` 입니다.

## 미니앱 원본과 다른 점

`index.html` 은 `mini-apps/church-sunday-admin/index.html` 을 바탕으로 만들어집니다. 다른 곳은 다섯 가지뿐입니다.

1. `noindex` 메타 태그 (검색 노출 방지)
2. `<script type="application/json" id="seed-state">` 기본값 블록
3. `SEED_MARK_KEY` 상수
4. 웹 주소 기본값 코드 묶음 (`tools/web-seed-code.js`)
5. 저장값 읽기(`loadState`)에서 기본값을 쓰고, 예전 빈 화면이 저장된 폰에는 한 번만 합치기 · 전체 초기화는 빈 상태로

## 고친 뒤 다시 올리는 방법

```bash
# 미니앱을 고쳤다면: 웹 주소판을 같은 내용으로 다시 만들고(기본값 포함) 올린다
cd work/bethel-site
python3 tools/rebuild-site.py            # 미니앱 원본 → index.html (기본값 다시 채움)
git add -A && git commit -m "..." && git push

# 미니앱 화면은 그대로 두고 저장 데이터만 새로 구울 때
python3 tools/bake-seed.py --from-state  # 미니앱 저장값 → seed-state.json → index.html
```

동작 확인: `python3 tools/test-seed.py` (처음 여는 화면 · 빈 폰 합치기 · 손댄 자료 보존 · 전체 초기화 · 여러 번 열기)
