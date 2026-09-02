package fit.iuh.se.paymentservice.service;

import tools.jackson.databind.ObjectMapper;
import fit.iuh.se.paymentservice.dto.CodCollectionRequestDto;
import fit.iuh.se.paymentservice.dto.CodOutstandingDto;
import fit.iuh.se.paymentservice.dto.CodSettlementQrDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionQrDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionSessionDto;
import fit.iuh.se.paymentservice.dto.DriverAdvanceRequestDto;
import fit.iuh.se.paymentservice.dto.WalletDepositQrDto;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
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
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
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
    private final WalletKeyResolver walletKeyResolver;
    private final ObjectMapper objectMapper;
    private final CashflowAllocationService cashflowAllocationService;

    private static final BigDecimal DEFAULT_ADVANCE_FEE_RATE = BigDecimal.valueOf(0.015); // 1.5% instant T+0 fee

    // Tài khoản nhận tiền của công ty, dùng chung cho QR nộp COD và QR nạp ví.
    private static final String COMPANY_BANK_ID = "MB";
    private static final String COMPANY_BANK_NAME = "MBBank (Ngân Hàng Quân Đội)";
    private static final String COMPANY_ACCOUNT_NO = "0987654321";
    private static final String COMPANY_ACCOUNT_NAME = "CONG TY CP VECTOR LOGISTICS";

    /**
     * Điểm duy nhất tạo ví, nên cũng là nơi chuẩn hoá khoá: dù phía gọi đưa
     * vào id hồ sơ Fleet hay id người dùng IAM thì cũng chỉ có một ví.
     */
    @Transactional
    public Wallet getOrCreateWallet(String rawUserId) {
        String userId = walletKeyResolver.canonical(rawUserId);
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
     * Dựng số liệu ví cho demo (chỉ dùng ở profile dev).
     *
     * Bản cũ đặt setter ngay trong controller nên thực thể đã detached và
     * không có gì được ghi xuống DB; đưa vào đây để nằm trong transaction.
     */
    @Transactional
    public Wallet setupDemoWallet(String userId, Map<String, Object> payload) {
        Wallet wallet = getOrCreateWallet(userId);
        if (payload.containsKey("creditLimit")) {
            wallet.setCreditLimit(new BigDecimal(String.valueOf(payload.get("creditLimit"))));
        }
        if (payload.containsKey("codHoldingBalance")) {
            wallet.setCodHoldingBalance(new BigDecimal(String.valueOf(payload.get("codHoldingBalance"))));
        }
        if (payload.containsKey("balance")) {
            wallet.setBalance(new BigDecimal(String.valueOf(payload.get("balance"))));
        }
        if (payload.containsKey("isCodLocked")) {
            wallet.setIsCodLocked(Boolean.parseBoolean(String.valueOf(payload.get("isCodLocked"))));
        }
        return walletRepository.save(wallet);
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
        return trackCodHeldByDriver(dto.getDriverId(), dto.getOrderId(), dto.getOrderCode(), dto.getAmount());
    }

    /**
     * Tăng dư nợ COD của tài xế (tiền mặt khách đưa mà tài xế chưa nộp lại công
     * ty) và tự khoá nhận đơn COD mới nếu vượt hạn mức. Dùng chung cho endpoint
     * fallback thủ công {@link #recordCodCollection} và luồng tự động khi giao
     * hàng thành công bằng tiền mặt ({@link #remitCodToBusiness}) — trước đây
     * chỉ endpoint thủ công (không ai gọi) mới cập nhật số này, nên isCodLocked
     * chưa từng kích hoạt được trong vận hành thật.
     */
    private Wallet trackCodHeldByDriver(String driverId, String orderId, String orderCode, BigDecimal amount) {
        Wallet wallet = getOrCreateWallet(driverId);
        BigDecimal newCodBalance = wallet.getCodHoldingBalance().add(amount);
        wallet.setCodHoldingBalance(newCodBalance);

        // Lock driver from receiving new COD orders if COD limit exceeded
        if (newCodBalance.compareTo(wallet.getCodLimit()) >= 0) {
            wallet.setIsCodLocked(true);
            log.warn("Driver {} has exceeded COD limit ({} >= {}). COD orders locked.", driverId, newCodBalance, wallet.getCodLimit());
        }

        walletRepository.save(wallet);

        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .orderId(orderId)
                .transactionType(TransactionType.COD_COLLECTED)
                .status(TransactionStatus.SUCCESS)
                .description("COD thu tiền mặt đơn " + (orderCode != null ? orderCode : orderId))
                .build());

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
    public CodSettlementQrDto generateCodSettlementQr(String rawDriverId) {
        String driverId = walletKeyResolver.canonical(rawDriverId);
        Wallet wallet = getOrCreateWallet(driverId);
        BigDecimal amountToSettle = wallet.getCodHoldingBalance();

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

        return CodSettlementQrDto.builder()
                .driverId(driverId)
                .amountToSettle(amountToSettle)
                .bankName(COMPANY_BANK_NAME)
                .accountNumber(COMPANY_ACCOUNT_NO)
                .accountHolder(COMPANY_ACCOUNT_NAME)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(amountToSettle, content))
                .build();
    }

    /**
     * Thông tin chuyển khoản để nạp tiền vào ví.
     *
     * Nội dung chuyển khoản là "VEC NAP {userId}" — đúng mẫu mà
     * {@code SepayWebhookController} đang nhận dạng, nên tiền về là tự vào
     * đúng ví mà không cần thao tác tay.
     */
    public WalletDepositQrDto generateDepositQr(String rawUserId, BigDecimal suggestedAmount) {
        String userId = walletKeyResolver.canonical(rawUserId);
        BigDecimal amount = suggestedAmount != null && suggestedAmount.compareTo(BigDecimal.ZERO) > 0
                ? suggestedAmount
                : BigDecimal.ZERO;
        String content = "VEC NAP " + userId;

        return WalletDepositQrDto.builder()
                .userId(userId)
                .suggestedAmount(amount)
                .bankName(COMPANY_BANK_NAME)
                .accountNumber(COMPANY_ACCOUNT_NO)
                .accountHolder(COMPANY_ACCOUNT_NAME)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(amount, content))
                .build();
    }

    /**
     * Thông tin chuyển khoản để nạp tiền ký quỹ (điều kiện để được nhận đơn —
     * xem {@link #findDepositInsufficientDrivers}).
     *
     * Nội dung chuyển khoản là "VEC KYQUY {userId}", khớp mẫu mà
     * {@code SepayWebhookController} nhận dạng để cộng thẳng vào depositBalance
     * thay vì balance thường.
     */
    public WalletDepositQrDto generateCollateralDepositQr(String rawUserId, BigDecimal suggestedAmount) {
        String userId = walletKeyResolver.canonical(rawUserId);
        BigDecimal amount = suggestedAmount != null && suggestedAmount.compareTo(BigDecimal.ZERO) > 0
                ? suggestedAmount
                : BigDecimal.ZERO;
        String content = "VEC KYQUY " + userId;

        return WalletDepositQrDto.builder()
                .userId(userId)
                .suggestedAmount(amount)
                .bankName(COMPANY_BANK_NAME)
                .accountNumber(COMPANY_ACCOUNT_NO)
                .accountHolder(COMPANY_ACCOUNT_NAME)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(amount, content))
                .build();
    }

    /**
     * Ghi nhận tiền ký quỹ chuyển vào qua VietQR & Sepay Webhook. Cộng vào
     * depositBalance, không phải balance khả dụng — tiền này giữ làm điều kiện
     * nhận đơn, không rút ra chi tiêu như số dư thường.
     */
    @Transactional
    public void processCollateralDeposit(String userId, BigDecimal amount, String referenceCode, String description) {
        log.info("Processing collateral deposit for user {} amount {}", userId, amount);

        if (transactionRepository.findByReferenceCode(referenceCode).isPresent()) {
            log.warn("Transaction with reference code {} already processed", referenceCode);
            return;
        }

        Wallet wallet = getOrCreateWallet(userId);
        wallet.setDepositBalance(wallet.getDepositBalance().add(amount));
        walletRepository.save(wallet);

        PaymentTransaction transaction = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .transactionType(TransactionType.COLLATERAL_DEPOSIT)
                .status(TransactionStatus.SUCCESS)
                .referenceCode(referenceCode)
                .description(description)
                .build();

        transactionRepository.save(transaction);
        log.info("Successfully deposited {} collateral for user {}. New depositBalance: {}", amount, userId, wallet.getDepositBalance());
    }

    private String buildVietQrUrl(BigDecimal amount, String content) {
        String encodedContent = URLEncoder.encode(content, StandardCharsets.UTF_8);
        String encodedAccountName = URLEncoder.encode(COMPANY_ACCOUNT_NAME, StandardCharsets.UTF_8);
        return String.format("https://img.vietqr.io/image/%s-%s-compact2.png?amount=%s&addInfo=%s&accountName=%s",
                COMPANY_BANK_ID, COMPANY_ACCOUNT_NO, amount.longValue(), encodedContent, encodedAccountName);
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
                    .driverId(walletKeyResolver.canonical(requestDto.getDriverId()))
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
        return driverAdvanceT0Repository.findByDriverIdOrderByDisbursedAtDesc(
                walletKeyResolver.canonical(driverId));
    }

    /**
     * Lọc ra những tài xế đang bị khoá COD.
     *
     * <p>Dispatcher gọi trước mỗi lượt điều phối nên trả về đúng id mà nó đưa vào
     * (id hồ sơ Fleet), không phải khoá ví đã chuẩn hoá — nếu không dispatcher
     * sẽ không đối chiếu được với danh sách tài xế của nó.
     */
    public List<String> findCodLockedDrivers(List<String> driverIds) {
        if (driverIds == null || driverIds.isEmpty()) {
            return List.of();
        }
        Map<String, String> walletKeyToRequested = new LinkedHashMap<>();
        for (String driverId : driverIds) {
            walletKeyToRequested.putIfAbsent(walletKeyResolver.canonical(driverId), driverId);
        }
        return walletRepository.findCodLockedUserIds(List.copyOf(walletKeyToRequested.keySet())).stream()
                .map(walletKeyToRequested::get)
                .filter(Objects::nonNull)
                .toList();
    }

    /**
     * Lọc ra những tài xế chưa ký quỹ đủ (depositBalance &lt;= 0), kể cả tài xế
     * chưa từng tạo ví — khác {@link #findCodLockedDrivers}, ở đây "chưa có ví"
     * phải bị coi là chưa ký quỹ chứ không được mặc định hợp lệ.
     */
    public List<String> findDepositInsufficientDrivers(List<String> driverIds) {
        if (driverIds == null || driverIds.isEmpty()) {
            return List.of();
        }
        Map<String, String> walletKeyToRequested = new LinkedHashMap<>();
        for (String driverId : driverIds) {
            walletKeyToRequested.putIfAbsent(walletKeyResolver.canonical(driverId), driverId);
        }
        Set<String> sufficientKeys = new HashSet<>(
                walletRepository.findDepositSufficientUserIds(List.copyOf(walletKeyToRequested.keySet())));
        return walletKeyToRequested.entrySet().stream()
                .filter(entry -> !sufficientKeys.contains(entry.getKey()))
                .map(Map.Entry::getValue)
                .toList();
    }

    public List<PaymentTransaction> getTransactionsByUserId(String userId) {
        Wallet wallet = getOrCreateWallet(userId);
        return transactionRepository.findByWalletIdOrderByCreatedAtDesc(wallet.getId());
    }

    /**
     * Bảng "COD chưa nộp" cho kế toán: ai đang giữ tiền thu hộ, bao nhiêu, và
     * khoản cũ nhất đã treo từ bao giờ.
     *
     * <p>Hai truy vấn cho cả bảng — một cho danh sách ví, một cho toàn bộ bút
     * toán COD của những ví đó — rồi gom trong bộ nhớ. Không hỏi từng ví một.
     */
    public List<CodOutstandingDto> getCodOutstanding() {
        List<Wallet> wallets = walletRepository.findCodOutstandingWallets();
        if (wallets.isEmpty()) {
            return List.of();
        }

        Map<Long, LocalDateTime> oldestUnsettled = findOldestUnsettledCodCollection(
                wallets.stream().map(Wallet::getId).toList());

        return wallets.stream()
                .map(wallet -> CodOutstandingDto.builder()
                        .userId(wallet.getUserId())
                        .codHoldingBalance(wallet.getCodHoldingBalance())
                        .codLimit(wallet.getCodLimit())
                        .isCodLocked(wallet.getIsCodLocked())
                        .balance(wallet.getBalance())
                        .marginLoanBalance(wallet.getMarginLoanBalance())
                        .oldestUnsettledAt(oldestUnsettled.get(wallet.getId()))
                        .build())
                .toList();
    }

    /**
     * Với mỗi ví, mốc của khoản thu hộ cũ nhất chưa được bù đắp.
     *
     * <p>Đối trừ theo FIFO: tiền nộp về cấn vào khoản thu hộ cũ nhất trước.
     * Phải làm vậy vì {@code processCodSettlement} cho nộp từng phần — nếu chỉ
     * xem "có quyết toán sau lần thu hộ này không" thì một lần nộp 50 nghìn
     * cũng đủ làm khoản treo hai tuần trông như vừa mới phát sinh.
     */
    private Map<Long, LocalDateTime> findOldestUnsettledCodCollection(List<Long> walletIds) {
        List<PaymentTransaction> movements = transactionRepository.findByWalletIdsAndTypes(
                walletIds, List.of(TransactionType.COD_COLLECTED, TransactionType.COD_SETTLEMENT));

        // walletId → hàng đợi các khoản thu hộ còn treo, cũ nhất ở đầu.
        Map<Long, Deque<CodCollectionLot>> pending = new LinkedHashMap<>();

        for (PaymentTransaction movement : movements) {
            Long walletId = movement.getWallet().getId();
            Deque<CodCollectionLot> lots = pending.computeIfAbsent(walletId, key -> new ArrayDeque<>());

            if (movement.getTransactionType() == TransactionType.COD_COLLECTED) {
                lots.addLast(new CodCollectionLot(movement.getCreatedAt(), movement.getAmount()));
                continue;
            }

            BigDecimal remaining = movement.getAmount();
            while (remaining.compareTo(BigDecimal.ZERO) > 0 && !lots.isEmpty()) {
                CodCollectionLot head = lots.peekFirst();
                if (head.amount.compareTo(remaining) <= 0) {
                    remaining = remaining.subtract(head.amount);
                    lots.removeFirst();
                } else {
                    head.amount = head.amount.subtract(remaining);
                    remaining = BigDecimal.ZERO;
                }
            }
        }

        Map<Long, LocalDateTime> oldest = new LinkedHashMap<>();
        pending.forEach((walletId, lots) -> {
            CodCollectionLot head = lots.peekFirst();
            if (head != null) {
                oldest.put(walletId, head.collectedAt);
            }
        });
        return oldest;
    }

    /** Một lần thu hộ và phần còn chưa được cấn trừ của nó. */
    private static final class CodCollectionLot {
        private final LocalDateTime collectedAt;
        private BigDecimal amount;

        private CodCollectionLot(LocalDateTime collectedAt, BigDecimal amount) {
            this.collectedAt = collectedAt;
            this.amount = amount != null ? amount : BigDecimal.ZERO;
        }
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

    // ── Escrow tài xế (đưa payment vào luồng đặt đơn) ───────────────────────
    // Độc lập với hold/release ở trên (đó là tiền doanh nghiệp trả trước phí
    // ship). Escrow ở đây là ký quỹ của TÀI XẾ, trừ đúng giá trị khai báo
    // (declaredValue) của kiện hàng lúc xác nhận đã lấy hàng, không phải
    // codAmount — xem AGENT_HANDOVER/plan cho lý do tách 2 con số này.

    @Transactional
    public boolean holdDriverEscrow(String driverId, String orderId, String orderCode, BigDecimal amount) {
        Wallet wallet = getOrCreateWallet(driverId);

        if (wallet.getBalance().compareTo(amount) < 0) {
            throw new IllegalStateException("Insufficient balance. Available: " + wallet.getBalance());
        }

        wallet.setBalance(wallet.getBalance().subtract(amount));
        wallet.setHoldBalance(wallet.getHoldBalance().add(amount));
        walletRepository.save(wallet);

        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .orderId(orderId)
                .transactionType(TransactionType.DRIVER_ESCROW_HOLD)
                .status(TransactionStatus.PENDING)
                .description("Giữ escrow lấy hàng đơn " + (orderCode != null ? orderCode : orderId))
                .build());
        return true;
    }

    /**
     * Hoàn escrow về ví tài xế. Cố ý không throw khi không đủ {@code holdBalance}
     * để hoàn — hàm này bị gọi từ nhiều nơi có thể trùng nhau (huỷ đơn, tất toán
     * giao hàng), nên phải là no-op an toàn khi đã hoàn rồi.
     */
    @Transactional
    public void refundDriverEscrow(String driverId, String orderId, BigDecimal amount) {
        Wallet wallet = getOrCreateWallet(driverId);
        BigDecimal refundable = wallet.getHoldBalance().min(amount);

        if (refundable.compareTo(BigDecimal.ZERO) <= 0) {
            log.warn("Không có escrow để hoàn cho tài xế {} đơn {} (holdBalance={}, yêu cầu={})",
                    driverId, orderId, wallet.getHoldBalance(), amount);
            return;
        }
        if (refundable.compareTo(amount) < 0) {
            log.warn("Chỉ hoàn được {} / {} escrow cho tài xế {} đơn {} (holdBalance không đủ).",
                    refundable, amount, driverId, orderId);
        }

        wallet.setHoldBalance(wallet.getHoldBalance().subtract(refundable));
        wallet.setBalance(wallet.getBalance().add(refundable));
        walletRepository.save(wallet);

        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(refundable)
                .orderId(orderId)
                .transactionType(TransactionType.DRIVER_ESCROW_REFUND)
                .status(TransactionStatus.SUCCESS)
                .description("Hoàn escrow đơn " + orderId)
                .build());
    }

    private void remitCodToBusiness(String driverId, String businessUserId, String orderId, String orderCode, BigDecimal amount) {
        if (businessUserId == null) {
            log.warn("Đơn {} cần thu hộ nhưng thiếu businessUserId, bỏ qua chuyển tiền hàng.", orderId);
            return;
        }

        // settleOrderDelivery có thể chạy lại (RabbitMQ redeliver) — chặn cộng/trừ
        // trùng lặp cho cùng một đơn.
        boolean alreadyCollected = transactionRepository.existsByOrderIdAndTransactionTypeIn(
                orderId, List.of(TransactionType.COD_COLLECTED));
        if (alreadyCollected) {
            log.info("Đơn {} đã ghi nhận thu COD tiền mặt trước đó, bỏ qua xử lý lại.", orderId);
            return;
        }

        // Tài xế đang cầm tiền mặt khách đưa — đây là dư nợ COD tài xế còn giữ,
        // chưa từng được cộng vào balance khả dụng nên không được trừ balance ở
        // đây (bug cũ: trừ thẳng balance dù balance chưa từng nhận số tiền này).
        trackCodHeldByDriver(driverId, orderId, orderCode, amount);

        Wallet businessWallet = getOrCreateWallet(businessUserId);
        businessWallet.setBalance(businessWallet.getBalance().add(amount));
        walletRepository.save(businessWallet);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(businessWallet)
                .amount(amount)
                .orderId(orderId)
                .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS)
                .status(TransactionStatus.SUCCESS)
                .description("Nhận tiền hàng thu hộ đơn " + orderId)
                .build());
    }

    /**
     * Tất toán khi đơn giao thành công — 3 bước độc lập:
     * 1. Escrow (declaredValue) luôn hoàn về ví tài xế.
     * 2. Nếu cần thu hộ (codAmount > 0) và KHÔNG thu qua QR (xem
     *    {@link #generateDeliveryCollectionQr}, để lại bút toán PENDING đánh dấu
     *    "đang chờ khách chuyển khoản" khiến bước này tự bỏ qua) thì chuyển
     *    codAmount từ ví tài xế sang ví doanh nghiệp.
     * 3. Phí ship — đơn PREPAID thì doanh nghiệp đã trả trước lúc đặt đơn (hold
     *    + settle bên order-service) nên chỉ cần cấn trừ trả tài xế; đơn COD
     *    doanh nghiệp chưa trả gì trước đó nên phải trừ ví doanh nghiệp ngay
     *    lúc này trước khi cấn trừ. Phần trả tài xế đi qua waterfall
     *    ({@link CashflowAllocationService#processTripGrossEarnings}) — coi mỗi
     *    đơn là một "chuyến" (tripId = orderId) vì hệ thống chưa có khái niệm
     *    tổng thu nhập theo cả manifest.
     */
    @Transactional
    public void settleOrderDelivery(OrderDeliveredEvent event) {
        if (event == null || event.getOrderId() == null || event.getDriverId() == null) {
            log.warn("OrderDeliveredEvent thiếu dữ liệu, bỏ qua tất toán: {}", event);
            return;
        }

        String orderId = event.getOrderId();

        BigDecimal declaredValue = event.getDeclaredValue();
        if (declaredValue != null && declaredValue.compareTo(BigDecimal.ZERO) > 0) {
            refundDriverEscrow(event.getDriverId(), orderId, declaredValue);
        }

        BigDecimal codAmount = event.getCodAmount();
        if (codAmount != null && codAmount.compareTo(BigDecimal.ZERO) > 0) {
            boolean handledSeparately = transactionRepository.existsByOrderIdAndTransactionTypeIn(
                    orderId, List.of(TransactionType.COD_REMITTANCE_TO_BUSINESS));
            if (handledSeparately) {
                log.info("Đơn {} đang/đã thu tiền hàng qua QR chuyển khoản, bỏ qua thu tiền mặt tự động.", orderId);
            } else {
                remitCodToBusiness(event.getDriverId(), event.getBusinessUserId(), orderId, event.getOrderCode(), codAmount);
            }
        }

        BigDecimal shippingFee = event.getShippingFee();
        if (shippingFee != null && shippingFee.compareTo(BigDecimal.ZERO) > 0) {
            // GROSS_EARNING là bút toán đầu tiên waterfall ghi cho tripId=orderId
            // này — dùng làm mốc chặn xử lý trùng lặp nếu event bị gửi lại.
            boolean alreadyPaid = transactionRepository.existsByOrderIdAndTransactionTypeIn(
                    orderId, List.of(TransactionType.GROSS_EARNING));
            if (alreadyPaid) {
                log.info("Đơn {} đã cấn trừ trả tài xế trước đó, bỏ qua xử lý lại.", orderId);
            } else {
                if (!"PREPAID".equalsIgnoreCase(event.getPaymentMethod())) {
                    chargeCodBusinessForShippingFee(event.getBusinessUserId(), orderId, shippingFee);
                }
                cashflowAllocationService.processTripGrossEarnings(event.getDriverId(), orderId, shippingFee);
            }
        }
    }

    /**
     * Đơn COD: doanh nghiệp chưa trả phí ship trước đó (khác PREPAID có hold từ
     * lúc đặt đơn), nên trừ thẳng ví doanh nghiệp lúc giao xong — trước đây
     * bước này bị bỏ sót hoàn toàn nên doanh nghiệp COD không bao giờ trả phí
     * ship. Phần trả cho tài xế nằm ở waterfall, không phải ở đây.
     */
    private void chargeCodBusinessForShippingFee(String businessUserId, String orderId, BigDecimal shippingFee) {
        if (businessUserId == null) {
            log.warn("Đơn {} COD thiếu businessUserId, không trừ được phí ship của doanh nghiệp.", orderId);
            return;
        }
        Wallet businessWallet = getOrCreateWallet(businessUserId);
        businessWallet.setBalance(businessWallet.getBalance().subtract(shippingFee));
        walletRepository.save(businessWallet);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(businessWallet)
                .amount(shippingFee)
                .orderId(orderId)
                .transactionType(TransactionType.SHIPPING_FEE_PAYOUT)
                .status(TransactionStatus.SUCCESS)
                .description("Thanh toán phí ship đơn " + orderId + " (COD, thu khi giao xong)")
                .build());
    }

    /**
     * Mã VietQR để khách nhận hàng chuyển khoản tiền hàng thay vì trả tiền mặt.
     * Ghi ngay một bút toán PENDING gắn {@code orderId} để {@link #settleOrderDelivery}
     * biết mà nhường việc thu tiền cho webhook, kể cả khi event giao hàng tới
     * trước lúc khách thật sự chuyển khoản.
     */
    @Transactional
    public DeliveryCollectionQrDto generateDeliveryCollectionQr(String orderId, String orderCode,
            String rawDriverId, String rawBusinessUserId, BigDecimal codAmount, BigDecimal declaredValue) {
        String driverId = walletKeyResolver.canonical(rawDriverId);
        String businessUserId = walletKeyResolver.canonical(rawBusinessUserId);
        String content = "VEC GIAO " + orderCode;

        DeliveryCollectionSessionDto session = DeliveryCollectionSessionDto.builder()
                .orderId(orderId)
                .driverId(driverId)
                .businessUserId(businessUserId)
                .codAmount(codAmount)
                .declaredValue(declaredValue)
                .build();
        try {
            stringRedisTemplate.opsForValue().set(
                    "delivery-collection:" + orderCode,
                    objectMapper.writeValueAsString(session),
                    Duration.ofHours(24));
        } catch (Exception e) {
            log.warn("Could not cache delivery-collection session for order {}: {}", orderCode, e.getMessage());
        }

        boolean alreadyPending = transactionRepository.existsByOrderIdAndTransactionTypeIn(
                orderId, List.of(TransactionType.COD_REMITTANCE_TO_BUSINESS));
        if (!alreadyPending) {
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(getOrCreateWallet(businessUserId))
                    .amount(codAmount)
                    .orderId(orderId)
                    .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS)
                    .status(TransactionStatus.PENDING)
                    .description("Chờ khách chuyển khoản tiền hàng đơn " + orderCode)
                    .build());
        }

        return DeliveryCollectionQrDto.builder()
                .orderId(orderId)
                .orderCode(orderCode)
                .amount(codAmount)
                .bankName(COMPANY_BANK_NAME)
                .accountNumber(COMPANY_ACCOUNT_NO)
                .accountHolder(COMPANY_ACCOUNT_NAME)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(codAmount, content))
                .build();
    }

    /** Webhook Sepay gọi vào khi khách quét mã "VEC GIAO {orderCode}" chuyển khoản. */
    @Transactional
    public void processDeliveryCollectionPayment(String orderCode, BigDecimal amount, String referenceCode) {
        log.info("Processing delivery collection payment for order {} amount {}", orderCode, amount);

        if (transactionRepository.findByReferenceCode(referenceCode).isPresent()) {
            log.warn("Delivery collection reference code {} already processed", referenceCode);
            return;
        }

        String raw;
        try {
            raw = stringRedisTemplate.opsForValue().get("delivery-collection:" + orderCode);
        } catch (Exception e) {
            log.error("Redis error resolving delivery-collection session for order {}: {}", orderCode, e.getMessage());
            return;
        }
        if (raw == null) {
            log.warn("No delivery-collection session found for order {}, cannot process payment.", orderCode);
            return;
        }

        DeliveryCollectionSessionDto session;
        try {
            session = objectMapper.readValue(raw, DeliveryCollectionSessionDto.class);
        } catch (Exception e) {
            log.error("Could not parse delivery-collection session for order {}: {}", orderCode, e.getMessage());
            return;
        }

        if (session.getDeclaredValue() != null && session.getDeclaredValue().compareTo(BigDecimal.ZERO) > 0) {
            refundDriverEscrow(session.getDriverId(), session.getOrderId(), session.getDeclaredValue());
        }

        if (session.getBusinessUserId() == null) {
            log.warn("Delivery-collection session cho đơn {} thiếu businessUserId, bỏ qua ghi có.", orderCode);
            return;
        }

        Wallet businessWallet = getOrCreateWallet(session.getBusinessUserId());
        BigDecimal balanceBefore = businessWallet.getBalance();
        businessWallet.setBalance(balanceBefore.add(amount));
        walletRepository.save(businessWallet);

        Optional<PaymentTransaction> pending = transactionRepository.findFirstByOrderIdAndTransactionTypeAndStatus(
                session.getOrderId(), TransactionType.COD_REMITTANCE_TO_BUSINESS, TransactionStatus.PENDING);

        PaymentTransaction tx = pending.orElseGet(() -> PaymentTransaction.builder()
                .wallet(businessWallet)
                .amount(amount)
                .orderId(session.getOrderId())
                .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS)
                .build());
        tx.setWallet(businessWallet);
        tx.setAmount(amount);
        tx.setStatus(TransactionStatus.SUCCESS);
        tx.setReferenceCode(referenceCode);
        tx.setBalanceBefore(balanceBefore);
        tx.setBalanceAfter(businessWallet.getBalance());
        tx.setDescription("Khách chuyển khoản tiền hàng đơn " + orderCode);
        transactionRepository.save(tx);
    }
}
