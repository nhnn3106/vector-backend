#!/usr/bin/env bash
# Quản lý MÁY DỮ LIỆU (Postgres + Mongo + RabbitMQ + Redis) — chạy NGAY TRÊN máy dữ liệu, trong thư
# mục chứa docker-compose.data.yml và .env (mặc định ~/vector-data, đặt DATA_DIR để đổi).
#
#   bash data.sh up                 # pull image mới (cùng tag trong compose) rồi tạo lại container đổi cấu hình
#   bash data.sh status             # trạng thái container, RAM, ổ đĩa, kết nối đang mở
#   bash data.sh backup             # dump 5 DB Postgres + Mongo vào $DATA_DIR/backups/<thời điểm>/ (giữ KEEP bản)
#   bash data.sh restore <thư mục>  # nạp lại từ một thư mục backup (DỪNG ứng dụng ở máy dịch vụ trước)
#
# Cập nhật file từ repo (chạy trên máy có repo vector-backend):
#   scp docker-compose.data.yml deploy/data.sh ubuntu@<IP công khai máy dữ liệu>:vector-data/
# Mật khẩu chỉ nằm trong $DATA_DIR/.env (chmod 600), không bao giờ in ra.
set -euo pipefail

DATA_DIR=${DATA_DIR:-$HOME/vector-data}
KEEP=${KEEP:-7}
PG_DBS="iam-service vector-fleet order-service dispatcher-service payment-service"
cd "$DATA_DIR"
[ -f docker-compose.data.yml ] || { echo "Thiếu $DATA_DIR/docker-compose.data.yml" >&2; exit 1; }
[ -f .env ] || { echo "Thiếu $DATA_DIR/.env" >&2; exit 1; }

envval() { { grep -E "^$1=" .env || true; } | tail -1 | cut -d= -f2- | tr -d '\042\047\015'; }
PG_USER=$(envval VECTOR_PG_USER)
MONGO_USER=$(envval VECTOR_MONGO_USER)
MONGO_PASSWORD=$(envval VECTOR_MONGO_PASSWORD)

dc() { docker compose -f docker-compose.data.yml "$@"; }

wait_healthy() {
  local deadline=$((SECONDS + 300)) pending c
  while :; do
    pending=""
    for c in vector_pg vector_mongo vector_rabbitmq vector_redis; do
      [ "$(docker inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null)" = healthy ] || pending="$pending $c"
    done
    [ -z "$pending" ] && { echo "Máy dữ liệu: cả 4 container healthy."; return 0; }
    [ $SECONDS -ge $deadline ] && { echo "Quá 300 s chưa healthy:$pending" >&2; return 1; }
    sleep 5
  done
}

case "${1:-}" in
  up)
    dc pull
    dc up -d
    wait_healthy
    docker image prune -f >/dev/null || true
    ;;

  status)
    docker ps --format '{{.Names}}\t{{.Status}}' --filter name=vector_
    free -m | sed -n 2p
    df -h / | tail -1
    echo "Kết nối Postgres theo DB:"
    docker exec vector_pg psql -U "$PG_USER" -d postgres -Atc \
      "select datname, count(*) from pg_stat_activity where backend_type = 'client backend' group by 1 order by 1"
    echo "Kết nối RabbitMQ: $(docker exec vector_rabbitmq rabbitmqctl list_connections -q name 2>/dev/null | tail -n +2 | wc -l)"
    ;;

  backup)
    out="$DATA_DIR/backups/$(date -u +%Y%m%dT%H%M%SZ)"
    mkdir -p "$out"
    for db in $PG_DBS; do
      docker exec vector_pg pg_dump -U "$PG_USER" -Fc -d "$db" > "$out/$db.dump"
    done
    docker exec vector_mongo mongodump --quiet -u "$MONGO_USER" -p "$MONGO_PASSWORD" \
      --authenticationDatabase admin --archive --gzip > "$out/mongo.archive.gz"
    du -sh "$out"
    # Giữ KEEP bản mới nhất.
    ls -1d "$DATA_DIR"/backups/*/ 2>/dev/null | sort | head -n -"$KEEP" | xargs -r rm -rf
    ;;

  restore)
    src=${2:?Cách dùng: data.sh restore <thư mục backup>}
    for db in $PG_DBS; do
      [ -f "$src/$db.dump" ] || { echo "Thiếu $src/$db.dump" >&2; exit 1; }
    done
    [ -f "$src/mongo.archive.gz" ] || { echo "Thiếu $src/mongo.archive.gz" >&2; exit 1; }
    echo "Ghi đè dữ liệu hiện tại bằng $src. Ứng dụng ở máy dịch vụ phải đang DỪNG."
    read -r -p "Gõ RESTORE để tiếp tục: " ok
    [ "$ok" = RESTORE ] || { echo "Huỷ."; exit 1; }
    for db in $PG_DBS; do
      docker exec vector_pg psql -U "$PG_USER" -d postgres -qc "create database \"$db\"" 2>/dev/null || true
      docker exec -i vector_pg pg_restore -U "$PG_USER" -d "$db" --clean --if-exists --no-owner \
        --role="$PG_USER" < "$src/$db.dump"
      echo "Đã nạp $db"
    done
    docker exec -i vector_mongo mongorestore --quiet -u "$MONGO_USER" -p "$MONGO_PASSWORD" \
      --authenticationDatabase admin --drop --archive --gzip \
      --nsExclude='admin.*' --nsExclude='config.*' --nsExclude='local.*' < "$src/mongo.archive.gz"
    echo "Đã nạp Mongo"
    ;;

  *)
    sed -n '2,13p' "$0"
    exit 1
    ;;
esac
