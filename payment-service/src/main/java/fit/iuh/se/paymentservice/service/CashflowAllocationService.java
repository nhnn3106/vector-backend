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

/**
 * Cấn trừ dòng tiền của một chuyến theo thứ tự ưu tiên (waterfall):
 * cước gộp → phí nền tảng → nợ COD quá hạn → nợ vay ký quỹ → thực nhận.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class CashflowAllocationService {

    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final WalletKeyResolver walletKeyResolver;

    @Transactional
    public void processTripGrossEarnings(String driverId, String tripId, BigDecimal grossEarnings, BigDecimal platformFeeRate) {
        log.info("Cấn trừ dòng tiền cho tài xế {}, chuyến {}, cước gộp {}", driverId, tripId, grossEarnings);

        Wallet wallet = walletRepository.findByUserIdWithLock(walletKeyResolver.canonical(driverId))
                .orElseThrow(() -> new IllegalArgumentException("Không tìm thấy ví của tài xế " + driverId));

        BigDecimal remainingNet = grossEarnings;

        // 1. Ghi nhận cước gộp. Chưa có pot nào đổi số dư ở bước này, nên mốc
        //    trước/sau bám theo phần cước còn lại để đọc sổ thấy được dòng chảy.
        recordTransaction(wallet, grossEarnings, BigDecimal.ZERO, remainingNet, tripId, "TRIP",
                TransactionType.GROSS_EARNING, "Thu nhập chuyến " + tripId);

        // 2. Phí nền tảng.
        BigDecimal platformFee = grossEarnings.multiply(platformFeeRate).setScale(2, RoundingMode.HALF_UP);
        BigDecimal netBeforeFee = remainingNet;
        remainingNet = remainingNet.subtract(platformFee);
        recordTransaction(wallet, platformFee, netBeforeFee, remainingNet, tripId, "TRIP",
                TransactionType.PLATFORM_FEE_DEDUCTION, "Trừ phí nền tảng chuyến " + tripId);

        // 3. Trừ nợ COD. Mốc trước/sau là dư nợ COD, vì đó mới là pot bị thay đổi.
        if (wallet.getCodHoldingBalance().compareTo(BigDecimal.ZERO) > 0 && remainingNet.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal codBefore = wallet.getCodHoldingBalance();
            BigDecimal codDeduction = remainingNet.min(codBefore);

            wallet.setCodHoldingBalance(codBefore.subtract(codDeduction));
            remainingNet = remainingNet.subtract(codDeduction);

            if (wallet.getCodHoldingBalance().compareTo(wallet.getCodLimit()) < 0) {
                wallet.setIsCodLocked(false);
            }

            recordTransaction(wallet, codDeduction, codBefore, wallet.getCodHoldingBalance(), tripId, "COD_SETTLEMENT",
                    TransactionType.OVERDUE_COD_DEDUCTION, "Trừ nợ COD tự động");
        }

        // 4. Trừ nợ vay ký quỹ, tối đa theo tỉ lệ cấn trừ đã thoả thuận.
        if (wallet.getMarginLoanBalance().compareTo(BigDecimal.ZERO) > 0 && remainingNet.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal loanBefore = wallet.getMarginLoanBalance();
            BigDecimal maxDeductibleByRate = remainingNet
                    .multiply(BigDecimal.valueOf(wallet.getAutoDeductRate()))
                    .setScale(2, RoundingMode.HALF_UP);
            BigDecimal loanDeduction = maxDeductibleByRate.min(loanBefore);

            if (loanDeduction.compareTo(BigDecimal.ZERO) > 0) {
                wallet.setMarginLoanBalance(loanBefore.subtract(loanDeduction));
                remainingNet = remainingNet.subtract(loanDeduction);

                recordTransaction(wallet, loanDeduction, loanBefore, wallet.getMarginLoanBalance(), tripId, "MARGIN_LOAN",
                        TransactionType.MARGIN_LOAN_REPAYMENT, "Trích thu nợ vay ký quỹ");
            }
        }

        // 5. Phần còn lại vào số dư khả dụng.
        if (remainingNet.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal balanceBefore = wallet.getBalance();
            wallet.setBalance(balanceBefore.add(remainingNet));

            recordTransaction(wallet, remainingNet, balanceBefore, wallet.getBalance(), tripId, "TRIP",
                    TransactionType.NET_PAYOUT, "Thực nhận sau cấn trừ");
        }

        walletRepository.save(wallet);
        log.info("Cấn trừ xong cho tài xế {}. Thực nhận: {}", driverId, remainingNet);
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
                .transactionType(type)
                .status(TransactionStatus.SUCCESS)
                .description(desc)
                .build());
    }
}
