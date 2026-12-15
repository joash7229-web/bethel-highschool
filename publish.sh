#!/usr/bin/env bash
# 벧엘교회 고등부 정적 사이트 → GitHub Pages 배포 (저장소가 이미 있을 때 실행)
set -uo pipefail
REPO="joash7229-web/bethel-highschool"
SITE="/workspace/work/bethel-site"

echo "== 1) 저장소 확인"
gh repo view "$REPO" --json name,visibility,defaultBranchRef,url 2>&1 || { echo "저장소 없음/접근 불가"; exit 1; }

echo "== 2) git 인증 설정"
gh auth setup-git >/dev/null 2>&1 || true

echo "== 3) 커밋 & 푸시"
cd "$SITE" || exit 1
if [ ! -d .git ]; then
  git init -q -b main
  git config user.name "김흥국"
  git config user.email "joash720209@gmail.com"
  git remote add origin "https://github.com/${REPO}.git"
fi
git add -A
git -c user.name="김흥국" -c user.email="joash720209@gmail.com" commit -q -m "벧엘교회 고등부 출석·심방 수첩 배포" || echo "(커밋할 변경 없음)"
git push -u origin main 2>&1 | tail -5

echo "== 4) Pages 활성화 시도"
BODY='{"source":{"branch":"main","path":"/"}}'
if gh api -X POST "repos/${REPO}/pages" --input - <<< "$BODY" 2>&1 | head -3; then echo "pages POST ok"; fi
gh api "repos/${REPO}/pages" 2>&1 | head -20
