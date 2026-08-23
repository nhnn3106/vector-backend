package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.dto.CodCollectionRequestDto;
import fit.iuh.se.paymentservice.dto.CodSettlementQrDto;
import fit.iuh.se.paymentservice.dto.DriverAdvanceRequestDto;
import fit.iuh.se.paymentservice.entity.DriverAdvanceT0;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.DriverAdvanceT0Repository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;

@Service
@RequiredArgsConstructor
@Slf4j
public class WalletService {

    private final WalletRepository walletRepository;
    private final PaymentTransactionRepository transactionRepository;
    private final DriverAdvanceT0Repository driverAdvanceT0Repository;
    private final RabbitTemplate rabbitTemplate;
    private final StringRedisTemplate stringRedisTemplate;

    private static final BigDecimal DEFAULT_ADVANCE_FEE_RATE = BigDecimal.valueOf(0.015); // 1.5% instant T+0 fee

    @Transactional
    public Wallet getOrCreateWallet(String userId) {
        return walletRepository.findByUserId(userId)
                .orElseGet(() -> {
                    Wallet newWallet = Wallet.builder()
                            .userId(userId)
                            .balance(BigDecimal.ZERO)
                            .holdBalance(BigDecimal.ZERO)
                            .codHoldingBalance(BigDecimal.ZERO)
                            .codLimit(BigDecimal.valueOf(5000000))
                            .isCodLocked(false)
                            .currency("VND")
                            .build();
                    return walletRepository.save(newWallet);
                });
    }

    /**
     * Enterprise / Driver deposits money into Prepaid Wallet via VietQR & Sepay Webhook
     */
    @Transactional
    public void processSepayDeposit(String userId, BigDecimal amount, String referenceCode, String description) {
        log.info("Processing deposit for user {} amount {}", userId, amount);
        
        if (transactionRepository.findByReferenceCode(referenceCode).isPresent()) {
            log.warn("Transaction with reference code {} already processed", referenceCode);
            return;
        }

        Wallet wallet = getOrCreateWallet(userId);
        wallet.setBalance(wallet.getBalance().add(amount));
        walletRepository.save(wallet);

        PaymentTransaction transaction = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .transactionType(TransactionType.DEPOSIT)
                .status(TransactionStatus.SUCCESS)
                .referenceCode(referenceCode)
                .description(description)
                .build();
        
        transactionRepository.save(transaction);
        log.info("Successfully deposited {} to user {} wallet. New balance: {}", amount, userId, wallet.getBalance());
    }

    /**
     * Record cash collected from customer at delivery stop (Increases driver's COD liability)
     */
    @Transactional
    public Wallet recordCodCollection(CodCollectionRequestDto dto) {
        log.info("Recording COD collection for driver {} amount {} order {}", dto.getDriverId(), dto.getAmount(), dto.getOrderId());
        
        Wallet wallet = getOrCreateWallet(dto.getDriverId());
        BigDecimal newCodBalance = wallet.getCodHoldingBalance().add(dto.getAmount());
        wallet.setCodHoldingBalance(newCodBalance);

        // Lock driver from receiving new COD orders if COD limit exceeded
        if (newCodBalance.compareTo(wallet.getCodLimit()) >= 0) {
            wallet.setIsCodLocked(true);
            log.warn("Driver {} has exceeded COD limit ({} >= {}). COD orders locked.", dto.getDriverId(), newCodBalance, wallet.getCodLimit());
        }

        walletRepository.save(wallet);

        PaymentTransaction transaction = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(dto.getAmount())
                .orderId(dto.getOrderId())
                .transactionType(TransactionType.COD_COLLECTED)
                .status(TransactionStatus.SUCCESS)
                .description("COD thu tiền mặt đơn " + (dto.getOrderCode() != null ? dto.getOrderCode() : dto.getOrderId()))
                .build();
        
        transactionRepository.save(transaction);
        return wallet;
    }

