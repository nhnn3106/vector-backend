Write-Host "Downloading vietnam-latest.osm.pbf..."
curl.exe -L -o ".\osrm-data\vietnam-latest.osm.pbf" "https://download.geofabrik.de/asia/vietnam-latest.osm.pbf"

# Khung phủ toàn TP.HCM (địa giới trước 07/2025: Củ Chi, Cần Giờ, Nhà Bè, Thủ Đức)
# cùng Dĩ An, Thuận An, Biên Hoà. Khung cũ 106.50,10.70,106.85,10.90 chỉ có nội
# thành: điểm ngoài khung bị OSRM gắn về mép bản đồ và tính sai quãng đường
# (xem OSRM_MAX_SNAP_METERS trong ai-routing-service). Điểm ngoài khung này sẽ
# tự chuyển sang Mapbox.
# "-s simple" đọc một lượt, ít RAM: chiến lược mặc định hết bộ nhớ khi Docker
# chỉ có ~3GB mà các service khác đang chạy.
Write-Host "Extracting Ho Chi Minh City from Vietnam map using Osmium..."
docker run --rm -v "$($PWD.Path)\osrm-data:/data" ubuntu:22.04 bash -c "apt-get update && apt-get install -y osmium-tool && osmium extract -s simple -b 106.33,10.35,107.05,11.20 /data/vietnam-latest.osm.pbf -o /data/hcmc.osm.pbf --overwrite"

if ($LASTEXITCODE -ne 0) {
    Write-Host "Osmium extraction failed!" -ForegroundColor Red
    exit $LASTEXITCODE
}

Write-Host "Starting OSRM extraction for HCMC..."
docker run --rm -t -v "$($PWD.Path)\osrm-data:/data" osrm/osrm-backend osrm-extract -p /opt/car.lua /data/hcmc.osm.pbf

Write-Host "Partitioning..."
docker run --rm -t -v "$($PWD.Path)\osrm-data:/data" osrm/osrm-backend osrm-partition /data/hcmc.osrm

Write-Host "Customizing..."
docker run --rm -t -v "$($PWD.Path)\osrm-data:/data" osrm/osrm-backend osrm-customize /data/hcmc.osrm

Write-Host "Done! Please run: docker compose start osrm" -ForegroundColor Green
