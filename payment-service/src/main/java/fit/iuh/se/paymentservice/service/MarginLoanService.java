package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.util.Map;

@Service
@RequiredArgsConstructor
@Slf4j
public class MarginLoanService {

    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final RestTemplate restTemplate;
    private final WalletKeyResolver walletKeyResolver;

    @Value("${dispatcher-service.url:http://localhost:8086}")
    private String dispatcherServiceUrl;

    @Value("${app.margin-loan.min-days-active:30}")
    private int minDaysActive;

    @Value("${app.margin-loan.min-completed-trips:50}")
    private int minCompletedTrips;

    /**
     * Kết quả xét duyệt, trả về cho app để hiện rõ còn thiếu bao nhiêu thay vì
     * chỉ báo "không đủ điều kiện".
     */
    public record MarginLoanEligibility(
            boolean eligible,
            int daysActive,
            int completedTrips,
            int requiredDaysActive,
            int requiredCompletedTrips,
            String reason) {
    }

    /**
     * Hỏi dispatcher-service số liệu thật của tài xế.
     *
     * <p>Dispatcher là nơi duy nhất biết một chuyến đã hoàn thành hay chưa, và
     * chuyến đầu tiên của tài xế rơi vào lúc nào.
     */
    public MarginLoanEligibility checkEligibility(String driverId) {
        int daysActive = 0;
        int completedTrips = 0;
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> stats = restTemplate.getForObject(
                    dispatcherServiceUrl + "/api/v1/drivers/" + driverId + "/stats", Map.class);
            if (stats != null) {
                daysActive = toInt(stats.get("daysActive"));
                completedTrips = toInt(stats.get("completedManifests"));
            }
        } catch (Exception ex) {
            // Không tra được thì coi như chưa đủ điều kiện: cho vay dựa trên số
            // liệu không xác minh được là rủi ro tài chính thật.
            log.warn("Không lấy được thống kê tài xế {} từ dispatcher: {}", driverId, ex.getMessage());
            return new MarginLoanEligibility(false, 0, 0, minDaysActive, minCompletedTrips,
                    "Chưa xác minh được lịch sử hoạt động. Vui lòng thử lại sau.");
        }

        if (daysActive < minDaysActive || completedTrips < minCompletedTrips) {
            return new MarginLoanEligibility(false, daysActive, completedTrips, minDaysActive, minCompletedTrips,
                    "Cần hoạt động tối thiểu " + minDaysActive + " ngày và " + minCompletedTrips
                            + " chuyến hoàn thành. Hiện tại: " + daysActive + " ngày, " + completedTrips + " chuyến.");
        }
        return new MarginLoanEligibility(true, daysActive, completedTrips, minDaysActive, minCompletedTrips,
                "Đủ điều kiện vay ký quỹ.");
    }

    @Transactional
    public void requestMarginLoan(String driverId, BigDecimal requestedAmount) {
        log.info("Tài xế {} xin vay ký quỹ {}", driverId, requestedAmount);

        if (requestedAmount == null || requestedAmount.compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("Số tiền vay phải lớn hơn 0.");
        }

        MarginLoanEligibility eligibility = checkEligibility(driverId);
        if (!eligibility.eligible()) {
            throw new IllegalStateException(eligibility.reason());
        }

        // Thống kê tra theo id hồ sơ Fleet (dispatcher hiểu id đó), còn ví thì
        // luôn bám khoá chuẩn.
        String walletKey = walletKeyResolver.canonical(driverId);
        Wallet wallet = walletRepository.findByUserIdWithLock(walletKey)
                .orElseThrow(() -> new IllegalArgumentException("Không tìm thấy ví của tài xế " + driverId));

        BigDecimal availableCredit = wallet.getCreditLimit().subtract(wallet.getMarginLoanBalance());
        if (requestedAmount.compareTo(availableCredit) > 0) {
            throw new IllegalStateException(
                    "Số tiền yêu cầu vượt quá hạn mức tín dụng khả dụng. Khả dụng: " + availableCredit.longValue() + " đ.");
        }

        BigDecimal balanceBefore = wallet.getDepositBalance();
        wallet.setDepositBalance(balanceBefore.add(requestedAmount));
        wallet.setMarginLoanBalance(wallet.getMarginLoanBalance().add(requestedAmount));
        walletRepository.save(wallet);

        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(requestedAmount)
                .balanceBefore(balanceBefore)
                .balanceAfter(wallet.getDepositBalance())
                .referenceId("LOAN-" + System.currentTimeMillis())
                .referenceType("MARGIN_LOAN")
                .transactionType(TransactionType.MARGIN_LOAN_DISBURSEMENT)
                .status(TransactionStatus.SUCCESS)
                .description("Giải ngân vay ký quỹ")
                .build());

        log.info("Đã giải ngân vay ký quỹ. Tài xế: {}, số tiền: {}, dư nợ mới: {}",
                driverId, requestedAmount, wallet.getMarginLoanBalance());
    }

    private int toInt(Object value) {
        return value instanceof Number number ? number.intValue() : 0;
    }
}
