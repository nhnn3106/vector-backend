package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.NumberFormat;
import java.util.Locale;

/**
 * Cấn trừ dòng tiền của một chuyến theo thứ tự ưu tiên (waterfall):
 * cước gộp → phí nền tảng → nợ vay ký quỹ → thực nhận.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class CashflowAllocationService {

    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final WalletKeyResolver walletKeyResolver;

    /** Tỉ lệ nền tảng giữ lại trên cước gộp khi không có tỉ lệ cụ thể được truyền vào. */
    private static final BigDecimal DEFAULT_PLATFORM_FEE_RATE = BigDecimal.valueOf(0.10);

    private static final NumberFormat VND_FORMAT = NumberFormat.getInstance(new Locale("vi", "VN"));

    /** Cấn trừ dòng tiền dùng tỉ lệ phí nền tảng mặc định, không có mã đơn cụ thể (vd. gọi test thủ công). */
    @Transactional
    public void processTripGrossEarnings(String driverId, String tripId, BigDecimal grossEarnings) {
        processTripGrossEarnings(driverId, tripId, null, grossEarnings, DEFAULT_PLATFORM_FEE_RATE);
    }

    /** Cấn trừ dòng tiền dùng tỉ lệ phí nền tảng tự chọn, không có mã đơn cụ thể (vd. endpoint test nội bộ). */
    @Transactional
    public void processTripGrossEarnings(String driverId, String tripId, BigDecimal grossEarnings, BigDecimal platformFeeRate) {
        processTripGrossEarnings(driverId, tripId, null, grossEarnings, platformFeeRate);
    }

    /** Cấn trừ dòng tiền dùng tỉ lệ phí nền tảng mặc định — xem {@link #processTripGrossEarnings(String, String, String, BigDecimal, BigDecimal)}. */
    @Transactional
    public void processTripGrossEarnings(String driverId, String tripId, String orderCode, BigDecimal grossEarnings) {
        processTripGrossEarnings(driverId, tripId, orderCode, grossEarnings, DEFAULT_PLATFORM_FEE_RATE);
    }

    @Transactional
    public void processTripGrossEarnings(String driverId, String tripId, String orderCode, BigDecimal grossEarnings, BigDecimal platformFeeRate) {
        processTripGrossEarnings(driverId, tripId, orderCode, grossEarnings, platformFeeRate, null);
    }

    /**
     * Như trên, với {@code paidFare} là số doanh nghiệp THỰC TRẢ cho phần của tài
     * xế này. Khi doanh nghiệp được giảm cước theo hạng, {@code grossEarnings}
     * là cước GỐC: tài xế được trả như chưa giảm, nền tảng chịu toàn bộ ưu đãi.
     * Tài xế không bao giờ nhận quá {@code paidFare} — ưu đãi doanh nghiệp cao
     * gặp phí tài xế thấp (vd giảm 8% + phí 7%) thì phí nền tảng được nâng lên
     * vừa đủ để nền tảng không lỗ trên đơn. {@code paidFare} null = không có ưu đãi.
     */
    @Transactional
    public void processTripGrossEarnings(String driverId, String tripId, String orderCode, BigDecimal grossEarnings,
                                         BigDecimal platformFeeRate, BigDecimal paidFare) {
        log.info("Cấn trừ dòng tiền cho tài xế {}, chuyến {}, cước gộp {}", driverId, tripId, grossEarnings);

        // Không throw khi tài xế chưa từng có ví: hàm này chạy trong transaction
        // chung với settleOrderDelivery ở WalletService, throw ở đây sẽ rollback
        // luôn cả phần hoàn escrow/thu COD đã xử lý xong trước đó.
        String canonicalDriverId = walletKeyResolver.canonical(driverId);
        Wallet wallet = walletRepository.findByUserIdWithLock(canonicalDriverId)
                .orElseGet(() -> createWallet(canonicalDriverId));

        // Mọi bút toán của waterfall này nhắc rõ đơn nào — orderCode dễ đọc hơn
        // orderId (UUID) khi có, không thì mới dùng lại tripId thô.
        String orderRef = orderCode != null ? orderCode : tripId;

        // 1+2. Cước gộp và phí nền tảng chỉ tính toán nội bộ, không ghi bút toán
        //      riêng nữa: trước đây mỗi bước tạo 1 PaymentTransaction, mà
        //      PaymentTransactionNotifyListener bắn 1 push notification cho MỖI
        //      bút toán, nên tài xế nhận 3 thông báo/đơn dù ví chỉ thực sự đổi số
        //      dư đúng 1 lần (ở bước 4). Gộp lại còn 1 bút toán, 1 thông báo.
        BigDecimal platformFee = grossEarnings.multiply(platformFeeRate).setScale(2, RoundingMode.HALF_UP);
        String feePercent = platformFeeRate.multiply(BigDecimal.valueOf(100)).stripTrailingZeros().toPlainString();
        BigDecimal remainingNet = grossEarnings.subtract(platformFee);

        // Ưu đãi hạng doanh nghiệp do nền tảng chịu: phần chênh cước gốc - thực trả.
        BigDecimal promotionSubsidy = paidFare != null && paidFare.compareTo(grossEarnings) < 0
                ? grossEarnings.subtract(paidFare)
                : BigDecimal.ZERO;
        boolean cappedAtPaidFare = paidFare != null && remainingNet.compareTo(paidFare) > 0;
        if (cappedAtPaidFare) {
            remainingNet = paidFare;
            platformFee = grossEarnings.subtract(paidFare);
        }

        // 3. Trừ nợ vay ký quỹ, tối đa theo tỉ lệ cấn trừ đã thoả thuận. Vẫn ghi
        //    bút toán riêng vì đây là biến động thật trên một khoản khác
        //    (marginLoanBalance), tài xế cần biết nợ vay vừa giảm.
        BigDecimal loanDeduction = BigDecimal.ZERO;
        if (wallet.getMarginLoanBalance().compareTo(BigDecimal.ZERO) > 0 && remainingNet.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal loanBefore = wallet.getMarginLoanBalance();
            BigDecimal maxDeductibleByRate = remainingNet
                    .multiply(BigDecimal.valueOf(wallet.getAutoDeductRate()))
                    .setScale(2, RoundingMode.HALF_UP);
            loanDeduction = maxDeductibleByRate.min(loanBefore);

            if (loanDeduction.compareTo(BigDecimal.ZERO) > 0) {
                wallet.setMarginLoanBalance(loanBefore.subtract(loanDeduction));
                remainingNet = remainingNet.subtract(loanDeduction);

                recordTransaction(wallet, loanDeduction, loanBefore, wallet.getMarginLoanBalance(), tripId, "MARGIN_LOAN",
                        TransactionType.MARGIN_LOAN_REPAYMENT, "Trừ nợ vay ký quỹ từ cước đơn " + orderRef);
            }
        }

        // 4. Phần còn lại vào số dư khả dụng — bút toán/thông báo DUY NHẤT cho
        //    phần thực nhận, mô tả gộp đủ cước gộp + phí nền tảng (+ nợ vay nếu
        //    có) để không mất thông tin dù không còn tách dòng riêng như trước.
        if (remainingNet.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal balanceBefore = wallet.getBalance();
            wallet.setBalance(balanceBefore.add(remainingNet));

            StringBuilder desc = new StringBuilder("Thực nhận đơn ").append(orderRef).append(" sau cấn trừ")
                    .append(" (cước gộp ").append(formatVnd(grossEarnings)).append(" đ")
                    .append(", phí nền tảng ").append(feePercent).append("% -").append(formatVnd(platformFee)).append(" đ");
            if (cappedAtPaidFare) {
                desc.append(" (nâng phí để không vượt số doanh nghiệp trả ").append(formatVnd(paidFare)).append(" đ)");
            }
            if (promotionSubsidy.compareTo(BigDecimal.ZERO) > 0) {
                desc.append(", gồm ").append(formatVnd(promotionSubsidy)).append(" đ nền tảng bù ưu đãi hạng doanh nghiệp");
            }
            if (loanDeduction.compareTo(BigDecimal.ZERO) > 0) {
                desc.append(", trừ nợ vay ký quỹ -").append(formatVnd(loanDeduction)).append(" đ");
            }
            desc.append(")");

            recordTransaction(wallet, remainingNet, balanceBefore, wallet.getBalance(), tripId, "TRIP",
                    TransactionType.NET_PAYOUT, desc.toString());
        }

        walletRepository.save(wallet);
        log.info("Cấn trừ xong cho tài xế {}. Thực nhận: {}", driverId, remainingNet);
    }

    private String formatVnd(BigDecimal amount) {
        return VND_FORMAT.format(amount.longValue());
    }

    private Wallet createWallet(String canonicalUserId) {
        Wallet newWallet = Wallet.builder()
                .userId(canonicalUserId)
                .balance(BigDecimal.ZERO)
                .holdBalance(BigDecimal.ZERO)
                .currency("VND")
                .build();
        return walletRepository.save(newWallet);
    }

    private void recordTransaction(Wallet wallet, BigDecimal amount, BigDecimal balBefore, BigDecimal balAfter,
                                   String refId, String refType, TransactionType type, String desc) {
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .balanceBefore(balBefore)
                .balanceAfter(balAfter)
                .referenceId(refId)
                .referenceType(refType)
                // refId luôn là tripId truyền vào processTripGrossEarnings; ở luồng giao
                // hàng thật tripId chính là orderId — set thêm orderId để WalletService
                // dò trùng lặp/tra cứu theo đơn được (cột orderId dùng riêng, không phải referenceId).
                .orderId(refId)
                .transactionType(type)
                .status(TransactionStatus.SUCCESS)
                .description(desc)
                .build());
    }
}
