#!/usr/bin/env bash
# Triển khai backend trên EC2 bằng image build sẵn trên Docker Hub. GitHub Actions (main.yml) gọi
# qua SSH sau khi đã build + push image; cũng chạy tay được.
#
#   bash deploy/deploy.sh <tag> [service ...]   # cập nhật các service lên <tag> (commit sha)
#   bash deploy/deploy.sh apply                  # áp lại cấu hình compose, giữ nguyên image
#   bash deploy/deploy.sh rollback               # quay về bộ tag của lần deploy trước
#
# File chỉ có trên máy chủ (không commit):
#   deploy/ec2.env   cấu hình máy chủ (mẫu: deploy/ec2.env.example), ví dụ:
#                      COMPOSE_FILES="docker-compose.yml docker-compose.images.yml docker-compose.db.yml docker-compose.prod.yml docker-compose.remote-data.yml"
#                      IMAGE_REPO=<tài khoản docker hub>/vector
#                      DATA_HOST=<IP riêng máy dữ liệu>   (khi dùng docker-compose.remote-data.yml)
#
# Postgres / Mongo chạy trên MÁY DỮ LIỆU riêng (docker-compose.data.yml, cập nhật bằng deploy/data.sh
# ngay trên máy đó); máy này chỉ chạy bộ chuyển tiếp mang cùng tên container. RabbitMQ + Redis chạy
# ngay trên máy này. Script kiểm tra máy dữ liệu trả lời được TRƯỚC khi đụng vào service nào.
#   deploy/tags.env  tag đang chạy của từng service (script tự ghi; tags.env.prev = lần trước)
# Biến môi trường tuỳ chọn: DOCKERHUB_USERNAME, DOCKERHUB_TOKEN (đăng nhập Docker Hub để pull
# repo private; GitHub Actions truyền vào, chạy tay thì `docker login` một lần là đủ).
set -euo pipefail

cd "$(dirname "$0")/.."
DEPLOY_DIR=deploy
TAGS="$DEPLOY_DIR/tags.env"
APP_SERVICES="iam-service fleet-service order-service payment-service storage-service dispatcher-service location-service notification-service chat-service api-gateway ai-routing-service ai-routing-pricing"
# t3.medium khởi động 5 service Java cùng lúc mất vài phút.
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-600}

[ -f "$DEPLOY_DIR/ec2.env" ] && { set -a; . "$DEPLOY_DIR/ec2.env"; set +a; }
COMPOSE_FILES=${COMPOSE_FILES:-"docker-compose.yml docker-compose.images.yml"}
[ -f .env ] || { echo "Thiếu vector-backend/.env trên máy chủ" >&2; exit 1; }

dc() {
  local args=()
  for f in $COMPOSE_FILES; do args+=(-f "$f"); done
  docker compose "${args[@]}" "$@"
}

# Có docker-compose.remote-data.yml thì phải tới được máy dữ liệu, nếu không service sẽ khởi động
# lỗi rồi bị rollback vô ích — dừng sớm với thông báo rõ ràng.
check_data_host() {
  case " $COMPOSE_FILES " in *" docker-compose.remote-data.yml "*) ;; *) return 0;; esac
  : "${DATA_HOST:?COMPOSE_FILES có docker-compose.remote-data.yml nhưng chưa đặt DATA_HOST trong deploy/ec2.env}"
  local port down=""
  for port in 5432 27017; do
    timeout 5 bash -c "</dev/tcp/$DATA_HOST/$port" 2>/dev/null || down="$down $port"
  done
  if [ -n "$down" ]; then
    echo "Máy dữ liệu $DATA_HOST không trả lời ở cổng:$down — kiểm tra instance đang chạy," >&2
    echo "security group, và 'bash data.sh status' trên máy dữ liệu. Chưa thay đổi gì." >&2
    exit 1
  fi
}

# iam-service -> IAM_SERVICE_TAG
tag_var() { echo "$1" | tr 'a-z-' 'A-Z_' | sed 's/$/_TAG/'; }

load_tags() {
  touch "$TAGS"
  set -a; . "$TAGS"; set +a
}

set_tag() {
  local var; var=$(tag_var "$1")
  grep -v "^$var=" "$TAGS" > "$TAGS.tmp" || true
  echo "$var=$2" >> "$TAGS.tmp"
  mv "$TAGS.tmp" "$TAGS"
}

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) pending
  while :; do
    pending=""
    for svc in $APP_SERVICES; do
      local id status
      id=$(dc ps -q "$svc" 2>/dev/null || true)
      status=$([ -n "$id" ] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)
      [ "$status" = healthy ] || pending="$pending $svc($status)"
    done
    [ -z "$pending" ] && { echo "Tất cả service healthy."; return 0; }
    if [ $SECONDS -ge $deadline ]; then
      echo "Quá ${HEALTH_TIMEOUT}s chưa healthy:$pending" >&2
      return 1
    fi
    sleep 5
  done
}

apply() {
  load_tags
  # Không truyền danh sách service: compose chỉ tạo lại container có image hoặc
  # cấu hình (compose, .env) thay đổi; --no-build để không bao giờ build trên máy chủ.
  dc up -d --no-build
}

check_data_host

if [ -n "${DOCKERHUB_TOKEN:-}" ]; then
  echo "$DOCKERHUB_TOKEN" | docker login -u "${DOCKERHUB_USERNAME:?}" --password-stdin >/dev/null
fi

if [ "${1:-}" = apply ]; then
  # Chỉ sửa compose / deploy (không có image mới): áp lại cấu hình với tag đang chạy.
  touch "$TAGS"
  cp "$TAGS" "$TAGS.prev"
  apply
  wait_healthy
  exit $?
fi

if [ "${1:-}" = rollback ]; then
  [ -f "$TAGS.prev" ] || { echo "Không có tags.env.prev để quay lại" >&2; exit 1; }
  cp "$TAGS.prev" "$TAGS"
  apply
  wait_healthy
  exit $?
fi

TAG=${1:?Cách dùng: deploy.sh <tag> [service ...] | deploy.sh rollback}
shift
SERVICES=${*:-$APP_SERVICES}

touch "$TAGS"
cp "$TAGS" "$TAGS.prev"
for svc in $SERVICES; do set_tag "$svc" "$TAG"; done
load_tags

echo "Pull image tag $TAG cho: $SERVICES"
# shellcheck disable=SC2086
dc pull $SERVICES
apply

if ! wait_healthy; then
  echo "Deploy lỗi — log 80 dòng cuối của các service vừa cập nhật:" >&2
  # shellcheck disable=SC2086
  dc logs --tail=80 $SERVICES >&2 || true
  echo "Quay về bộ tag trước..." >&2
  cp "$TAGS.prev" "$TAGS"
  apply
  wait_healthy || true
  exit 1
fi
docker image prune -f >/dev/null || true
echo "Deploy xong: $SERVICES @ $TAG"
