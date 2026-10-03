package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.request.PricingPackageRequest;
import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import fit.iuh.se.orderservice.exception.BadRequestException;

import java.util.List;

/**
 * Cờ hàng đi vào báo giá: một mức nhiệt cho cả đơn (không trộn — xe lạnh chỉ có
 * một vùng nhiệt) và số kiện dễ vỡ (mỗi kiện một khoản phí thao tác).
 * Xem PLAN_XeChuyenDung_HangDacThu.md.
 */
public final class CargoPricing {
    private CargoPricing() {
    }

    public static TemperatureRequirement temperatureOf(List<PricingPackageRequest> packages) {
        if (packages == null || packages.isEmpty()) {
            return TemperatureRequirement.AMBIENT;
        }
        List<TemperatureRequirement> distinct = packages.stream()
                .map(item -> item.getTemperatureRequirement() != null
                        ? item.getTemperatureRequirement() : TemperatureRequirement.AMBIENT)
                .distinct()
                .toList();
        if (distinct.size() > 1) {
            throw new BadRequestException(
                    "Một đơn chỉ được có một mức nhiệt độ (thường / mát / đông). Hãy tách hàng khác nhiệt độ thành đơn riêng.");
        }
        return distinct.get(0);
    }

    public static int fragileUnitsOf(List<PricingPackageRequest> packages) {
        if (packages == null) {
            return 0;
        }
        return packages.stream()
                .filter(item -> Boolean.TRUE.equals(item.getIsFragile()))
                .mapToInt(item -> Math.max(0, item.getQuantity()))
                .sum();
    }
}
