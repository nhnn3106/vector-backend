#!/usr/bin/env bash
# So các bản chép của file dùng chung giữa service (Q1: chép vào từng service,
# không tách module). Mỗi nhóm là một danh sách file phải giống nhau, bỏ qua
# dòng "package". Có nhóm nào lệch thì exit 1.
#
# Thêm nhóm mới: gọi check_group "<tên>" file1 file2 ...
cd "$(dirname "$0")/.." || exit 2

norm() { grep -v '^package ' "$1" | tr -d '\r'; }

status=0
check_group() {
  local name=$1; shift
  local files=("$@")
  local ref
  for f in "${files[@]}"; do
    [ -f "$f" ] || { echo "THIEU: $f ($name)"; status=1; return; }
  done
  ref=$(norm "${files[0]}") || { status=2; return; }
  local ok=1
  for f in "${files[@]:1}"; do
    if [ "$ref" != "$(norm "$f")" ]; then
      echo "LECH: $f khac ${files[0]} ($name)"; ok=0; status=1
    fi
  done
  [ $ok -eq 1 ] && echo "OK: ${#files[@]} ban $name giong nhau"
}

check_group HttpClients \
  order-service/src/main/java/fit/iuh/se/orderservice/config/HttpClients.java \
  payment-service/src/main/java/fit/iuh/se/paymentservice/config/HttpClients.java \
  iam-service/src/main/java/fit/iuh/se/iamservice/config/HttpClients.java \
  storage-service/src/main/java/fit/iuh/se/storageservice/config/HttpClients.java

check_group JwtAuthenticationFilter \
  order-service/src/main/java/fit/iuh/se/orderservice/security/JwtAuthenticationFilter.java \
  payment-service/src/main/java/fit/iuh/se/paymentservice/security/JwtAuthenticationFilter.java \
  fleet-service/src/main/java/iuh/fit/se/fleetservice/security/JwtAuthenticationFilter.java \
  storage-service/src/main/java/fit/iuh/se/storageservice/security/JwtAuthenticationFilter.java

check_group Resilient \
  order-service/src/main/java/fit/iuh/se/orderservice/client/Resilient.java \
  payment-service/src/main/java/fit/iuh/se/paymentservice/client/Resilient.java

check_group ResilienceConfig \
  order-service/src/main/java/fit/iuh/se/orderservice/client/ResilienceConfig.java \
  payment-service/src/main/java/fit/iuh/se/paymentservice/client/ResilienceConfig.java

exit $status
