package fit.iuh.se.paymentservice.service;

import tools.jackson.databind.ObjectMapper;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionQrDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionSessionDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionStatusDto;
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
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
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

    // Tài khoản/VA nhận tiền của công ty, dùng chung cho các loại QR nạp/thu tiền.
    // Không đặt mặc định thật ở đây: một số tài khoản giả lộ ra trong source là
    // không ai chuyển tiền thật được, phải luôn cấu hình qua .env (xem
    // application.properties: app.company-account.*).
    @Value("${app.company-account.bank-id}")
    private String companyBankId;

    @Value("${app.company-account.bank-name}")
    private String companyBankName;

    @Value("${app.company-account.number}")
    private String companyAccountNo;

    @Value("${app.company-account.holder}")
    private String companyAccountName;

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
        if (payload.containsKey("balance")) {
            wallet.setBalance(new BigDecimal(String.valueOf(payload.get("balance"))));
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

    // UserId là UUID (36 ký tự) — nhét thẳng vào nội dung chuyển khoản thì
    // "VEC NAP <uuid>" dài ~44 ký tự, vượt giới hạn addInfo mà VietQR/app ngân
    // hàng cho phép (thường ~25 ký tự) nên bị cắt/sửa khi quét QR, làm sai lệch
    // với nội dung hiển thị và khiến webhook không khớp được regex. Thay vào đó
    // sinh một mã ngắn, ánh xạ tạm trong Redis sang userId thật (cùng cách
    // {@link #generateDeliveryCollectionQr} đã dùng orderCode cho đơn GIAO).
    private static final String DEPOSIT_CODE_KEY_PREFIX = "wallet:deposit-code:";
    private static final Duration DEPOSIT_CODE_TTL = Duration.ofHours(24);
    private static final Duration DELIVERY_COLLECTION_TTL = Duration.ofHours(24);
    private static final String DEPOSIT_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // bỏ 0/O, 1/I/L dễ nhầm
    private static final int DEPOSIT_CODE_LENGTH = 8;
    private static final java.security.SecureRandom DEPOSIT_CODE_RANDOM = new java.security.SecureRandom();

    /**
     * Thông tin chuyển khoản để nạp tiền vào ví.
     *
     * Nội dung chuyển khoản là "VEC NAP {mã ngắn}" — mã này được tra ngược ra
     * userId trong {@code SepayWebhookController}, nên tiền về là tự vào đúng
     * ví mà không cần thao tác tay.
     */
    public WalletDepositQrDto generateDepositQr(String rawUserId, BigDecimal suggestedAmount) {
        String userId = walletKeyResolver.canonical(rawUserId);
        BigDecimal amount = suggestedAmount != null && suggestedAmount.compareTo(BigDecimal.ZERO) > 0
                ? suggestedAmount
                : BigDecimal.ZERO;
        String code = generateDepositCode("NAP", userId);
        String content = "VEC NAP " + code;

        return WalletDepositQrDto.builder()
                .userId(userId)
                .suggestedAmount(amount)
                .bankName(companyBankName)
                .accountNumber(companyAccountNo)
                .accountHolder(companyAccountName)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(amount, content))
                .expiresAt(LocalDateTime.now().plus(DEPOSIT_CODE_TTL))
                .build();
    }

    /**
     * Thông tin chuyển khoản để nạp tiền ký quỹ (điều kiện để được nhận đơn —
     * xem {@link #findDepositInsufficientDrivers}).
     *
     * Nội dung chuyển khoản là "VEC KYQUY {mã ngắn}", tra ngược ra userId ở
     * webhook để cộng thẳng vào depositBalance thay vì balance thường.
     */
    public WalletDepositQrDto generateCollateralDepositQr(String rawUserId, BigDecimal suggestedAmount) {
        String userId = walletKeyResolver.canonical(rawUserId);
        BigDecimal amount = suggestedAmount != null && suggestedAmount.compareTo(BigDecimal.ZERO) > 0
                ? suggestedAmount
                : BigDecimal.ZERO;
        String code = generateDepositCode("KYQUY", userId);
        String content = "VEC KYQUY " + code;

        return WalletDepositQrDto.builder()
                .userId(userId)
                .suggestedAmount(amount)
                .bankName(companyBankName)
                .accountNumber(companyAccountNo)
                .accountHolder(companyAccountName)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(amount, content))
                .expiresAt(LocalDateTime.now().plus(DEPOSIT_CODE_TTL))
                .build();
    }

    private String generateDepositCode(String type, String userId) {
        String code;
        String key;
        do {
            StringBuilder sb = new StringBuilder(DEPOSIT_CODE_LENGTH);
            for (int i = 0; i < DEPOSIT_CODE_LENGTH; i++) {
                sb.append(DEPOSIT_CODE_ALPHABET.charAt(DEPOSIT_CODE_RANDOM.nextInt(DEPOSIT_CODE_ALPHABET.length())));
            }
            code = sb.toString();
            key = depositCodeKey(type, code);
        } while (Boolean.TRUE.equals(stringRedisTemplate.hasKey(key)));

        stringRedisTemplate.opsForValue().set(key, userId, DEPOSIT_CODE_TTL);
        return code;
    }

    /**
     * Chuẩn hoá orderCode giống cách ngân hàng (MB) tự làm khi chuyển tiếp nội
     * dung CK cho Sepay: chỉ giữ chữ và số, bỏ hết "-"/"_"/khoảng trắng. Phải
     * dùng đúng hàm này ở cả lúc tạo khoá Redis (generateDeliveryCollectionQr)
     * lẫn lúc tra cứu (qua orderCode mà SepayWebhookController#GIAO_PATTERN
     * bắt được) thì hai bên mới khớp nhau.
     */
    private String normalizeOrderCode(String orderCode) {
        return orderCode == null ? "" : orderCode.toUpperCase().replaceAll("[^A-Z0-9]", "");
    }

    /**
     * Tra mã ngắn trong nội dung "VEC NAP/KYQUY {code}" ra userId thật. Dùng
     * một lần rồi xoá — quét lại QR cũ (đã hết hạn hoặc đã dùng) sẽ không map
     * được, tránh cộng nhầm ví khi người khác vô tình lặp lại mã.
     */
    public Optional<String> consumeDepositCode(String type, String code) {
        String key = depositCodeKey(type, code);
        String userId = stringRedisTemplate.opsForValue().get(key);
        if (userId != null) {
            stringRedisTemplate.delete(key);
        }
        return Optional.ofNullable(userId);
    }

    private String depositCodeKey(String type, String code) {
        return DEPOSIT_CODE_KEY_PREFIX + type + ":" + code.toUpperCase();
    }

    /** Ví hệ thống dùng chung để gắn các bút toán không xác định được chủ ví thật. */
    private static final String UNMATCHED_WALLET_USER_ID = "SYSTEM_UNMATCHED_SEPAY";

    /**
     * Tiền đã thật sự về tài khoản ngân hàng (Sepay chỉ bắn webhook cho giao
     * dịch tiền vào có thật) nhưng hệ thống không khớp được vào ví nào — mã
     * hết hạn/đã dùng, nội dung sai định dạng, hoặc đơn GIAO thiếu phiên. Trước
     * đây các nhánh này chỉ {@code log.warn} rồi bỏ qua, không để lại dấu vết
     * gì trong DB (CT-15): người đã chuyển tiền thật không có gì để tra soát
     * ngoài việc tự mò dashboard Sepay/sao kê ngân hàng.
     *
     * KHÔNG cộng tiền vào ví ai cả — chỉ ghi một bút toán {@code NEEDS_REVIEW}
     * gắn vào ví hệ thống dùng chung, đủ để ops tra được qua
     * {@code GET /v1/wallets/transactions/SYSTEM_UNMATCHED_SEPAY} (yêu cầu
     * quyền back-office).
     */
    @Transactional
    public void recordUnmatchedTransfer(String referenceCode, BigDecimal amount, String reason, String rawContent) {
        if (transactionRepository.findByReferenceCode(referenceCode).isPresent()) {
            log.warn("Unmatched transfer {} already recorded", referenceCode);
            return;
        }

        Wallet systemWallet = getOrCreateWallet(UNMATCHED_WALLET_USER_ID);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(systemWallet)
                .amount(amount)
                .transactionType(TransactionType.UNMATCHED_SEPAY_TRANSFER)
                .status(TransactionStatus.NEEDS_REVIEW)
                .referenceCode(referenceCode)
                .description(reason + " — nội dung gốc: " + rawContent)
                .build());
        log.warn("Recorded unmatched Sepay transfer {} ({} đ): {} — content: {}",
                referenceCode, amount, reason, rawContent);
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
        String encodedAccountName = URLEncoder.encode(companyAccountName, StandardCharsets.UTF_8);
        return String.format("https://img.vietqr.io/image/%s-%s-compact2.png?amount=%s&addInfo=%s&accountName=%s",
                companyBankId, companyAccountNo, amount.longValue(), encodedContent, encodedAccountName);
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
     * Lọc ra những tài xế chưa ký quỹ đủ (depositBalance &lt;= 0), kể cả tài xế
     * chưa từng tạo ví — "chưa có ví" phải bị coi là chưa ký quỹ chứ không
     * được mặc định hợp lệ.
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


    @Transactional
    public boolean holdFunds(String userId, BigDecimal amount, String orderId, String orderCode) {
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
                .orderId(orderId)
                .transactionType(TransactionType.PAYMENT)
                .status(TransactionStatus.PENDING)
                .description("Giữ tiền phí ship đơn " + (orderCode != null ? orderCode : orderId))
                .build();
        transactionRepository.save(tx);
        return true;
    }

    @Transactional
    public boolean releaseFunds(String userId, BigDecimal amount, String action, String orderId, String orderCode) {
        Wallet wallet = getOrCreateWallet(userId);

        if (wallet.getHoldBalance().compareTo(amount) < 0) {
            throw new IllegalStateException("Insufficient hold balance.");
        }

        wallet.setHoldBalance(wallet.getHoldBalance().subtract(amount));

        boolean isRefund = "REFUND".equalsIgnoreCase(action);
        if (isRefund) {
            wallet.setBalance(wallet.getBalance().add(amount));
        }
        walletRepository.save(wallet);

        String orderRef = orderCode != null ? orderCode : orderId;
        PaymentTransaction tx = PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .orderId(orderId)
                .transactionType(isRefund ? TransactionType.REFUND : TransactionType.PAYMENT)
                .status(TransactionStatus.SUCCESS)
                .description(isRefund
                        ? "Hoàn tiền phí ship đơn " + orderRef
                        : "Tất toán phí ship đơn " + orderRef)
                .build();
        transactionRepository.save(tx);
        return true;
    }

    // ── Escrow tài xế (đưa payment vào luồng đặt đơn) ───────────────────────
    // Độc lập với hold/release ở trên (đó là tiền doanh nghiệp trả trước phí
    // ship). Escrow ở đây là ký quỹ của TÀI XẾ, đúng bằng declaredValue của
    // kiện hàng — với đơn COD, declaredValue cũng CHÍNH LÀ số tiền thu hộ
    // (hai khái niệm đã gộp làm một, không còn codAmount riêng).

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
    public void refundDriverEscrow(String driverId, String orderId, String orderCode, BigDecimal amount) {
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
                .description("Hoàn ký quỹ tiền hàng đơn " + (orderCode != null ? orderCode : orderId))
                .build());
    }

    /**
     * Đơn COD: ký quỹ (holdBalance) KHÔNG hoàn về tài xế mà chuyển thẳng sang
     * ví doanh nghiệp — tài xế đã cầm tiền mặt (declaredValue + shippingFee)
     * từ khách nên khoản ký quỹ đang giữ trong hệ thống đóng vai trò "nộp lại
     * tiền hàng" thay họ, không cần tài xế tự chuyển khoản nộp về công ty nữa.
     * Cùng cơ chế trừ holdBalance như {@link #refundDriverEscrow}, chỉ khác
     * đích đến — nên cũng an toàn khi gọi trùng (redeliver) theo cách tương tự.
     */
    private void remitEscrowToBusiness(String driverId, String businessUserId, String orderId, String orderCode, BigDecimal amount) {
        if (businessUserId == null) {
            log.warn("Đơn {} cần thu hộ nhưng thiếu businessUserId, bỏ qua chuyển tiền hàng.", orderId);
            return;
        }

        Wallet driverWallet = getOrCreateWallet(driverId);
        BigDecimal remittable = driverWallet.getHoldBalance().min(amount);
        if (remittable.compareTo(BigDecimal.ZERO) <= 0) {
            log.warn("Không có escrow để chuyển cho doanh nghiệp, đơn {} tài xế {} (holdBalance={}, yêu cầu={})",
                    orderId, driverId, driverWallet.getHoldBalance(), amount);
            return;
        }
        if (remittable.compareTo(amount) < 0) {
            log.warn("Chỉ chuyển được {} / {} escrow cho doanh nghiệp, đơn {} tài xế {} (holdBalance không đủ).",
                    remittable, amount, orderId, driverId);
        }

        driverWallet.setHoldBalance(driverWallet.getHoldBalance().subtract(remittable));
        walletRepository.save(driverWallet);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(driverWallet)
                .amount(remittable)
                .orderId(orderId)
                .transactionType(TransactionType.DRIVER_ESCROW_REMITTED)
                .status(TransactionStatus.SUCCESS)
                .description("Chuyển tiền hàng thu hộ đơn " + (orderCode != null ? orderCode : orderId) + " cho doanh nghiệp")
                .build());

        Wallet businessWallet = getOrCreateWallet(businessUserId);
        businessWallet.setBalance(businessWallet.getBalance().add(remittable));
        walletRepository.save(businessWallet);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(businessWallet)
                .amount(remittable)
                .orderId(orderId)
                .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS)
                .status(TransactionStatus.SUCCESS)
                .description("Nhận tiền hàng thu hộ đơn " + (orderCode != null ? orderCode : orderId))
                .build());
    }

    /**
     * Tất toán khi đơn giao thành công — 2 bước độc lập:
     * 1. Escrow (= declaredValue = tiền thu hộ với đơn COD, xem
     *    {@link #remitEscrowToBusiness}): đơn PREPAID luôn hoàn về ví tài xế
     *    (business đã trả trước lúc đặt đơn). Đơn COD thì chuyển sang ví
     *    doanh nghiệp thay vì hoàn — TRỪ KHI khách đã chọn chuyển khoản qua QR
     *    (xem {@link #generateDeliveryCollectionQr}, để lại bút toán đánh dấu
     *    "đang/đã thu qua QR"), lúc đó tài xế chưa hề cầm tiền mặt nên escrow
     *    vẫn phải hoàn về họ như bình thường.
     * 2. Phí ship — đơn PREPAID thì doanh nghiệp đã trả trước lúc đặt đơn (hold
     *    + settle bên order-service) nên chỉ cần cấn trừ trả tài xế; đơn COD thì
     *    tài xế thu tiền mặt phí ship này trực tiếp từ khách nhận hàng cùng lúc
     *    với declaredValue (xem app tài xế, màn hình giao hàng) nên doanh nghiệp
     *    KHÔNG bị trừ ví — tiền đã có sẵn trong tay tài xế. Phần trả tài xế vẫn
     *    đi qua waterfall ({@link CashflowAllocationService#processTripGrossEarnings})
     *    như một cách hệ thống hoá đơn "thực nhận" của tài xế (trừ phí nền tảng,
     *    cấn nợ vay ký quỹ...) — coi mỗi đơn là một "chuyến" (tripId = orderId)
     *    vì hệ thống chưa có khái niệm tổng thu nhập theo cả manifest.
     */
    @Transactional
    public void settleOrderDelivery(OrderDeliveredEvent event) {
        if (event == null || event.getOrderId() == null || event.getDriverId() == null) {
            log.warn("OrderDeliveredEvent thiếu dữ liệu, bỏ qua tất toán: {}", event);
            return;
        }

        String orderId = event.getOrderId();
        boolean isCod = "COD".equalsIgnoreCase(event.getPaymentMethod());

        BigDecimal declaredValue = event.getDeclaredValue();
        if (declaredValue != null && declaredValue.compareTo(BigDecimal.ZERO) > 0) {
            if (isCod) {
                boolean paidViaQr = transactionRepository.existsByOrderIdAndTransactionTypeIn(
                        orderId, List.of(TransactionType.COD_REMITTANCE_TO_BUSINESS));
                if (paidViaQr) {
                    log.info("Đơn {} đang/đã thu tiền hàng qua QR chuyển khoản, hoàn escrow về tài xế thay vì chuyển cho doanh nghiệp.", orderId);
                    refundDriverEscrow(event.getDriverId(), orderId, event.getOrderCode(), declaredValue);
                } else {
                    remitEscrowToBusiness(event.getDriverId(), event.getBusinessUserId(), orderId, event.getOrderCode(), declaredValue);
                }
            } else {
                refundDriverEscrow(event.getDriverId(), orderId, event.getOrderCode(), declaredValue);
            }
        }

        BigDecimal shippingFee = event.getShippingFee();
        if (shippingFee != null && shippingFee.compareTo(BigDecimal.ZERO) > 0) {
            // NET_PAYOUT (hoặc MARGIN_LOAN_REPAYMENT nếu cấn hết vào nợ vay) là bút
            // toán waterfall ghi cho tripId=orderId này — dùng làm mốc chặn xử lý
            // trùng lặp nếu event bị gửi lại. Trước đây khoá theo GROSS_EARNING,
            // nhưng bước đó không còn tạo bút toán riêng nữa (gộp cước gộp + phí
            // nền tảng vào 1 bút toán/thông báo duy nhất — xem CashflowAllocationService).
            // Loại trùng theo (orderId, ví tài xế) chứ không phải riêng orderId:
            // một đơn nhiều kiện có thể bị chia cho nhiều tài xế khác nhau, mỗi
            // người đều phải được trả phần phí ship của mình — nếu chỉ khoá theo
            // orderId thì tài xế thứ hai của cùng đơn sẽ bị bỏ qua vì "đã xử lý".
            Wallet driverWallet = getOrCreateWallet(event.getDriverId());
            boolean alreadyPaid = transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(
                    orderId, driverWallet, List.of(TransactionType.NET_PAYOUT, TransactionType.MARGIN_LOAN_REPAYMENT));
            if (alreadyPaid) {
                log.info("Đơn {} đã cấn trừ trả tài xế {} trước đó, bỏ qua xử lý lại.", orderId, event.getDriverId());
            } else {
                // Đơn COD: tài xế đã thu tiền mặt phí ship trực tiếp từ khách, nên
                // không trừ ví doanh nghiệp nữa (trước đây trừ ở đây gây thu hai lần
                // khi app tài xế đổi sang thu gộp declaredValue + shippingFee từ khách).
                cashflowAllocationService.processTripGrossEarnings(event.getDriverId(), orderId, event.getOrderCode(), shippingFee);
            }
        }
    }

    /**
     * Mã VietQR để khách nhận hàng chuyển khoản tiền hàng thay vì trả tiền mặt.
     * Ghi ngay một bút toán PENDING gắn {@code orderId} để {@link #settleOrderDelivery}
     * biết mà nhường việc thu tiền cho webhook, kể cả khi event giao hàng tới
     * trước lúc khách thật sự chuyển khoản.
     */
    @Transactional
    public DeliveryCollectionQrDto generateDeliveryCollectionQr(String orderId, String orderCode,
            String rawDriverId, String rawBusinessUserId, BigDecimal declaredValue) {
        String driverId = walletKeyResolver.canonical(rawDriverId);
        String businessUserId = walletKeyResolver.canonical(rawBusinessUserId);
        // orderCode thật ("ORD-946078-98EF-P001") có dấu "-", nhưng ngân hàng
        // (MB) tự lược bỏ mọi ký tự đặc biệt khi chuyển tiếp nội dung CK cho
        // Sepay — nội dung webhook nhận được không còn dấu "-" nào cả. Nếu dùng
        // thẳng orderCode có dấu "-" để build content/khoá Redis thì webhook
        // KHÔNG BAO GIỜ khớp được, dù khách chuyển khoản đúng số tiền, đúng nội
        // dung hiển thị trên QR (đã từng làm mất 2 khoản thu hộ thật, xem
        // SepayWebhookController#GIAO_PATTERN). Chuẩn hoá cả hai chiều giống
        // ngân hàng làm — chỉ giữ chữ và số — để khoá Redis khớp với những gì
        // webhook thực sự nhận được.
        String normalizedOrderCode = normalizeOrderCode(orderCode);
        String content = "VEC GIAO " + normalizedOrderCode;

        DeliveryCollectionSessionDto session = DeliveryCollectionSessionDto.builder()
                .orderId(orderId)
                .orderCode(orderCode)
                .driverId(driverId)
                .businessUserId(businessUserId)
                .declaredValue(declaredValue)
                .build();
        try {
            stringRedisTemplate.opsForValue().set(
                    "delivery-collection:" + normalizedOrderCode,
                    objectMapper.writeValueAsString(session),
                    DELIVERY_COLLECTION_TTL);
        } catch (Exception e) {
            log.warn("Could not cache delivery-collection session for order {}: {}", orderCode, e.getMessage());
        }

        boolean alreadyPending = transactionRepository.existsByOrderIdAndTransactionTypeIn(
                orderId, List.of(TransactionType.COD_REMITTANCE_TO_BUSINESS));
        if (!alreadyPending) {
            transactionRepository.save(PaymentTransaction.builder()
                    .wallet(getOrCreateWallet(businessUserId))
                    .amount(declaredValue)
                    .orderId(orderId)
                    .transactionType(TransactionType.COD_REMITTANCE_TO_BUSINESS)
                    .status(TransactionStatus.PENDING)
                    .description("Chờ khách chuyển khoản tiền hàng đơn " + orderCode)
                    .build());
        }

        return DeliveryCollectionQrDto.builder()
                .orderId(orderId)
                .orderCode(orderCode)
                .amount(declaredValue)
                .bankName(companyBankName)
                .accountNumber(companyAccountNo)
                .accountHolder(companyAccountName)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(declaredValue, content))
                .expiresAt(LocalDateTime.now().plus(DELIVERY_COLLECTION_TTL))
                .build();
    }

    /**
     * App tài xế poll endpoint này sau khi đưa QR cho khách, để biết webhook
     * Sepay đã khớp và ghi có cho doanh nghiệp thật hay chưa — tránh cho hoàn
     * tất giao hàng ngay khi tài xế mới chỉ BẤM chọn "khách chuyển khoản".
     */
    public DeliveryCollectionStatusDto getDeliveryCollectionStatus(String orderId) {
        Optional<PaymentTransaction> tx = transactionRepository.findFirstByOrderIdAndTransactionType(
                orderId, TransactionType.COD_REMITTANCE_TO_BUSINESS);

        if (tx.isEmpty()) {
            return DeliveryCollectionStatusDto.builder()
                    .orderId(orderId)
                    .status("NOT_FOUND")
                    .build();
        }

        PaymentTransaction transaction = tx.get();
        String status = transaction.getStatus() == TransactionStatus.SUCCESS ? "SUCCESS" : "PENDING";
        return DeliveryCollectionStatusDto.builder()
                .orderId(orderId)
                .status(status)
                .amount(transaction.getAmount())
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

        String content = "VEC GIAO " + orderCode;
        String raw;
        try {
            raw = stringRedisTemplate.opsForValue().get("delivery-collection:" + orderCode);
        } catch (Exception e) {
            log.error("Redis error resolving delivery-collection session for order {}: {}", orderCode, e.getMessage());
            recordUnmatchedTransfer(referenceCode, amount, "Lỗi Redis khi tra phiên thu hộ đơn " + orderCode, content);
            return;
        }
        if (raw == null) {
            log.warn("No delivery-collection session found for order {}, cannot process payment.", orderCode);
            recordUnmatchedTransfer(referenceCode, amount, "Không có phiên thu hộ cho đơn " + orderCode, content);
            return;
        }

        DeliveryCollectionSessionDto session;
        try {
            session = objectMapper.readValue(raw, DeliveryCollectionSessionDto.class);
        } catch (Exception e) {
            log.error("Could not parse delivery-collection session for order {}: {}", orderCode, e.getMessage());
            recordUnmatchedTransfer(referenceCode, amount, "Lỗi đọc phiên thu hộ đơn " + orderCode, content);
            return;
        }

        if (session.getDeclaredValue() != null && session.getDeclaredValue().compareTo(BigDecimal.ZERO) > 0) {
            refundDriverEscrow(session.getDriverId(), session.getOrderId(), session.getOrderCode(), session.getDeclaredValue());
        }

        if (session.getBusinessUserId() == null) {
            log.warn("Delivery-collection session cho đơn {} thiếu businessUserId, bỏ qua ghi có.", orderCode);
            recordUnmatchedTransfer(referenceCode, amount, "Phiên thu hộ đơn " + orderCode + " thiếu businessUserId", content);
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
