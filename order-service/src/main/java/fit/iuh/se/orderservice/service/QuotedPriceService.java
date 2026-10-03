package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import fit.iuh.se.orderservice.dto.request.PricingLocationRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.entities.PricingQuote;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.repositories.PricingQuoteRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.UUID;

/**
 * Giữ giá đã báo cho doanh nghiệp trong một khoảng ngắn.
 *
 * <p>Giá có phụ phí giờ cao điểm và phụ phí cung – cầu, nên tính lại ở mỗi lần
 * gọi là ra số khác nhau. Trước đây tạo đơn luôn tính lại: báo giá lúc 6:59
 * rồi bấm đặt lúc 7:00 là bị trừ thêm 50% mà không hề thấy. Giờ mỗi báo giá
 * được lưu lại với hạn {@code pricing.quote-ttl-minutes}; tạo đơn kèm
 * {@code quoteId} còn hạn thì dùng đúng số đó.
 *
 * <p>Tạo đơn không kèm {@code quoteId} (script seed, simulator, client cũ) vẫn
 * chạy như trước — tính giá mới ngay lúc tạo — và vẫn lưu một báo giá để đơn
 * nào cũng tra lại được các yếu tố đã dùng khi tính giá.
 */
@Service
public class QuotedPriceService {
    private static final double COORDINATE_TOLERANCE = 1e-6;
    private static final DateTimeFormatter EXPIRY_FORMAT = DateTimeFormatter.ofPattern("HH:mm");
    private static final ZoneId VIETNAM = ZoneId.of("Asia/Ho_Chi_Minh");

    private final PricingQuoteService pricingQuoteService;
    private final PricingQuoteRepository quoteRepository;
    private final int ttlMinutes;
    private Clock clock = Clock.systemUTC();

    public QuotedPriceService(
            PricingQuoteService pricingQuoteService,
            PricingQuoteRepository quoteRepository,
            @Value("${pricing.quote-ttl-minutes:10}") int ttlMinutes) {
        this.pricingQuoteService = pricingQuoteService;
        this.quoteRepository = quoteRepository;
        this.ttlMinutes = Math.max(1, ttlMinutes);
    }

    /** Chỉ dùng trong test. */
    void setClock(Clock clock) {
        this.clock = clock;
    }

    /** Tính giá mới và lưu thành một báo giá giữ được {@code ttlMinutes} phút. Chưa trừ ưu đãi hạng. */
    public PricingQuoteResponse quote(PricingQuoteRequest request, UUID customerId) {
        PricingQuoteResponse fresh = pricingQuoteService.getQuote(request);
        LocalDateTime now = LocalDateTime.now(clock);
        PricingQuote saved = quoteRepository.save(PricingQuote.builder()
                .customerId(customerId)
                .pickupLat(request.getPickup().getLatitude())
                .pickupLng(request.getPickup().getLongitude())
                .dropoffLat(request.getDropoff().getLatitude())
                .dropoffLng(request.getDropoff().getLongitude())
                .serviceType(request.getServiceType())
                .shippingFee(fresh.getShippingFee())
                .distanceKm(fresh.getDistanceKm())
                .durationMinutes(fresh.getDurationMinutes())
                .baseFare(fresh.getBaseFare())
                .distanceFee(fresh.getDistanceFee())
                .serviceMultiplier(fresh.getServiceMultiplier())
                .surgeMultiplier(fresh.getSurgeMultiplier())
                .surgeFee(fresh.getSurgeFee())
                .peakTime(fresh.isPeakTime())
                .peakFee(fresh.getPeakFee())
                .demandFee(fresh.getDemandFee())
                .demandRatio(fresh.getDemandRatio())
                .demandSurchargeRate(fresh.getDemandSurchargeRate())
                .rainFee(fresh.getRainFee())
                .rainMmPerHour(fresh.getRainMmPerHour())
                .rainSurchargeRate(fresh.getRainSurchargeRate())
                .temperatureRequirement(fresh.getTemperatureRequirement())
                .fragileUnits(fresh.getFragileUnits())
                .cargoMultiplier(fresh.getCargoMultiplier())
                .cargoFee(fresh.getCargoFee())
                .fragileFee(fresh.getFragileFee())
                .createdAt(now)
                .expiresAt(now.plusMinutes(ttlMinutes))
                .build());
        fresh.setQuoteId(saved.getId());
        fresh.setQuoteExpiresAt(saved.getExpiresAt().toInstant(ZoneOffset.UTC));
        return fresh;
    }

