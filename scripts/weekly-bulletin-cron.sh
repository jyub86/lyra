#!/bin/zsh
# 매주 토요일 launchd가 부르는 진입점 — 주보를 받아 그 주 예배 순서를 만든다.
# 수동 실행: zsh scripts/weekly-bulletin-cron.sh
#
# 대상(설계 3.7.6): LYRA_TARGET 또는 ~/.config/lyra/target ("cloud" | "local", 없으면 local)
#   cloud — 클라우드 Lyra의 원격 MCP. Access 서비스 토큰은 키체인에 있고 headersHelper가 꺼낸다
#           (~/.config/lyra/mcp-cloud.json — cloud/README.md "주보 자동화"). 시작할 때 whoami로 먼저 확인하고,
#           안 되면(토큰 만료·멤버 아님·연결 실패) Claude를 부르지 않고 **바로 실패 알림**을 띄운다.
#   local — 설치판(이 맥의 data/). 예전과 같은 경로. 클라우드에 문제가 생기면 target 파일을 local로 바꾸면 된다
#           (같은 build_weekly_service 도구라 결과가 같다 — tests/weekly-regression.js).
set -uo pipefail

export PATH="/Users/jisubpark/.local/bin:/Users/jisubpark/.bun/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
ROOT="${LYRA_ROOT:-/Users/jisubpark/code/lyra}"
LOG_DIR="${LYRA_LOG_DIR:-$ROOT/data/bulletins}"
CLAUDE_BIN="${LYRA_CLAUDE_BIN:-claude}"
MCP_CONFIG="${LYRA_MCP_CONFIG:-$HOME/.config/lyra/mcp-cloud.json}"
TARGET="${LYRA_TARGET:-$(cat "$HOME/.config/lyra/target" 2>/dev/null || echo local)}"
TARGET="${TARGET//[[:space:]]/}"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/cron.log"

notify() {   # notify <제목> <내용>
  echo "[$(date '+%H:%M:%S')] $1 — $2" >>"$LOG"
  [ "${LYRA_NOTIFY:-1}" = "1" ] && osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1
  return 0
}

cd "$ROOT" || exit 1
echo "\n===== $(date '+%Y-%m-%d %H:%M:%S') 주보 자동 실행 (대상: $TARGET) =====" >>"$LOG"

PROMPT="weekly-bulletin 스킬을 사용해 이번 주 주보로 주일오전예배 순서를 만들어줘. 이미 그 날짜 예배가 있으면 새로 만들지 말고 그렇게 보고해줘."
if [ "$TARGET" = "cloud" ]; then
  # ① 먼저 확인 — 401/403·만료·읽기 전용이면 여기서 끝낸다(Claude가 반쯤 하다 실패하지 않게).
  CHECK=$(bun run scripts/lyra-remote.js check --expect-role automation 2>>"$LOG")
  CODE=$?
  if [ $CODE -ne 0 ]; then
    case $CODE in
      3) WHY="서비스 토큰이 만료됐거나 등록되지 않았습니다" ;;
      4) WHY="클라우드 Lyra에 연결하지 못했습니다" ;;
      5) WHY="역할·모드가 맞지 않습니다(읽기 전용이거나 자동화 역할이 아님)" ;;
      *) WHY="설정을 확인하세요" ;;
    esac
    notify "Lyra 주보 자동 생성 실패" "$WHY (종료코드 $CODE). cron.log를 확인하세요."
    exit $CODE
  fi
  echo "[확인] $CHECK" >>"$LOG"
  if echo "$CHECK" | grep -q '"warning"'; then
    notify "Lyra 서비스 토큰 만료 임박" "$(echo "$CHECK" | sed -E 's/.*"warning":"([^"]*)".*/\1/')"
  fi
  # ② 원격 MCP(lyra)만 쓰게 한다 — 설치판 stdio MCP나 다른 서버가 섞이지 않게(--strict-mcp-config).
  "$CLAUDE_BIN" -p "$PROMPT 대상은 클라우드(원격 MCP lyra)야." \
    --mcp-config "$MCP_CONFIG" --strict-mcp-config \
    --allowedTools Bash Read Write Edit Glob Grep Skill mcp__lyra \
    --add-dir "$ROOT" \
    >>"$LOG" 2>&1
  STATUS=$?
else
  "$CLAUDE_BIN" -p "$PROMPT 대상은 설치판(로컬)이야." \
    --allowedTools Bash Read Write Edit Glob Grep Skill \
    --add-dir "$ROOT" \
    >>"$LOG" 2>&1
  STATUS=$?
fi

if [ $STATUS -eq 0 ]; then
  notify "Lyra 주보 자동 생성 완료" "이번 주 예배 순서 초안이 준비됐습니다($TARGET). 찬양대 가사·새가족·설교 인용 성구는 확인이 필요합니다."
else
  notify "Lyra 주보 자동 생성 실패" "실패했습니다 (종료코드 $STATUS, 대상 $TARGET). data/bulletins/cron.log 를 확인하세요."
fi
exit $STATUS
