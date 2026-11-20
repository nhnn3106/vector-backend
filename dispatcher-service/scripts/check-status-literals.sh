#!/usr/bin/env bash
# Kiểm literal trạng thái manifest/stop còn sót trong src/dispatch (dùng hằng ở src/entities/statuses.ts).
# Bỏ qua: stop-status-event-publisher (trạng thái outbox, miền khác), *.spec.ts, *.fixture.ts, statuses.ts, gom lô giờ cao điểm, module agent, DTO/schema agent,
# và mọi dòng có dấu `status-literal-ok` (kèm lý do) hoặc `status-literal-ok-next` ở dòng trước.
# Chạy: bash scripts/check-status-literals.sh   (exit 1 nếu còn literal)
set -u
cd "$(dirname "$0")/.."

VALUES="OFFERED|ASSIGNED|IN_PROGRESS|ARRIVED|SUCCESS|FAILED|COMPLETED|CANCELED|REJECTED|ABORTED_INCIDENT|PENDING"
hits=$(
  find src/dispatch -name '*.ts' \
    ! -name '*.spec.ts' ! -name '*.fixture.ts' ! -name 'statuses.ts' \
    ! -name 'peak-hour-batch*' ! -name 'stop-status-event-publisher.service.ts' ! -name 'agent-*' ! -path '*/dto/agent-*' \
    -print0 |
  xargs -0 grep -nE "'($VALUES)'|\"($VALUES)\"" |
  grep -E "[sS]tatus" |
  grep -v 'status-literal-ok' |
  grep -vE "planGlobalBatch|peakHourBatch"
)
if [ -n "$hits" ]; then
  echo "Còn literal trạng thái (dùng ManifestStatus/StopStatus/... trong src/entities/statuses.ts):"
  echo "$hits"
  exit 1
fi
echo "OK: không còn literal trạng thái manifest/stop."