    /**
     * Giá dùng để tạo đơn: báo giá {@code quoteId} nếu có (phải còn hạn, đúng
     * người xin báo giá, đúng địa chỉ và loại dịch vụ), không thì tính mới.
     */
    public PricingQuoteResponse forOrder(UUID quoteId, UUID customerId, PricingQuoteRequest request) {
        if (quoteId == null) {
            return quote(request, customerId);
        }
        PricingQuote stored = quoteRepository.findById(quoteId)
                .orElseThrow(() -> new BadRequestException("Không tìm thấy báo giá " + quoteId + "."));
        if (stored.getCustomerId() == null || !stored.getCustomerId().equals(customerId)) {
            throw new ForbiddenException("Báo giá này không thuộc về tài khoản đặt đơn.");
        }
        if (!LocalDateTime.now(clock).isBefore(stored.getExpiresAt())) {
            String expiredAt = stored.getExpiresAt().atOffset(ZoneOffset.UTC)
                    .atZoneSameInstant(VIETNAM).format(EXPIRY_FORMAT);
            throw new ConflictException("Báo giá đã hết hạn lúc " + expiredAt
                    + ". Vui lòng xem lại phí vận chuyển mới trước khi tạo đơn.");
        }
        if (stored.getServiceType() != request.getServiceType()
                || !sameLocation(stored.getPickupLat(), stored.getPickupLng(), request.getPickup())
                || !sameLocation(stored.getDropoffLat(), stored.getDropoffLng(), request.getDropoff())) {
            throw new ConflictException(
                    "Báo giá không khớp địa chỉ hoặc loại dịch vụ của đơn. Vui lòng xem lại phí vận chuyển.");
        }
        // Báo giá hàng thường rồi tạo đơn hàng đông lạnh / thêm kiện dễ vỡ là sai giá.
        TemperatureRequirement quotedTemperature = stored.getTemperatureRequirement() != null
                ? stored.getTemperatureRequirement() : TemperatureRequirement.AMBIENT;
        int quotedFragileUnits = stored.getFragileUnits() != null ? stored.getFragileUnits() : 0;
        if (quotedTemperature != CargoPricing.temperatureOf(request.getPackages())
                || quotedFragileUnits != CargoPricing.fragileUnitsOf(request.getPackages())) {
            throw new ConflictException(
                    "Báo giá không khớp loại hàng của đơn (nhiệt độ / số kiện dễ vỡ). Vui lòng xem lại phí vận chuyển.");
        }
        return toResponse(stored);
    }

    private static boolean sameLocation(Double lat, Double lng, PricingLocationRequest location) {
        return location != null && location.getLatitude() != null && location.getLongitude() != null
                && Math.abs(lat - location.getLatitude()) <= COORDINATE_TOLERANCE
                && Math.abs(lng - location.getLongitude()) <= COORDINATE_TOLERANCE;
    }

    private static PricingQuoteResponse toResponse(PricingQuote stored) {
        return PricingQuoteResponse.builder()
                .quoteId(stored.getId())
                .quoteExpiresAt(stored.getExpiresAt().toInstant(ZoneOffset.UTC))
                .shippingFee(stored.getShippingFee())
                .currency("VND")
                .distanceKm(stored.getDistanceKm())
                .durationMinutes(stored.getDurationMinutes())
                .baseFare(stored.getBaseFare())
                .distanceFee(stored.getDistanceFee())
                .serviceMultiplier(stored.getServiceMultiplier())
                .surgeMultiplier(stored.getSurgeMultiplier())
                .surgeFee(stored.getSurgeFee())
                .peakTime(stored.isPeakTime())
                .peakFee(stored.getPeakFee())
                .demandFee(stored.getDemandFee())
                .demandRatio(stored.getDemandRatio())
                .demandSurchargeRate(stored.getDemandSurchargeRate())
                .rainFee(stored.getRainFee())
                .rainMmPerHour(stored.getRainMmPerHour())
                .rainSurchargeRate(stored.getRainSurchargeRate())
                .temperatureRequirement(stored.getTemperatureRequirement() != null
                        ? stored.getTemperatureRequirement() : TemperatureRequirement.AMBIENT)
                .cargoMultiplier(stored.getCargoMultiplier() != null ? stored.getCargoMultiplier() : java.math.BigDecimal.ONE)
                .cargoFee(stored.getCargoFee() != null ? stored.getCargoFee() : java.math.BigDecimal.ZERO)
                .fragileUnits(stored.getFragileUnits() != null ? stored.getFragileUnits() : 0)
                .fragileFee(stored.getFragileFee() != null ? stored.getFragileFee() : java.math.BigDecimal.ZERO)
                .build();
    }
}