    /**
     * Settle COD liability when driver transfers money back to company account (via Sepay Webhook)
     */
    @Transactional
    public void processCodSettlement(String driverId, BigDecimal amount, String referenceCode, String description) {
        log.info("Processing COD settlement for driver {} amount {}", driverId, amount);

        if (transactionRepository.findByReferenceCode(referenceCode).isPresent()) {
            log.warn("COD settlement reference code {} already processed", referenceCode);
            return;
        }

        Wallet wallet = getOrCreateWallet(driverId);
        BigDecimal currentCod = wallet.getCodHoldingBalance();
        BigDecimal newCod = currentCod.subtract(amount);
        if (newCod.compareTo(BigDecimal.ZERO) < 0) {
            newCod = BigDecimal.ZERO;
        }

        wallet.setCodHoldingBalance(newCod);

        // Unlock COD orders only when remaining COD debt is strictly below limit
        if (newCod.compareTo(wallet.getCodLimit()) < 0) {
            wallet.setIsCodLocked(false);
            log.info("Driver {} settled COD. Remaining COD debt {} < limit {}. UNLOCKED.", driverId, newCod, wallet.getCodLimit());
        } else {
            wallet.setIsCodLocked(true);
            log.warn("Driver {} partial COD settlement. Remaining COD debt {} >= limit {}. STILL LOCKED.", driverId, newCod, wallet.getCodLimit());
        }

        walletRepository.save(wallet);

        PaymentTransaction transaction = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .transactionType(TransactionType.COD_SETTLEMENT)
                .status(TransactionStatus.SUCCESS)
                .referenceCode(referenceCode)
                .description(description != null ? description : "Quyết toán nộp tiền COD qua ngân hàng")
                .build();

        transactionRepository.save(transaction);
        log.info("Driver {} settled COD. Remaining COD debt: {}", driverId, newCod);
    }

    /**
     * Generate dynamic VietQR code information for COD settlement with short session code: VEC COD S<codeHash>
     */
    public CodSettlementQrDto generateCodSettlementQr(String driverId) {
        Wallet wallet = getOrCreateWallet(driverId);
        BigDecimal amountToSettle = wallet.getCodHoldingBalance();

        String bankId = "MB"; // MBBank
        String accountNo = "0987654321";
        String accountName = "CONG TY CP VECTOR LOGISTICS";
        
        // Generate short 6-digit session code (e.g., S849201) - Total transfer content length: 15 chars
        String sessionCode = "S" + ((System.currentTimeMillis() % 900000) + 100000);
        String content = "VEC COD " + sessionCode;

        // Map sessionCode -> driverId in Redis with TTL 24 hours
        try {
            stringRedisTemplate.opsForValue().set("settlement:code:" + sessionCode, driverId, Duration.ofHours(24));
            log.info("Registered COD settlement session {} for driver {}", sessionCode, driverId);
        } catch (Exception e) {
            log.warn("Could not cache settlement session to Redis: {}", e.getMessage());
        }

        String encodedContent = URLEncoder.encode(content, StandardCharsets.UTF_8);
        String encodedAccountName = URLEncoder.encode(accountName, StandardCharsets.UTF_8);
        String qrUrl = String.format("https://img.vietqr.io/image/%s-%s-compact2.png?amount=%s&addInfo=%s&accountName=%s",
                bankId, accountNo, amountToSettle.longValue(), encodedContent, encodedAccountName);

        return CodSettlementQrDto.builder()
                .driverId(driverId)
                .amountToSettle(amountToSettle)
                .bankName("MBBank (Ngân Hàng Quân Đội)")
                .accountNumber(accountNo)
                .accountHolder(accountName)
                .transferContent(content)
                .qrImageUrl(qrUrl)
                .build();
    }

