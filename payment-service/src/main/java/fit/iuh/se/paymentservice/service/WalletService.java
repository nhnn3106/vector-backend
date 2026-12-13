package fit.iuh.se.paymentservice.service;

import tools.jackson.databind.ObjectMapper;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionQrDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionSessionDto;
import fit.iuh.se.paymentservice.dto.DeliveryCollectionStatusDto;
import fit.iuh.se.paymentservice.dto.CodCollectionContractDto;
import fit.iuh.se.paymentservice.dto.WalletDepositQrDto;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.dto.event.OrderReturnedEvent;
import fit.iuh.se.paymentservice.entity.DriverAdvanceT0;
import fit.iuh.se.paymentservice.entity.PaymentTransaction;
import fit.iuh.se.paymentservice.entity.PlatformRevenueKind;
import fit.iuh.se.paymentservice.entity.TransactionStatus;
import fit.iuh.se.paymentservice.entity.TransactionType;
import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.DriverAdvanceT0Repository;
import fit.iuh.se.paymentservice.repository.PaymentTransactionRepository;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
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
    private final StringRedisTemplate stringRedisTemplate;
    private final WalletKeyResolver walletKeyResolver;
    private final ObjectMapper objectMapper;
    private final CashflowAllocationService cashflowAllocationService;
    private final CodSettlementService codSettlementService;
    private final DriverEscrowLedger driverEscrowLedger;
    private final PlatformRevenueLedger platformRevenueLedger;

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
     * Số dư khả dụng của nhiều tài xế một lượt, theo đúng id phía gọi đưa vào
     * — dispatcher dùng để không chào chuyến cho người không đủ tiền ký quỹ.
     * Tra thẳng theo id IAM trước (khoá ví chuẩn, không tốn lời gọi Fleet);
     * chỉ id lạ mới đi qua WalletKeyResolver. Chưa có ví = 0; không tạo ví mới.
     */
    public Map<String, BigDecimal> getAvailableBalances(List<String> rawIds) {
        // Một query cho mọi id thô; chỉ id trượt mới đi đường canonical() như cũ.
        java.util.Set<String> wanted = new java.util.LinkedHashSet<>();
        for (String rawId : rawIds) {
            if (rawId != null && !rawId.isBlank()) {
                wanted.add(rawId);
            }
        }
        Map<String, Wallet> direct = new java.util.HashMap<>();
        if (!wanted.isEmpty()) {
            for (Wallet wallet : walletRepository.findByUserIdIn(wanted)) {
                direct.put(wallet.getUserId(), wallet);
            }
        }
        Map<String, BigDecimal> balances = new LinkedHashMap<>();
        for (String rawId : wanted) {
            Wallet found = direct.get(rawId);
            BigDecimal balance = (found != null
                    ? Optional.of(found)
                    : walletRepository.findByUserId(walletKeyResolver.canonical(rawId)))
                    .map(Wallet::getBalance)
                    .orElse(BigDecimal.ZERO);
            balances.put(rawId, balance);
        }
        return balances;
    }

    public List<DriverAdvanceT0> getAdvancesByDriverId(String driverId) {
        return driverAdvanceT0Repository.findByDriverIdOrderByDisbursedAtDesc(
                walletKeyResolver.canonical(driverId));
    }

    public List<PaymentTransaction> getTransactionsByUserId(String userId) {
        Wallet wallet = getOrCreateWallet(userId);
        // C3 fencing entries carry no money; retain them in the ledger, not driver transaction history.
        return PrepaidHoldStates.annotate(transactionRepository.findByWalletIdOrderByCreatedAtDesc(wallet.getId()).stream()
                .filter(tx -> !"ESCROW_ACCEPTANCE_OPERATION".equals(tx.getReferenceType())).toList());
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
        String walletUserId = walletKeyResolver.canonical(userId);
        walletRepository.insertIfAbsent(walletUserId);
        // Khoá ví: hai lời hoàn cùng một đơn (huỷ đơn + event huỷ từ dispatcher) chạy
        // song song thì lời sau phải thấy dòng hoàn của lời trước.
        Wallet wallet = walletRepository.findByUserIdWithLock(walletUserId)
                .orElseThrow(() -> new IllegalStateException("Wallet could not be locked: " + walletUserId));

        // hold_balance là tổng gộp của mọi đơn: trước đây một đơn bị hoàn hai lần
        // vẫn qua được kiểm tra dưới, lấy mất tiền giữ của đơn khác (đơn đó huỷ
        // xong không hoàn được và kẹt HELD). Giới hạn theo phần còn giữ của ĐÚNG đơn.
        boolean isRefund = "REFUND".equalsIgnoreCase(action);
        if (orderId != null) {
            // Mỗi đơn chỉ tất toán một lần và hoàn một lần qua đây (order-service gọi
            // SETTLE phần đã chở, REFUND phần kiện huỷ trước khi lên xe). Lời gọi lặp
            // lại — job đối soát của order-service chạy lại sau khi lời trước hỏng giữa
            // chừng hoặc mất phản hồi (kiểm thử tải 25/11/2026) — thì bỏ qua, không ghi lần hai.
            TransactionType releaseType = isRefund ? TransactionType.REFUND : TransactionType.PAYMENT;
            if (transactionRepository.existsByOrderIdAndWalletAndTransactionTypeAndStatus(
                    orderId, wallet, releaseType, TransactionStatus.SUCCESS)) {
                log.info("Bỏ qua {} {} đơn {}: đã {} trước đó.", action, amount,
                        orderCode != null ? orderCode : orderId, isRefund ? "hoàn" : "tất toán");
                return false;
            }
            BigDecimal held = transactionRepository.sumPrepaidHeld(wallet.getId(), orderId);
            if (held.signum() > 0) {
                BigDecimal open = held.subtract(transactionRepository.sumPrepaidReleased(wallet.getId(), orderId));
                if (open.signum() <= 0) {
                    log.warn("Bỏ qua {} {} đơn {}: tiền giữ của đơn đã được tất toán/hoàn hết.",
                            action, amount, orderCode != null ? orderCode : orderId);
                    return false;
                }
                if (amount.compareTo(open) > 0) {
                    throw new IllegalStateException("Amount exceeds the remaining hold of order "
                            + (orderCode != null ? orderCode : orderId) + ": " + open);
                }
            }
        }

        if (wallet.getHoldBalance().compareTo(amount) < 0) {
            throw new IllegalStateException("Insufficient hold balance.");
        }

        wallet.setHoldBalance(wallet.getHoldBalance().subtract(amount));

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

    public DriverEscrowLedger.BatchReceipt holdDriverEscrowBatch(String driverId, String operationId,
                                                                List<DriverEscrowLedger.HoldRequest> holds) {
        String canonical = walletKeyResolver.canonical(driverId);
        if (operationId == null) {
            driverEscrowLedger.holdBatch(canonical, holds);
            return new DriverEscrowLedger.BatchReceipt(null, List.of());
        }
        return driverEscrowLedger.holdBatch(canonical, operationId, holds);
    }

    public void releaseDriverEscrowHolds(String driverId, String operationId,
                                        List<DriverEscrowLedger.ReleaseRequest> holds) {
        driverEscrowLedger.releaseHolds(walletKeyResolver.canonical(driverId), operationId, holds);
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
        // Tiền hàng tài xế đã thu của người nhận (kiện chưa "Đã thanh toán"), áp
        // cho cả COD lẫn PREPAID — paymentMethod chỉ còn quyết định ai trả ship.
        BigDecimal codValue = event.effectiveCodValue();
        if (declaredValue != null && declaredValue.compareTo(BigDecimal.ZERO) > 0) {
            if (codValue.signum() > 0) {
                // Phần đã thu: chuyển ký quỹ sang doanh nghiệp (hoặc đã đi QR).
                codSettlementService.settleCash(event);
            }
            // Phần kiện người nhận đã thanh toán trước: ký quỹ hoàn về tài xế.
            BigDecimal paidPart = declaredValue.subtract(codValue);
            if (paidPart.signum() > 0) {
                refundDriverEscrow(event.getDriverId(), orderId, event.getOrderCode(), paidPart);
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
                // Đơn COD bàn giao giữa đường (tai nạn): tài xế này chỉ chở một
                // đoạn, người chở tới cuối đã thu tiền mặt cả cước ở điểm giao.
                String collector = event.getFareCollectorDriverId();
                boolean handedOff = isCod && collector != null && !collector.equals(event.getDriverId());
                boolean feePaidByQr;
                if (handedOff) {
                    // Cước trả qua QR thì đã về tài khoản công ty, không ai cầm
                    // tiền mặt; không thì lấy phần của tài xế này từ ví người thu.
                    feePaidByQr = codSettlementService.settleShippingFeeOnDelivery(orderId, collector);
                    if (!feePaidByQr) {
                        transferHandoffFare(collector, event.getDriverId(), orderId, event.getOrderCode(), shippingFee);
                    }
                } else {
                    // Đơn COD không có tiền hàng phải thu (mọi kiện đã thanh toán / đơn
                    // cũ khai giá 0) có thể đã thu phí ship qua QR về tài khoản công
                    // ty: tài xế không cầm đồng nào nên trả cước như PREPAID.
                    feePaidByQr = isCod
                            && codValue.signum() <= 0
                            && codSettlementService.settleShippingFeeOnDelivery(orderId, event.getDriverId());
                }
                CashflowAllocationService.TripFareSplit split;
                if (isCod && !feePaidByQr && !handedOff) {
                    // Đơn COD: tài xế đã thu tiền mặt TOÀN BỘ phí ship từ khách và
                    // doanh nghiệp không bị trừ ví, nên không cộng cước vào ví nữa
                    // (trước đây cộng NET_PAYOUT -> tài xế nhận 2 lần, nền tảng trả
                    // khoản chưa từng thu). Thay vào đó trừ phần của nền tảng.
                    split = cashflowAllocationService.settleCodCashFare(event.getDriverId(), orderId, event.getOrderCode(),
                            discounted ? base : shippingFee,
                            feeRate != null ? feeRate : DEFAULT_PLATFORM_FEE_RATE,
                            shippingFee);
                } else if (discounted) {
                    split = cashflowAllocationService.processTripGrossEarnings(event.getDriverId(), orderId, event.getOrderCode(),
                            base, feeRate != null ? feeRate : DEFAULT_PLATFORM_FEE_RATE, shippingFee);
                } else if (feeRate != null) {
                    split = cashflowAllocationService.processTripGrossEarnings(
                            event.getDriverId(), orderId, event.getOrderCode(), shippingFee, feeRate);
                } else {
                    split = cashflowAllocationService.processTripGrossEarnings(event.getDriverId(), orderId, event.getOrderCode(), shippingFee);
                }
                if (split != null) {
                    platformRevenueLedger.recordTrip(PlatformRevenueKind.TRIP_FEE,
                            new PlatformRevenueLedger.TripContext(orderId, event.getOrderCode(), driverWallet.getUserId(),
                                    event.getBusinessUserId(), event.getPaymentMethod(), event.getServiceType()),
                            split, Instant.now());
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
        BigDecimal codValue = event.effectiveCodValue();
        if (declaredValue != null && declaredValue.signum() > 0) {
            if (codValue.signum() > 0) {
                // Có phần thu hộ đang mở (tiền hàng chưa "Đã thanh toán"): đóng nó và
                // nhả toàn bộ ký quỹ — hàng hoàn nguyên, tài xế không thu đồng nào.
                codSettlementService.cancelForReturn(event);
            } else {
                refundDriverEscrow(event.getDriverId(), orderId, event.getOrderCode(), declaredValue);
            }
        }

        // Người nhận đã trả phí ship qua QR rồi mới giao thất bại: cước đã có,
        // không thu thêm của doanh nghiệp.
        boolean feePaidByQr = isCod
                && codValue.signum() <= 0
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
        CashflowAllocationService.TripFareSplit split = cashflowAllocationService.processTripGrossEarnings(
                event.getDriverId(), orderId, orderRef + " (hoàn hàng)",
                grossFare, feeRate != null ? feeRate : DEFAULT_PLATFORM_FEE_RATE, paidFare);
        if (split != null) {
            platformRevenueLedger.recordTrip(PlatformRevenueKind.RETURN_TRIP_FEE,
                    new PlatformRevenueLedger.TripContext(orderId, event.getOrderCode(), driverWallet.getUserId(),
                            event.getBusinessUserId(), event.getPaymentMethod(), event.getServiceType()),
                    split, Instant.now());
        }
    }

    /** Trừ ví doanh nghiệp, cho phép xuống âm. Khoá trùng theo (orderId, tài xế, loại bút toán). */
    /**
     * Chuyển phần cước của tài xế đã bàn giao kiện ({@code toDriverId}) ra khỏi
     * ví người đã thu tiền mặt cước ở điểm giao ({@code collectorDriverId}). Tài
     * xế bàn giao sau đó được trả phần này qua waterfall như đơn PREPAID. Được
     * phép làm ví người thu xuống âm — họ đang cầm số tiền mặt đó.
     */
    private void transferHandoffFare(String collectorDriverId, String toDriverId, String orderId, String orderCode,
                                     BigDecimal amount) {
        if (amount == null || amount.signum() <= 0) {
            return;
        }
        if (transactionRepository.findFirstByOrderIdAndReferenceIdAndTransactionType(
                orderId, toDriverId, TransactionType.HANDOFF_FARE_TRANSFER).isPresent()) {
            log.info("Đơn {} đã chuyển phần cước bàn giao cho tài xế {}, bỏ qua.", orderId, toDriverId);
            return;
        }
        String orderRef = orderCode != null ? orderCode : orderId;
        Wallet wallet = getOrCreateWallet(collectorDriverId);
        BigDecimal before = wallet.getBalance();
        wallet.setBalance(before.subtract(amount));
        walletRepository.save(wallet);
        transactionRepository.save(PaymentTransaction.builder()
                .wallet(wallet)
                .amount(amount)
                .orderId(orderId)
                .referenceId(toDriverId)
                .referenceType("ORDER_HANDOFF")
                .transactionType(TransactionType.HANDOFF_FARE_TRANSFER)
                .status(TransactionStatus.SUCCESS)
                .balanceBefore(before)
                .balanceAfter(wallet.getBalance())
                .description("Chuyển phần cước đơn " + orderRef + " cho tài xế chở đoạn trước khi bàn giao")
                .build());
    }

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
