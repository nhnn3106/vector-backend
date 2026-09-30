package fit.iuh.se.orderservice.config;

import fit.iuh.se.orderservice.enums.MembershipTier;
import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;

/**
 * Bảng ngưỡng và quyền lợi của hạng thành viên. Giá trị mặc định nằm ngay đây;
 * muốn đổi thì ghi đè bằng {@code tier.*} trong application.properties / biến
 * môi trường (vd. {@code tier.driver.levels[1].platform-fee-rate=0.085}).
 */
@Getter
@Setter
@Component
@ConfigurationProperties(prefix = "tier")
public class TierProperties {
    /** Doanh nghiệp được sửa đánh giá trong ngần này ngày kể từ lúc đơn giao xong. */
    private int ratingEditWindowDays = 7;
    private Driver driver = new Driver();
    private Enterprise enterprise = new Enterprise();

    @Getter
    @Setter
    public static class Driver {
        /** Số đánh giá gần nhất dùng để tính điểm trung bình. */
        private int ratingWindow = 50;
        /** Điểm mặc định của tài xế mới, trộn vào trung bình như {@link #priorWeight} đánh giá ảo. */
        private double priorStars = 5.0;
        private int priorWeight = 5;
        /** Cửa sổ ngày tính tỉ lệ thành công / đúng hạn và số đơn giao. */
        private int outcomeWindowDays = 90;
        /** Ít kết quả hơn mức này thì coi tỉ lệ là 100% — vài đơn đầu không đủ nói lên gì. */
        private int minOutcomesForRates = 10;
        /** Giao muộn hơn ETA đã hứa trong khoảng này vẫn tính là đúng hạn. */
        private int onTimeToleranceMinutes = 15;
        /** Xét mưa trong ngần này phút trước lúc giao (tại điểm giao) để nới dung sai. */
        private int rainWindowMinutes = 60;
        /**
         * Nới thêm dung sai đúng hạn khi trời mưa, theo cường độ mưa lớn nhất
         * (mm/h) trong {@link #rainWindowMinutes}: mưa nhỏ / vừa / to. Khách đã
         * trả phụ phí mưa vì đường chậm hơn — tài xế không được bị ghi trễ vì
         * chính lý do đó.
         */
        private List<RainTolerance> rainTolerance = new ArrayList<>(List.of(
                new RainTolerance(0.5, 5),
                new RainTolerance(2.5, 15),
                new RainTolerance(7.6, 30)));

        /** Số phút nới thêm cho cường độ mưa này; 0 khi không mưa hoặc không có dữ liệu. */
        public int extraMinutesForRain(Double rainMmPerHour) {
            if (rainMmPerHour == null) {
                return 0;
            }
            return rainTolerance.stream()
                    .filter(level -> rainMmPerHour >= level.getMinMmPerHour())
                    .mapToInt(RainTolerance::getExtraMinutes)
                    .max()
                    .orElse(0);
        }
        /** Phí nền tảng khi tài xế chưa có hạng (chưa chạy lần xét nào). */
        private BigDecimal defaultPlatformFeeRate = new BigDecimal("0.10");
        private List<DriverLevel> levels = new ArrayList<>(List.of(
                new DriverLevel(MembershipTier.DONG, 0, 0, 0, 0, new BigDecimal("0.10")),
                new DriverLevel(MembershipTier.BAC, 4.3, 0.90, 0.80, 20, new BigDecimal("0.09")),
                new DriverLevel(MembershipTier.VANG, 4.6, 0.95, 0.90, 50, new BigDecimal("0.08")),
                new DriverLevel(MembershipTier.KIM_CUONG, 4.8, 0.98, 0.95, 100, new BigDecimal("0.07"))));
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    public static class RainTolerance {
        private double minMmPerHour;
        private int extraMinutes;
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    public static class DriverLevel {
        private MembershipTier tier;
        private double minAvgRating;
        private double minSuccessRate;
        private double minOnTimeRate;
        /** Số đơn giao thành công tối thiểu trong cửa sổ — ngưỡng để được xét hạng. */
        private int minDeliveries;
        private BigDecimal platformFeeRate;
    }

    @Getter
    @Setter
    public static class Enterprise {
        /** Cửa sổ ngày đếm số đơn giao thành công. */
        private int windowDays = 30;
        private List<EnterpriseLevel> levels = new ArrayList<>(List.of(
                new EnterpriseLevel(MembershipTier.DONG, 0, BigDecimal.ZERO),
                new EnterpriseLevel(MembershipTier.BAC, 20, new BigDecimal("0.03")),
                new EnterpriseLevel(MembershipTier.VANG, 100, new BigDecimal("0.05")),
                new EnterpriseLevel(MembershipTier.KIM_CUONG, 300, new BigDecimal("0.08"))));
    }

    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    public static class EnterpriseLevel {
        private MembershipTier tier;
        private int minDeliveredOrders;
        private BigDecimal discountRate;
    }
}
