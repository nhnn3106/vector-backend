Write-Host "Cleaning up old corrupted files..."
Remove-Item -Force -ErrorAction SilentlyContinue .\osrm-data\*

Write-Host "Downloading HoChiMinh.osm.pbf (Smaller map to save RAM)..."
curl.exe -L -o ".\osrm-data\HoChiMinh.osm.pbf" "https://download.bbbike.org/osm/bbbike/HoChiMinh/HoChiMinh.osm.pbf"

Write-Host "Download complete. Starting OSRM extraction..."
# osrm-extract
docker run --rm -t -v "$($PWD.Path)\osrm-data:/data" osrm/osrm-backend osrm-extract -p /opt/car.lua /data/HoChiMinh.osm.pbf

if ($LASTEXITCODE -ne 0) {
    Write-Host "Extraction failed! Please check if the file downloaded completely." -ForegroundColor Red
    exit $LASTEXITCODE
}

Write-Host "Extraction complete. Starting OSRM partition..."
# osrm-partition
docker run --rm -t -v "$($PWD.Path)\osrm-data:/data" osrm/osrm-backend osrm-partition /data/HoChiMinh.osrm

Write-Host "Partition complete. Starting OSRM customize..."
# osrm-customize
docker run --rm -t -v "$($PWD.Path)\osrm-data:/data" osrm/osrm-backend osrm-customize /data/HoChiMinh.osrm

Write-Host "Customize complete. All OSRM files are ready!" -ForegroundColor Green
