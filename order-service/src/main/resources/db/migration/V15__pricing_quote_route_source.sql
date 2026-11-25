-- Nguồn quãng đường của báo giá (kiểm thử tải 24/11/2026): osrm | cache | mapbox | estimate.
-- estimate = OSRM bận nên ai-routing ước tính theo đường chim bay × hệ số đường.
-- Null = báo giá trước khi có cột này.
ALTER TABLE pricing_quotes ADD COLUMN IF NOT EXISTS route_source VARCHAR(16);
