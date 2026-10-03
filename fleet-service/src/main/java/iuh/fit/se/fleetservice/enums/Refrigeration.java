package iuh.fit.se.fleetservice.enums;

/**
 * Năng lực lạnh của thùng xe, theo "Loại phương tiện" trên giấy đăng kiểm:
 * xe bảo ôn → CHILLED, xe đông lạnh → FROZEN (chở được cả hàng mát).
 * Chỉ có hiệu lực điều phối khi VehicleCategories.refrigerationVerified = true.
 */
public enum Refrigeration {
    NONE, CHILLED, FROZEN
}
