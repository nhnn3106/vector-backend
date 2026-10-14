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
    public TripFareSplit processTripGrossEarnings(String driverId, String tripId, BigDecimal grossEarnings) {
        return processTripGrossEarnings(driverId, tripId, null, grossEarnings, DEFAULT_PLATFORM_FEE_RATE);
    }

    /** Cấn trừ dòng tiền dùng tỉ lệ phí nền tảng tự chọn, không có mã đơn cụ thể (vd. endpoint test nội bộ). */
    @Transactional
    public TripFareSplit processTripGrossEarnings(String driverId, String tripId, BigDecimal grossEarnings, BigDecimal platformFeeRate) {
        return processTripGrossEarnings(driverId, tripId, null, grossEarnings, platformFeeRate);
    }

    /** Cấn trừ dòng tiền dùng tỉ lệ phí nền tảng mặc định — xem {@link #processTripGrossEarnings(String, String, String, BigDecimal, BigDecimal)}. */
    @Transactional
    public TripFareSplit processTripGrossEarnings(String driverId, String tripId, String orderCode, BigDecimal grossEarnings) {
        return processTripGrossEarnings(driverId, tripId, orderCode, grossEarnings, DEFAULT_PLATFORM_FEE_RATE);
    }

    @Transactional
    public TripFareSplit processTripGrossEarnings(String driverId, String tripId, String orderCode, BigDecimal grossEarnings, BigDecimal platformFeeRate) {
        return processTripGrossEarnings(driverId, tripId, orderCode, grossEarnings, platformFeeRate, null);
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
    public TripFareSplit processTripGrossEarnings(String driverId, String tripId, String orderCode, BigDecimal grossEarnings,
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
        FareSplit split = splitFare(grossEarnings, platformFeeRate, paidFare);
        BigDecimal platformFee = split.platformFee();
        String feePercent = split.feePercent();
        BigDecimal remainingNet = split.driverShare();
        BigDecimal promotionSubsidy = split.promotionSubsidy();
        boolean cappedAtPaidFare = split.cappedAtPaidFare();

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
        return TripFareSplit.of(grossEarnings, paidFare != null ? paidFare : grossEarnings, platformFeeRate, split);
    }

    /**
     * Đơn COD: tài xế đã cầm TOÀN BỘ phí ship bằng tiền mặt từ khách
     * ({@code cashCollected}), doanh nghiệp không bị trừ ví (xem
     * WalletService#settleOrderDelivery). Không có tiền nào để "trả" cho tài xế
     * nữa — ngược lại, phần của nền tảng đang nằm trong tay tài xế, nên trừ
     * phần đó khỏi số dư khả dụng. Phần tài xế được hưởng tính y hệt
     * {@link #processTripGrossEarnings} (phí theo hạng, nền tảng bù ưu đãi hạng
     * doanh nghiệp, trần = số khách thực trả) để hai loại đơn luôn khớp nhau.
     *
     * Số dư được phép âm: đó là khoản tài xế đang nợ nền tảng, tự bù bằng lần
     * nạp tiền/đơn PREPAID kế tiếp, và số dư âm tự chặn nhận chuyến có ký quỹ.
     * Không trừ nợ vay ký quỹ ở đây vì đơn này không cộng đồng nào vào ví.
     */
    @Transactional
    public TripFareSplit settleCodCashFare(String driverId, String tripId, String orderCode, BigDecimal grossEarnings,
                                  BigDecimal platformFeeRate, BigDecimal cashCollected) {
        BigDecimal collected = cashCollected != null ? cashCollected : grossEarnings;
        FareSplit split = splitFare(grossEarnings, platformFeeRate, collected);
        BigDecimal platformShare = collected.subtract(split.driverShare());
        String orderRef = orderCode != null ? orderCode : tripId;
        if (platformShare.compareTo(BigDecimal.ZERO) <= 0) {
            log.info("Đơn COD {}: tài xế {} giữ trọn {} tiền mặt, không có phí nền tảng cần trừ.",
                    orderRef, driverId, collected);
            return TripFareSplit.of(grossEarnings, collected, platformFeeRate, split);
        }

        String canonicalDriverId = walletKeyResolver.canonical(driverId);
        Wallet wallet = walletRepository.findByUserIdWithLock(canonicalDriverId)
                .orElseGet(() -> createWallet(canonicalDriverId));
        BigDecimal balanceBefore = wallet.getBalance();
        wallet.setBalance(balanceBefore.subtract(platformShare));
        StringBuilder desc = new StringBuilder("Phí nền tảng đơn COD ").append(orderRef)
                .append(" (đã thu tiền mặt phí ship ").append(formatVnd(collected)).append(" đ")
                .append(", phí ").append(split.feePercent()).append("%")
                .append(", thực nhận ").append(formatVnd(split.driverShare())).append(" đ");
        if (split.promotionSubsidy().compareTo(BigDecimal.ZERO) > 0) {
            desc.append(", gồm ").append(formatVnd(split.promotionSubsidy()))
                    .append(" đ nền tảng bù ưu đãi hạng doanh nghiệp");
        }
        desc.append(")");
        recordTransaction(wallet, platformShare, balanceBefore, wallet.getBalance(), tripId, "TRIP",
                TransactionType.PLATFORM_FEE_DEDUCTION, desc.toString());
        walletRepository.save(wallet);
        log.info("Đơn COD {}: trừ {} phí nền tảng khỏi ví tài xế {}.", orderRef, platformShare, driverId);
        return TripFareSplit.of(grossEarnings, collected, platformFeeRate, split);
    }

    /**
     * Kết quả chia cước của một tài xế trong một đơn — người gọi ghi vào sổ
     * doanh thu nền tảng. {@code platformAmount = paidFare - driverShare}: phần
     * nền tảng thực giữ lại sau khi đã chịu ưu đãi ({@code promotionSubsidy}).
     */
    public record TripFareSplit(BigDecimal grossFare, BigDecimal paidFare, BigDecimal feeRate,
                                BigDecimal driverShare, BigDecimal promotionSubsidy, BigDecimal platformAmount) {
        static TripFareSplit of(BigDecimal grossFare, BigDecimal paidFare, BigDecimal feeRate, FareSplit split) {
            return new TripFareSplit(grossFare, paidFare, feeRate, split.driverShare(), split.promotionSubsidy(),
                    paidFare.subtract(split.driverShare()).max(BigDecimal.ZERO));
        }
    }

    /** Phần tài xế được hưởng trên một chuyến — dùng chung cho đơn trả trước và COD. */
    private record FareSplit(BigDecimal platformFee, BigDecimal driverShare, BigDecimal promotionSubsidy,
                             boolean cappedAtPaidFare, String feePercent) {
    }

    private FareSplit splitFare(BigDecimal grossEarnings, BigDecimal platformFeeRate, BigDecimal paidFare) {
        BigDecimal platformFee = grossEarnings.multiply(platformFeeRate).setScale(2, RoundingMode.HALF_UP);
        String feePercent = platformFeeRate.multiply(BigDecimal.valueOf(100)).stripTrailingZeros().toPlainString();
        BigDecimal driverShare = grossEarnings.subtract(platformFee);
        // Ưu đãi hạng doanh nghiệp do nền tảng chịu: phần chênh cước gốc - thực trả.
        BigDecimal promotionSubsidy = paidFare != null && paidFare.compareTo(grossEarnings) < 0
                ? grossEarnings.subtract(paidFare)
                : BigDecimal.ZERO;
        boolean cappedAtPaidFare = paidFare != null && driverShare.compareTo(paidFare) > 0;
        if (cappedAtPaidFare) {
            driverShare = paidFare;
            platformFee = grossEarnings.subtract(paidFare);
        }
        return new FareSplit(platformFee, driverShare, promotionSubsidy, cappedAtPaidFare, feePercent);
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
