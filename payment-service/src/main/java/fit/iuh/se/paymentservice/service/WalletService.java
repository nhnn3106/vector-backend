package fit.iuh.se.paymentservice.service;

import tools.jackson.databind.ObjectMapper;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionQrDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionSessionDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionStatusDto;
import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.dto.DriverAdvanceRequestDto;
import fit.iuh.se.paymentservice.dto.WalletDepositQrDto;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.dto.event.OrderReturnedEvent;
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
    private final CodSettlementService codSettlementService;
    private final DriverEscrowLedger driverEscrowLedger;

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

    /**
     * {@code holdKey} (chuyến + đơn, do order-service/dispatcher tạo) chặn giữ
     * hai lần khi event nhận chuyến bị gửi lại; null = không kiểm trùng (lời
     * gọi cũ). Ghi vào sổ ký quỹ theo đơn, xem {@link DriverEscrowLedger}.
     */
    @Transactional
    public boolean holdDriverEscrow(String driverId, String orderId, String orderCode, BigDecimal amount, String holdKey) {
        driverEscrowLedger.hold(walletKeyResolver.canonical(driverId), orderId, orderCode, amount, holdKey);
        return true;
    }

    /** Giữ ký quỹ mọi đơn của một chuyến trong một giao dịch: đủ thì giữ hết, thiếu thì không giữ gì. */
    @Transactional
    public void holdDriverEscrowBatch(String driverId, List<DriverEscrowLedger.HoldRequest> holds) {
        driverEscrowLedger.holdBatch(walletKeyResolver.canonical(driverId), holds);
    }

    /** Huỷ đúng các lần giữ (theo holdKey) khi nhận chuyến/đơn ghép không thành công. */
    @Transactional
    public void releaseDriverEscrowHolds(String driverId, List<String> holdKeys) {
        driverEscrowLedger.releaseHolds(walletKeyResolver.canonical(driverId), holdKeys);
    }

    /**
     * Hoàn escrow về ví tài xế — chỉ trong phạm vi ký quỹ đã giữ cho ĐÚNG đơn
     * này (trước đây đọc hold_balance gộp nên đơn thiếu ký quỹ lấy nhầm tiền
     * của đơn khác / lệnh rút đang chờ). Không throw khi thiếu: hàm bị gọi từ
     * nhiều nơi có thể trùng nhau (huỷ đơn, tất toán giao hàng), gọi lại khi
     * đã hoàn hết là no-op; thiếu thật thì sổ ký quỹ ghi review.
     */
    @Transactional
    public void refundDriverEscrow(String driverId, String orderId, String orderCode, BigDecimal amount) {
        String driverUserId = walletKeyResolver.canonical(driverId);
        BigDecimal refunded = driverEscrowLedger.release(driverUserId, orderId, orderCode, amount);
        if (refunded.signum() <= 0) {
            return;
        }
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(getOrCreateWallet(driverUserId))
                .amount(refunded)
                .orderId(orderId)
                .referenceId(driverUserId)
                .transactionType(TransactionType.DRIVER_ESCROW_REFUND)
                .status(TransactionStatus.SUCCESS)
                .description("Hoàn ký quỹ tiền hàng đơn " + (orderCode != null ? orderCode : orderId))
                .build());
    }

    /**
     * Tất toán khi đơn giao thành công — 2 bước độc lập:
     * 1. Escrow (= declaredValue = tiền thu hộ với đơn COD, xem
     *    {@link CodSettlementService#settleCash}): đơn PREPAID luôn hoàn về ví tài xế
     *    (business đã trả trước lúc đặt đơn). Đơn COD thì chuyển sang ví
     *    doanh nghiệp thay vì hoàn — TRỪ KHI khách đã chọn chuyển khoản qua QR
     *    (xem {@link #generateDeliveryCollectionQr}, để lại bút toán đánh dấu
     *    "đang/đã thu qua QR"), lúc đó tài xế chưa hề cầm tiền mặt nên escrow
     *    vẫn phải hoàn về họ như bình thường.
     * 2. Phí ship — đơn PREPAID thì doanh nghiệp đã trả trước lúc đặt đơn (hold
     *    + settle bên order-service) nên chỉ cần cấn trừ trả tài xế; đơn COD thì
     *    tài xế thu tiền mặt phí ship này trực tiếp từ khách nhận hàng cùng lúc
     *    với declaredValue (xem app tài xế, màn hình giao hàng) nên doanh nghiệp
     *    KHÔNG bị trừ ví — tiền đã có sẵn trong tay tài xế, nên KHÔNG cộng cước
     *    vào ví mà trừ phần phí nền tảng khỏi ví
     *    ({@link CashflowAllocationService#settleCodCashFare}). Đơn PREPAID trả
     *    tài xế qua waterfall ({@link CashflowAllocationService#processTripGrossEarnings}:
     *    trừ phí nền tảng, cấn nợ vay ký quỹ...). Cả hai coi mỗi đơn là một
     *    "chuyến" (tripId = orderId) vì hệ thống chưa có khái niệm tổng thu nhập
     *    theo cả manifest.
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
                codSettlementService.settleCash(event);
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
            // PLATFORM_FEE_DEDUCTION là mốc tương ứng của đơn COD (xem nhánh isCod bên dưới).
            boolean alreadyPaid = transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(
                    orderId, driverWallet, List.of(TransactionType.NET_PAYOUT, TransactionType.MARGIN_LOAN_REPAYMENT,
                            TransactionType.PLATFORM_FEE_DEDUCTION));
            if (alreadyPaid) {
                log.info("Đơn {} đã cấn trừ trả tài xế {} trước đó, bỏ qua xử lý lại.", orderId, event.getDriverId());
            } else {
                BigDecimal feeRate = resolvePlatformFeeRate(event.getPlatformFeeRate());
                // Doanh nghiệp được giảm cước theo hạng: tài xế vẫn được trả trên
                // cước gốc (nền tảng chịu ưu đãi), không vượt số thực trả.
                BigDecimal base = event.getBaseShippingFee();
                boolean discounted = base != null && base.compareTo(shippingFee) > 0;
                // Đơn COD khai giá 0 có thể đã thu phí ship qua QR về tài khoản
                // công ty: tài xế không cầm đồng nào nên trả cước như PREPAID.
                boolean feePaidByQr = isCod
                        && (declaredValue == null || declaredValue.signum() <= 0)
                        && codSettlementService.settleShippingFeeOnDelivery(orderId, event.getDriverId());
                if (isCod && !feePaidByQr) {
                    // Đơn COD: tài xế đã thu tiền mặt TOÀN BỘ phí ship từ khách và
                    // doanh nghiệp không bị trừ ví, nên không cộng cước vào ví nữa
                    // (trước đây cộng NET_PAYOUT -> tài xế nhận 2 lần, nền tảng trả
                    // khoản chưa từng thu). Thay vào đó trừ phần của nền tảng.
                    cashflowAllocationService.settleCodCashFare(event.getDriverId(), orderId, event.getOrderCode(),
                            discounted ? base : shippingFee,
                            feeRate != null ? feeRate : DEFAULT_PLATFORM_FEE_RATE,
                            shippingFee);
                } else if (discounted) {
                    cashflowAllocationService.processTripGrossEarnings(event.getDriverId(), orderId, event.getOrderCode(),
                            base, feeRate != null ? feeRate : DEFAULT_PLATFORM_FEE_RATE, shippingFee);
                } else if (feeRate != null) {
                    cashflowAllocationService.processTripGrossEarnings(
                            event.getDriverId(), orderId, event.getOrderCode(), shippingFee, feeRate);
                } else {
                    cashflowAllocationService.processTripGrossEarnings(event.getDriverId(), orderId, event.getOrderCode(), shippingFee);
                }
            }
        }
    }

    /**
     * Tất toán khi giao thất bại (không có người nhận) và hàng đã hoàn về điểm
     * lấy — 3 bước, đều idempotent theo (orderId, tài xế):
     * 1. Nhả ký quỹ tiền hàng về tài xế: hàng đã trả lại nguyên vẹn, tài xế
     *    không thu đồng nào (COD đi qua {@link CodSettlementService#cancelForReturn}).
     * 2. Thu của doanh nghiệp phí hoàn; đơn COD thu thêm phần cước vì người
     *    nhận chưa trả (đơn PREPAID cước đã được SETTLE từ tiền giữ bên
     *    order-service). Được phép làm ví âm — nền tảng tạm ứng cho tài xế,
     *    doanh nghiệp bị chặn tạo đơn mới tới khi nạp đủ (xem
     *    {@link #getBusinessBalance}).
     * 3. Trả tài xế cước + phí hoàn qua waterfall như giao thành công PREPAID —
     *    kể cả đơn COD, vì tài xế không cầm tiền mặt nào.
     */
    @Transactional
    public void settleOrderReturn(OrderReturnedEvent event) {
        if (event == null || event.getOrderId() == null || event.getDriverId() == null) {
            log.warn("OrderReturnedEvent thiếu dữ liệu, bỏ qua tất toán: {}", event);
            return;
        }
        String orderId = event.getOrderId();
        String orderRef = event.getOrderCode() != null ? event.getOrderCode() : orderId;
        boolean isCod = "COD".equalsIgnoreCase(event.getPaymentMethod());
        BigDecimal shippingFee = nonNegative(event.getShippingFee());
        BigDecimal returnFee = nonNegative(event.getReturnFee());

        BigDecimal declaredValue = event.getDeclaredValue();
        if (declaredValue != null && declaredValue.signum() > 0) {
            if (isCod) {
                codSettlementService.cancelForReturn(event);
            } else {
                refundDriverEscrow(event.getDriverId(), orderId, event.getOrderCode(), declaredValue);
            }
        }

        // Người nhận đã trả phí ship qua QR rồi mới giao thất bại: cước đã có,
        // không thu thêm của doanh nghiệp.
        boolean feePaidByQr = isCod
                && (declaredValue == null || declaredValue.signum() <= 0)
                && codSettlementService.settleShippingFeeOnReturn(orderId, event.getDriverId());
        if (event.getBusinessUserId() != null) {
            if (isCod && !feePaidByQr) {
                chargeBusiness(event.getBusinessUserId(), event.getDriverId(), orderId, shippingFee,
                        TransactionType.SHIPPING_FEE_CHARGE, "Thu cước đơn " + orderRef + " (giao không thành công)");
            }
            chargeBusiness(event.getBusinessUserId(), event.getDriverId(), orderId, returnFee,
                    TransactionType.RETURN_FEE_CHARGE, "Phí hoàn hàng đơn " + orderRef);
        } else {
            log.error("Đơn {} hoàn hàng nhưng thiếu businessUserId — chưa thu được cước/phí hoàn, cần đối soát tay.", orderId);
        }

        BigDecimal paidFare = shippingFee.add(returnFee);
        if (paidFare.signum() <= 0) {
            return;
        }
        Wallet driverWallet = getOrCreateWallet(event.getDriverId());
        boolean alreadyPaid = transactionRepository.existsByOrderIdAndWalletAndTransactionTypeIn(
                orderId, driverWallet, List.of(TransactionType.NET_PAYOUT, TransactionType.MARGIN_LOAN_REPAYMENT,
                        TransactionType.PLATFORM_FEE_DEDUCTION));
        if (alreadyPaid) {
            log.info("Đơn {} đã trả tài xế {} trước đó, bỏ qua xử lý lại.", orderId, event.getDriverId());
            return;
        }
        BigDecimal base = event.getBaseShippingFee();
        BigDecimal grossFare = (base != null && base.compareTo(shippingFee) > 0 ? base : shippingFee).add(returnFee);
        BigDecimal feeRate = resolvePlatformFeeRate(event.getPlatformFeeRate());
        // Phía tài xế, đơn hoàn COD và PREPAID có cùng bộ bút toán (giữ/hoàn ký quỹ +
        // NET_PAYOUT) — ghi rõ "hoàn hàng" để app không đoán nhầm phương thức thanh toán.
        cashflowAllocationService.processTripGrossEarnings(event.getDriverId(), orderId, orderRef + " (hoàn hàng)",
                grossFare, feeRate != null ? feeRate : DEFAULT_PLATFORM_FEE_RATE, paidFare);
    }

    /** Trừ ví doanh nghiệp, cho phép xuống âm. Khoá trùng theo (orderId, tài xế, loại bút toán). */
    private void chargeBusiness(String businessUserId, String driverId, String orderId, BigDecimal amount,
                                TransactionType type, String description) {
        if (amount.signum() <= 0) {
            return;
        }
        if (transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(orderId, driverId, type).isPresent()) {
            log.info("Đơn {} đã thu {} của doanh nghiệp (tài xế {}), bỏ qua.", orderId, type, driverId);
            return;
        }
        Wallet wallet = getOrCreateWallet(businessUserId);
        BigDecimal before = wallet.getBalance();
        wallet.setBalance(before.subtract(amount));
        walletRepository.save(wallet);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .orderId(orderId)
                .referenceId(driverId)
                .referenceType("ORDER_RETURN")
                .transactionType(type)
                .status(TransactionStatus.SUCCESS)
                .balanceBefore(before)
                .balanceAfter(wallet.getBalance())
                .description(description)
                .build());
        if (wallet.getBalance().signum() < 0) {
            log.warn("Ví doanh nghiệp {} âm {} sau khi thu {} đơn {} — chặn tạo đơn mới tới khi nạp đủ.",
                    businessUserId, wallet.getBalance(), type, orderId);
        }
    }

    private static BigDecimal nonNegative(BigDecimal value) {
        return value != null && value.signum() > 0 ? value : BigDecimal.ZERO;
    }

    /** Số dư khả dụng của doanh nghiệp — âm nghĩa là đang nợ phí (cước/phí hoàn), order-service chặn tạo đơn. */
    @Transactional
    public BigDecimal getBusinessBalance(String userId) {
        return getOrCreateWallet(userId).getBalance();
    }

    /** Khớp CashflowAllocationService.DEFAULT_PLATFORM_FEE_RATE — dùng khi event có cước gốc nhưng thiếu rate. */
    private static final BigDecimal DEFAULT_PLATFORM_FEE_RATE = new BigDecimal("0.10");

    /** Trần phí nền tảng chấp nhận từ event — chặn một giá trị lỗi lấy mất gần hết tiền tài xế. */
    private static final BigDecimal MAX_PLATFORM_FEE_RATE = new BigDecimal("0.5");

    /**
     * Phí nền tảng theo hạng tài xế do order-service gửi kèm; null (event cũ,
     * hoặc giá trị ngoài (0, 0.5]) nghĩa là dùng mức mặc định.
     */
    static BigDecimal resolvePlatformFeeRate(BigDecimal rate) {
        if (rate == null || rate.signum() <= 0 || rate.compareTo(MAX_PLATFORM_FEE_RATE) > 0) {
            return null;
        }
        return rate;
    }

    /**
     * Mã VietQR để khách nhận hàng chuyển khoản tiền hàng thay vì trả tiền mặt
     * (đơn COD khai giá 0: chuyển khoản phí ship).
     * Ghi ngay một bút toán PENDING gắn {@code orderId} để {@link #settleOrderDelivery}
     * biết mà nhường việc thu tiền cho webhook, kể cả khi event giao hàng tới
     * trước lúc khách thật sự chuyển khoản.
     */
    @Transactional
    public DeliveryCollectionQrDto generateDeliveryCollectionQr(CodCollectionContractDto contract) {
        // The order-service contract is the only source of truth. The driver app's
        // stop carries the shipment-unit code (ORD-...-P001), not the parent order
        // code, so client-supplied order code / owner / amount are never compared.
        CodSettlementService.QrIntent intent = codSettlementService.prepareQr(contract);
        String content = "VEC GIAO " + intent.getCollectionCode();
        BigDecimal amount = contract.collectionAmount();
        return DeliveryCollectionQrDto.builder()
                .orderId(contract.getOrderId())
                .orderCode(contract.getOrderCode())
                .amount(amount)
                .bankName(companyBankName)
                .accountNumber(companyAccountNo)
                .accountHolder(companyAccountName)
                .transferContent(content)
                .qrImageUrl(buildVietQrUrl(amount, content))
                .expiresAt(intent.getExpiresAt())
                .build();
    }

    /**
     * App tài xế poll endpoint này sau khi đưa QR cho khách, để biết webhook
     * Sepay đã khớp và ghi có cho doanh nghiệp thật hay chưa — tránh cho hoàn
     * tất giao hàng ngay khi tài xế mới chỉ BẤM chọn "khách chuyển khoản".
     */
    public DeliveryCollectionStatusDto getDeliveryCollectionStatus(String orderId, String driverUserId) {
        return codSettlementService.status(orderId, driverUserId);
    }

    /** Webhook Sepay gọi vào khi khách quét mã "VEC GIAO {orderCode}" chuyển khoản. */
    @Transactional
    public void processDeliveryCollectionPayment(String orderCode, BigDecimal amount, String referenceCode) {
        log.info("Processing delivery collection payment for collection code {} amount {}", orderCode, amount);
        codSettlementService.settleQr(orderCode, amount, referenceCode);
    }
}
