#!/usr/bin/env bash
# Nạp dữ liệu xuất từ DB local (db-export/<ngày>/postgres/*.dump, mongo/*.archive.gz) vào
# container vector_pg / vector_mongo trên EC2 (docker-compose.db.yml).
#
#   bash deploy/restore-db.sh ~/db-export/2026-10-12            # nạp cả Postgres + Mongo
#   ONLY=postgres bash deploy/restore-db.sh ~/db-export/...      # hoặc ONLY=mongo
#
# Chạy TRƯỚC khi bật các service ứng dụng lần đầu. Script tự dừng app service đang chạy để
# pg_restore --clean không đụng bảng đang dùng; chạy lại nhiều lần vẫn an toàn.
# Mongo dùng --drop: collection trùng tên bị thay bằng bản trong file export.
set -euo pipefail

cd "$(dirname "$0")/.."
SRC=${1:?Cách dùng: restore-db.sh <thư mục export có postgres/ và mongo/>}
ONLY=${ONLY:-all}
PG_DBS="iam-service vector-fleet order-service dispatcher-service payment-service"
MONGO_DBS="vector-chat vector-location vector-notification vector-order"
APP_SERVICES="iam-service fleet-service order-service payment-service storage-service dispatcher-service location-service notification-service chat-service api-gateway ai-routing-service"

[ -f deploy/ec2.env ] && { set -a; . deploy/ec2.env; set +a; }
COMPOSE_FILES=${COMPOSE_FILES:-"docker-compose.yml docker-compose.images.yml docker-compose.db.yml docker-compose.prod.yml"}
case " $COMPOSE_FILES " in *" docker-compose.db.yml "*) ;; *) echo "COMPOSE_FILES chưa có docker-compose.db.yml" >&2; exit 1;; esac
case " $COMPOSE_FILES " in *" docker-compose.remote-data.yml "*)
  echo "DB đang ở máy dữ liệu riêng: chạy 'bash data.sh restore <thư mục>' trên máy đó." >&2; exit 1;; esac
envval() { { grep -E "^$1=" .env || true; } | tail -1 | cut -d= -f2- | tr -d '\042\047\015'; }
VECTOR_PG_USER=${VECTOR_PG_USER:-$(envval VECTOR_PG_USER)}
VECTOR_MONGO_USER=${VECTOR_MONGO_USER:-$(envval VECTOR_MONGO_USER)}
VECTOR_PG_PASSWORD=${VECTOR_PG_PASSWORD:-$(envval VECTOR_PG_PASSWORD)}
VECTOR_MONGO_PASSWORD=${VECTOR_MONGO_PASSWORD:-$(envval VECTOR_MONGO_PASSWORD)}
: "${VECTOR_PG_USER:?Đặt VECTOR_PG_USER trong .env}" "${VECTOR_MONGO_USER:?Đặt VECTOR_MONGO_USER trong .env}" "${VECTOR_PG_PASSWORD:?Đặt VECTOR_PG_PASSWORD trong .env}" "${VECTOR_MONGO_PASSWORD:?Đặt VECTOR_MONGO_PASSWORD trong .env}"

dc() {
  local args=()
  for f in $COMPOSE_FILES; do args+=(-f "$f"); done
  docker compose "${args[@]}" "$@"
}

wait_healthy() {
  for _ in $(seq 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null)" = healthy ] && return 0
    sleep 3
  done
  echo "$1 không healthy" >&2; return 1
}

# shellcheck disable=SC2086
dc stop $APP_SERVICES >/dev/null 2>&1 || true
dc up -d postgres mongo
wait_healthy vector_pg
wait_healthy vector_mongo

if [ "$ONLY" != mongo ]; then
  for db in $PG_DBS; do
    echo "== Postgres: $db"
    if [ "$(docker exec vector_pg psql -U "$VECTOR_PG_USER" -Atc "select 1 from pg_database where datname='$db'")" != 1 ]; then
      docker exec vector_pg psql -U "$VECTOR_PG_USER" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$db\""
    fi
    docker exec -i vector_pg pg_restore -U "$VECTOR_PG_USER" --no-owner --no-acl --clean --if-exists \
      --exit-on-error -d "$db" < "$SRC/postgres/$db.dump"
    echo "   $(docker exec vector_pg psql -U "$VECTOR_PG_USER" -d "$db" -Atc "select count(*) from information_schema.tables where table_schema='public'") bảng"
  done
fi

if [ "$ONLY" != postgres ]; then
  for db in $MONGO_DBS; do
    echo "== Mongo: $db"
    docker exec -i vector_mongo mongorestore -u "$VECTOR_MONGO_USER" -p "$VECTOR_MONGO_PASSWORD" --authenticationDatabase admin \
      --archive --gzip --drop --nsInclude "$db.*" < "$SRC/mongo/$db.archive.gz"
  done
fi

echo "Xong. Bật lại ứng dụng: bash deploy/deploy.sh apply"
