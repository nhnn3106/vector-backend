#!/usr/bin/env bash
# So 4 ban HttpClients.java (order, payment, iam, storage), bo qua dong "package".
# Khac nhau thi exit 1.
cd "$(dirname "$0")/.." || exit 2
files=(
  order-service/src/main/java/fit/iuh/se/orderservice/config/HttpClients.java
  payment-service/src/main/java/fit/iuh/se/paymentservice/config/HttpClients.java
  iam-service/src/main/java/fit/iuh/se/iamservice/config/HttpClients.java
  storage-service/src/main/java/fit/iuh/se/storageservice/config/HttpClients.java
)
norm() { grep -v '^package ' "$1" | tr -d '\r'; }
ref=$(norm "${files[0]}") || exit 2
status=0
for f in "${files[@]:1}"; do
  if [ "$ref" != "$(norm "$f")" ]; then
    echo "LECH: $f khac ${files[0]}"; status=1
  fi
done
[ $status -eq 0 ] && echo "OK: 4 ban HttpClients.java giong nhau"
exit $status
