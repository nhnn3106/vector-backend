package fit.iuh.se.orderservice.service;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import fit.iuh.se.orderservice.client.DispatcherGateway;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.util.Optional;

/**
 * Hỏi dispatcher-service tỉ lệ cầu/cung quanh điểm lấy để ai-routing-service
 * cộng phụ phí khi thiếu tài xế. Mọi lỗi (timeout, dispatcher tắt, chưa cấu
 * hình key) đều trả về rỗng — báo giá khi đó không có phụ phí cung – cầu chứ
 * không được chặn doanh nghiệp đặt đơn chỉ vì thiếu một tín hiệu định giá.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DemandPressureClient {
    private final DispatcherGateway dispatcher;

    public Optional<Double> demandRatio(double pickupLat, double pickupLng) {
        if (!dispatcher.configured()) {
            return Optional.empty();
        }
        try {
            DemandPressure pressure = dispatcher.demandPressure(pickupLat, pickupLng, DemandPressure.class);
            if (pressure == null || pressure.demandRatio() == null
                    || !Double.isFinite(pressure.demandRatio()) || pressure.demandRatio() < 0) {
                return Optional.empty();
            }
            return Optional.of(pressure.demandRatio());
        } catch (Exception e) {
            log.warn("Không lấy được tỉ lệ cầu/cung từ dispatcher-service, báo giá không có phụ phí cung – cầu: {}",
                    e.getMessage());
            return Optional.empty();
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record DemandPressure(Double demandRatio) {
    }
}
