#!/bin/zsh
# 매주 토요일 launchd가 부르는 진입점 — 주보를 받아 그 주 예배 순서를 만든다.
# 수동 실행: zsh scripts/weekly-bulletin-cron.sh
#
# 1부·2부 예배를 클라우드 Lyra에 만든다(2027 순서 — docs/weekly-bulletin-2027.md). 대상은 LYRA_TARGET 또는
# ~/.config/lyra/target = "cloud"여야 한다(설치판은 읽기 전용이라 만들지 않는다 — 크게 실패하고 알린다).
# Access 서비스 토큰은 키체인에 있고 headersHelper가 꺼낸다(~/.config/lyra/mcp-cloud.json — cloud/README.md "주보 자동화").
# Base 두 개와 그해 주제찬양은 ~/.config/lyra/weekly.json.
set -uo pipefail

export PATH="/Users/jisubpark/.local/bin:/Users/jisubpark/.bun/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
ROOT="${LYRA_ROOT:-/Users/jisubpark/code/lyra}"
LOG_DIR="${LYRA_LOG_DIR:-$ROOT/data/bulletins}"
CLAUDE_BIN="${LYRA_CLAUDE_BIN:-claude}"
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

# 보고 파일(작업 창을 열지 않아도 읽는 곳): $LOG_DIR/latest-report.json · latest-report.md — 만드는 것은 scripts/weekly-services.js
fail() {   # fail <종료코드> <이유> — 알림 + 보고 파일에 남긴다
  bun run scripts/weekly-services.js fail "$2" >>"$LOG" 2>&1
  notify "Lyra 주보 자동 생성 실패" "$2 (종료코드 $1). cron.log를 확인하세요."
  exit "$1"
}
if ! bun run scripts/weekly-services.js start >>"$LOG" 2>&1; then
  # bun조차 못 돌면 스크립트가 보고를 못 쓴다 → 여기서 직접(지난주 보고를 이번 주 것으로 읽지 않게)
  printf '{"status":"failed","date":null,"error":"weekly-services.js를 실행하지 못했습니다 — cron.log를 확인하세요"}\n' >"$LOG_DIR/latest-report.json"
  printf '# 주일예배 자동 준비 — 실패\n\nweekly-services.js를 실행하지 못했습니다. cron.log를 확인하세요.\n' >"$LOG_DIR/latest-report.md"
  notify "Lyra 주보 자동 생성 실패" "weekly-services.js를 실행하지 못했습니다. cron.log를 확인하세요."
  exit 1
fi
[ "$TARGET" = "cloud" ] || fail 2 "1부·2부 예배는 클라우드에만 만듭니다 — ~/.config/lyra/target이 ${TARGET}입니다"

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
  fail $CODE "$WHY"
fi
echo "[확인] $CHECK" >>"$LOG"
if echo "$CHECK" | grep -q '"warning"'; then
  notify "Lyra 서비스 토큰 만료 임박" "$(echo "$CHECK" | sed -E 's/.*"warning":"([^"]*)".*/\1/')"
fi

# ② Claude는 주보를 읽어 spec.json을 쓰고 weekly-services.js를 돌린다. MCP는 아예 주지 않는다(--strict-mcp-config, 설정 없음) —
#    Lyra에 쓰는 길은 그 스크립트 하나뿐이다. 15분 안에 안 끝나면 멈춘다(09:45에 Lyra 봇이 이어받는다).
PROMPT="weekly-bulletin 스킬을 사용해 이번 주 주보로 주일 1부예배와 2부예배를 만들어줘. 묻지 말고 끝까지 진행하고, 확실하지 않은 것은 스펙의 notes에 적어줘."
LIMIT=()
command -v timeout >/dev/null 2>&1 && LIMIT=(timeout -k 20 "${LYRA_CLAUDE_TIMEOUT:-900}")
"${LIMIT[@]}" "$CLAUDE_BIN" -p "$PROMPT" --strict-mcp-config \
  --allowedTools Bash Read Write Edit Glob Grep Skill \
  --add-dir "$ROOT" \
  >>"$LOG" 2>&1
CLAUDE_STATUS=$?
[ $CLAUDE_STATUS -eq 0 ] || echo "[Claude 종료코드 $CLAUDE_STATUS] 저장된 스펙이 있으면 이어서 만든다" >>"$LOG"

# ③ 마무리 — 둘 다 됐으면 아무 일도 안 하고, 아니면 저장된 스펙으로 마저 만든다(이미 있는 예배는 다시 만들지 않는다).
bun run scripts/weekly-services.js finish --claude-exit $CLAUDE_STATUS >>"$LOG" 2>&1
STATUS=$?
REPORT="$LOG_DIR/latest-report.md"
case $STATUS in
  0) notify "Lyra 주일예배 준비 완료" "1부·2부 예배가 준비됐습니다. 빈 곳(찬양 곡·찬양대 가사)은 $REPORT 를 보세요." ;;
  7) notify "Lyra 주일예배 한 부만 준비됨" "한 부를 만들지 못했습니다. $REPORT 를 확인하세요." ;;
  *) notify "Lyra 주보 자동 생성 실패" "실패했습니다 (종료코드 $STATUS, Claude $CLAUDE_STATUS). $REPORT 와 cron.log를 확인하세요." ;;
esac
exit $STATUS