    /**
     * Driver requests instant T+0 Freight Advance payout upon trip completion (Protected by Redis Distributed Lock)
     */
    @Transactional
    public DriverAdvanceT0 requestAdvanceT0(DriverAdvanceRequestDto requestDto) {
        log.info("Processing T+0 Advance for driver {} manifest {}", requestDto.getDriverId(), requestDto.getManifestId());

        String lockKey = "lock:advance:" + requestDto.getManifestId();
        Boolean acquired = stringRedisTemplate.opsForValue().setIfAbsent(lockKey, "LOCKED", Duration.ofSeconds(10));
        if (Boolean.FALSE.equals(acquired)) {
            throw new IllegalStateException("Yêu cầu ứng cước cho chuyến này đang được xử lý, vui lòng không bấm liên tục!");
        }

        try {
            Optional<DriverAdvanceT0> existing = driverAdvanceT0Repository.findByManifestId(requestDto.getManifestId());
            if (existing.isPresent()) {
                throw new IllegalStateException("Chuyến hàng này đã được ứng tiền T+0!");
            }

            BigDecimal gross = requestDto.getTripEarnings() != null ? requestDto.getTripEarnings() : BigDecimal.valueOf(500000);
            BigDecimal fee = gross.multiply(DEFAULT_ADVANCE_FEE_RATE).setScale(2, RoundingMode.HALF_UP);
            BigDecimal net = gross.subtract(fee);

            String advanceCode = "ADV-" + System.currentTimeMillis() % 100000000;

            DriverAdvanceT0 advance = DriverAdvanceT0.builder()
                    .advanceCode(advanceCode)
                    .driverId(requestDto.getDriverId())
                    .manifestId(requestDto.getManifestId())
                    .manifestCode(requestDto.getManifestCode() != null ? requestDto.getManifestCode() : "MNF-" + requestDto.getManifestId())
                    .tripEarnings(gross)
                    .feeRate(DEFAULT_ADVANCE_FEE_RATE)
                    .feeAmount(fee)
                    .netDisbursed(net)
                    .status("DISBURSED")
                    .build();

            driverAdvanceT0Repository.save(advance);

            // 1. Credit net earnings directly to driver's wallet immediately (T+0)
            Wallet wallet = getOrCreateWallet(requestDto.getDriverId());
            wallet.setBalance(wallet.getBalance().add(net));
            walletRepository.save(wallet);

            // 2. Record transaction
            PaymentTransaction transaction = PaymentTransaction.builder()
                    .wallet(wallet)
                    .amount(net)
                    .orderId(requestDto.getManifestId())
                    .transactionType(TransactionType.ADVANCE_T0_DISBURSEMENT)
                    .status(TransactionStatus.SUCCESS)
                    .referenceCode(advanceCode)
                    .description("Nhận tiền cước T+0 chuyến " + advance.getManifestCode() + " (Đã trừ phí 1.5%)")
                    .build();

            transactionRepository.save(transaction);
            log.info("Driver {} received T+0 advance: {} VND. New wallet balance: {}", requestDto.getDriverId(), net, wallet.getBalance());

            // 3. Publish RMQ event
            try {
                rabbitTemplate.convertAndSend("vector.events", "driver.advance_t0_disbursed", Map.of(
                        "advanceCode", advanceCode,
                        "driverId", requestDto.getDriverId(),
                        "manifestId", requestDto.getManifestId(),
                        "netAmount", net,
                        "timestamp", LocalDateTime.now().toString()
                ));
            } catch (Exception e) {
                log.warn("Could not publish advance_t0 event to RMQ: {}", e.getMessage());
            }

            return advance;
        } finally {
            stringRedisTemplate.delete(lockKey);
        }
    }

    public List<DriverAdvanceT0> getAdvancesByDriverId(String driverId) {
        return driverAdvanceT0Repository.findByDriverIdOrderByDisbursedAtDesc(driverId);
    }

    public List<PaymentTransaction> getTransactionsByUserId(String userId) {
        Wallet wallet = getOrCreateWallet(userId);
        return transactionRepository.findByWalletIdOrderByCreatedAtDesc(wallet.getId());
    }

    @Transactional
    public boolean holdFunds(String userId, BigDecimal amount) {
        Wallet wallet = getOrCreateWallet(userId);
        
        if (wallet.getBalance().compareTo(amount) < 0) {
            throw new IllegalStateException("Insufficient balance. Available: " + wallet.getBalance());
        }
        
        wallet.setBalance(wallet.getBalance().subtract(amount));
        wallet.setHoldBalance(wallet.getHoldBalance().add(amount));
        walletRepository.save(wallet);
        
        PaymentTransaction tx = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .transactionType(TransactionType.PAYMENT)
                .status(TransactionStatus.PENDING)
                .description("Funds held for order")
                .build();
        transactionRepository.save(tx);
        return true;
    }

    @Transactional
    public boolean releaseFunds(String userId, BigDecimal amount, String action) {
        Wallet wallet = getOrCreateWallet(userId);
        
        if (wallet.getHoldBalance().compareTo(amount) < 0) {
            throw new IllegalStateException("Insufficient hold balance.");
        }
        
        wallet.setHoldBalance(wallet.getHoldBalance().subtract(amount));
        
        if ("REFUND".equalsIgnoreCase(action)) {
            wallet.setBalance(wallet.getBalance().add(amount));
        }
        walletRepository.save(wallet);
        
        PaymentTransaction tx = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .transactionType("REFUND".equalsIgnoreCase(action) ? TransactionType.REFUND : TransactionType.PAYMENT)
                .status(TransactionStatus.SUCCESS)
                .description("Funds " + action.toLowerCase())
                .build();
        transactionRepository.save(tx);
        return true;
    }
}
