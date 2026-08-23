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

@Service
@RequiredArgsConstructor
@Slf4j
public class CashflowAllocationService {
    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;

    @Transactional
    public void processTripGrossEarnings(String driverId, String tripId, BigDecimal grossEarnings, BigDecimal platformFeeRate) {
        log.info("Processing waterfall allocation for Driver: {}, Trip: {}, Gross: {}", driverId, tripId, grossEarnings);

        // 1. Lock and load wallet
        Wallet wallet = walletRepository.findByUserIdWithLock(driverId)
                .orElseThrow(() -> new IllegalArgumentException("Wallet not found for driver " + driverId));

        BigDecimal remainingNet = grossEarnings;
        BigDecimal currentBalance = wallet.getBalance();

        // 2. Step 1: Record GROSS_EARNING
        recordTransaction(wallet, grossEarnings, currentBalance, currentBalance, tripId, "TRIP", 
                TransactionType.GROSS_EARNING, "Thu nhập cuốc xe " + tripId);

        // 3. Step 2: Deduct platform fee
        BigDecimal platformFee = grossEarnings.multiply(platformFeeRate).setScale(2, RoundingMode.HALF_UP);
        remainingNet = remainingNet.subtract(platformFee);
        
        recordTransaction(wallet, platformFee, currentBalance, currentBalance, tripId, "TRIP", 
                TransactionType.PLATFORM_FEE_DEDUCTION, "Trừ phí nền tảng " + tripId);

        // 4. Step 3: Check overdue COD (If codHoldingBalance > codLimit, we consider the excess or full amount as overdue to deduct)
        // For this example, we assume if isCodLocked is true, we deduct to bring it down.
        if (wallet.getIsCodLocked() || wallet.getCodHoldingBalance().compareTo(BigDecimal.ZERO) > 0) {
            // Suppose we deduct maximum possible to clear COD debt
            BigDecimal codDeduction = remainingNet.min(wallet.getCodHoldingBalance());
            if (codDeduction.compareTo(BigDecimal.ZERO) > 0) {
                wallet.setCodHoldingBalance(wallet.getCodHoldingBalance().subtract(codDeduction));
                remainingNet = remainingNet.subtract(codDeduction);
                
                // Unlock if below limit
                if (wallet.getCodHoldingBalance().compareTo(wallet.getCodLimit()) < 0) {
                    wallet.setIsCodLocked(false);
                }

                recordTransaction(wallet, codDeduction, currentBalance, currentBalance, tripId, "COD_SETTLEMENT", 
                        TransactionType.OVERDUE_COD_DEDUCTION, "Trừ nợ COD tự động");
            }
        }

        // 5. Step 4: Margin Loan Deduction
        if (wallet.getMarginLoanBalance().compareTo(BigDecimal.ZERO) > 0 && remainingNet.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal maxDeductibleByRate = remainingNet.multiply(BigDecimal.valueOf(wallet.getAutoDeductRate())).setScale(2, RoundingMode.HALF_UP);
            BigDecimal loanDeduction = maxDeductibleByRate.min(wallet.getMarginLoanBalance());
            
            if (loanDeduction.compareTo(BigDecimal.ZERO) > 0) {
                wallet.setMarginLoanBalance(wallet.getMarginLoanBalance().subtract(loanDeduction));
                remainingNet = remainingNet.subtract(loanDeduction);

                recordTransaction(wallet, loanDeduction, currentBalance, currentBalance, tripId, "MARGIN_LOAN", 
                        TransactionType.MARGIN_LOAN_REPAYMENT, "Trích thu nợ vay ký quỹ");
            }
        }

        // 6. Step 5: Add remaining cash to wallet.balance
        if (remainingNet.compareTo(BigDecimal.ZERO) > 0) {
            BigDecimal newBalance = currentBalance.add(remainingNet);
            wallet.setBalance(newBalance);
            
            recordTransaction(wallet, remainingNet, currentBalance, newBalance, tripId, "TRIP", 
                    TransactionType.NET_PAYOUT, "Thực nhận sau cấn trừ");
        }

        walletRepository.save(wallet);
        log.info("Waterfall complete for Driver: {}. Remaining net paid: {}", driverId, remainingNet);
    }

    private void recordTransaction(Wallet wallet, BigDecimal amount, BigDecimal balBefore, BigDecimal balAfter, 
                                   String refId, String refType, TransactionType type, String desc) {
        PaymentTransaction tx = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .balanceBefore(balBefore)
                .balanceAfter(balAfter)
                .referenceId(refId)
                .referenceType(refType)
                .transactionType(type)
                .status(TransactionStatus.SUCCESS)
                .description(desc)
                .build();
        transactionRepository.save(tx);
    }
}
