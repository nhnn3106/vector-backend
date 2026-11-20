package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.PricingUnavailableException;
import fit.iuh.se.orderservice.client.FleetGateway;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClientException;

import java.util.Map;
import java.util.UUID;

/**
 * Đổi id người dùng IAM (JWT sub) sang id hồ sơ tài xế bên fleet — đánh giá và
 * hạng tài xế đều khoá theo id fleet (giống shipment_units.driver_id).
 * Gọi qua FleetGateway (breaker + retry, khoá nội bộ gắn ở RestTemplate).
 */
@Service
@RequiredArgsConstructor
public class FleetDriverResolver {
    private final FleetGateway fleetGateway;

    public UUID resolveFleetDriverId(UUID iamUserId) {
        if (iamUserId == null) {
            throw new ForbiddenException("Không xác định được tài khoản tài xế.");
        }
        try {
            Map<?, ?> body = fleetGateway.driverByUserId(iamUserId);
            Object id = body != null ? body.get("id") : null;
            if (id == null) {
                throw new ForbiddenException("Tài khoản này chưa có hồ sơ tài xế.");
            }
            return UUID.fromString(id.toString());
        } catch (HttpClientErrorException.NotFound exception) {
            throw new ForbiddenException("Tài khoản này chưa có hồ sơ tài xế.");
        } catch (RestClientException exception) {
            throw new PricingUnavailableException("Không tra được hồ sơ tài xế, vui lòng thử lại.", exception);
        }
    }
}
