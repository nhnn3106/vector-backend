Write-Host "Resuming download of vietnam-latest.osm.pbf..."
curl.exe -C - -L -o ".\osrm-data\vietnam-latest.osm.pbf" "https://download.geofabrik.de/asia/vietnam-latest.osm.pbf"

Write-Host "Extracting Ho Chi Minh City from Vietnam map using Osmium (this solves the RAM issue!)..."
docker run --rm -v "$($PWD.Path)\osrm-data:/data" ubuntu:22.04 bash -c "apt-get update && apt-get install -y osmium-tool && osmium extract -b 106.50,10.70,106.85,10.90 /data/vietnam-latest.osm.pbf -o /data/hcmc.osm.pbf --overwrite"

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
