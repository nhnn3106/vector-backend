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

@Service
@RequiredArgsConstructor
@Slf4j
public class MarginLoanService {
    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;

    @Transactional
    public void requestMarginLoan(String driverId, BigDecimal requestedAmount) {
        log.info("Driver {} requesting margin loan of {}", driverId, requestedAmount);

        // 1. Mock Fetch driver statistics via FeignClient
        // In reality: driverClient.getDriverStats(driverId)
        boolean isEligible = checkDriverTierEligibilityMock(driverId);
        if (!isEligible) {
            throw new IllegalStateException("Tài xế không đủ điều kiện vay quỹ (Cần hoạt động >= 30 ngày và >= 50 chuyến). Vui lòng nạp tiền ký quỹ.");
        }

        // 2. Lock and load wallet
        Wallet wallet = walletRepository.findByUserIdWithLock(driverId)
                .orElseThrow(() -> new IllegalArgumentException("Wallet not found for driver " + driverId));

        // 3. Validate credit limit
        BigDecimal availableCredit = wallet.getCreditLimit().subtract(wallet.getMarginLoanBalance());
        if (requestedAmount.compareTo(availableCredit) > 0) {
            throw new IllegalArgumentException("Số tiền yêu cầu vượt quá hạn mức tín dụng khả dụng. Khả dụng: " + availableCredit);
        }

        BigDecimal balanceBefore = wallet.getDepositBalance();

        // 4. Update Wallet
        wallet.setDepositBalance(wallet.getDepositBalance().add(requestedAmount));
        wallet.setMarginLoanBalance(wallet.getMarginLoanBalance().add(requestedAmount));
        walletRepository.save(wallet);

        // 5. Record Transaction (Double-Entry Ledger)
        PaymentTransaction tx = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(requestedAmount)
                .balanceBefore(balanceBefore)
                .balanceAfter(wallet.getDepositBalance())
                .referenceId("LOAN-" + System.currentTimeMillis())
                .referenceType("MARGIN_LOAN")
                .transactionType(TransactionType.MARGIN_LOAN_DISBURSEMENT)
                .status(TransactionStatus.SUCCESS)
                .description("Giải ngân vay ký quỹ (Margin Loan)")
                .build();
        transactionRepository.save(tx);

        log.info("Margin loan disbursed. Driver: {}, Amount: {}, New Margin Debt: {}", driverId, requestedAmount, wallet.getMarginLoanBalance());
    }

    private boolean checkDriverTierEligibilityMock(String driverId) {
        // Mocking: Assume eligible for demonstration
        int mockDaysActive = 35; 
        int mockCompletedOrders = 60;
        return mockDaysActive >= 30 && mockCompletedOrders >= 50;
    }
}
