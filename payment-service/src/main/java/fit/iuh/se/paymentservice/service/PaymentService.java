package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.PaymentRequestDto;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.outbox.OutboxWriter;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
@Slf4j
public class PaymentService {

    private final WalletService walletService;
    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final OutboxWriter outbox;

    @Transactional
    public boolean processOrderPayment(PaymentRequestDto requestDto) {
        log.info("Processing payment for order {}", requestDto.getOrderId());
        Wallet wallet = walletService.getOrCreateWallet(requestDto.getUserId());

        if (wallet.getBalance().compareTo(requestDto.getAmount()) < 0) {
            log.error("Insufficient balance for user {}", requestDto.getUserId());
            return false;
        }

        // Deduct balance
        wallet.setBalance(wallet.getBalance().subtract(requestDto.getAmount()));
        walletRepository.save(wallet);

        // Record transaction
        PaymentTransaction transaction = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(requestDto.getAmount())
                .transactionType(TransactionType.PAYMENT)
                .status(TransactionStatus.SUCCESS)
                .orderId(requestDto.getOrderId())
                .description(requestDto.getDescription())
                .build();
        
        transactionRepository.save(transaction);

        // Publish event
        // TODO: define proper event DTO, publishing orderId for now
        // Qua outbox: chỉ gửi khi transaction trừ tiền đã commit.
        outbox.enqueue(
                "Order:" + requestDto.getOrderId(),
                "PaymentOrderCompleted",
                "payment.exchange",
                "payment.order.completed",
                requestDto.getOrderId()
        );

        return true;
    }
}
