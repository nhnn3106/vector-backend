package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.request.PricingLocationRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.entities.PricingQuote;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.repositories.PricingQuoteRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class QuotedPriceServiceTest {
    private static final Instant T0 = Instant.parse("2026-09-29T00:00:00Z"); // 07:00 giờ VN

    private final UUID customerId = UUID.randomUUID();
    private final Map<UUID, PricingQuote> store = new HashMap<>();
    private final AtomicReference<BigDecimal> nextFee = new AtomicReference<>(new BigDecimal("26000"));
    private PricingQuoteService pricing;
    private QuotedPriceService service;

    @BeforeEach
    void setUp() {
        pricing = mock(PricingQuoteService.class);
        when(pricing.getQuote(any())).thenAnswer(invocation -> PricingQuoteResponse.builder()
                .shippingFee(nextFee.get())
                .surgeMultiplier(BigDecimal.ONE)
                .surgeFee(BigDecimal.ZERO)
                .rainFee(new BigDecimal("3000"))
                .rainMmPerHour(4.0)
                .build());
        PricingQuoteRepository repository = mock(PricingQuoteRepository.class);
        when(repository.save(any())).thenAnswer(invocation -> {
            PricingQuote quote = invocation.getArgument(0);
            quote.setId(UUID.randomUUID());
            store.put(quote.getId(), quote);
            return quote;
        });
        when(repository.findById(any())).thenAnswer(invocation -> Optional.ofNullable(store.get(invocation.<UUID>getArgument(0))));
        service = new QuotedPriceService(pricing, repository, 10);
        service.setClock(Clock.fixed(T0, ZoneOffset.UTC));
    }

    private static PricingQuoteRequest request(double dropoffLat, ServiceType serviceType) {
        return PricingQuoteRequest.builder()
                .pickup(PricingLocationRequest.builder().latitude(10.77).longitude(106.70).build())
                .dropoff(PricingLocationRequest.builder().latitude(dropoffLat).longitude(106.66).build())
                .serviceType(serviceType)
                .build();
    }

    @Test
    void anOrderInsideTheWindowKeepsTheQuotedPriceEvenIfTheLivePriceRose() {
        PricingQuoteResponse quoted = service.quote(request(10.80, ServiceType.STANDARD), customerId);
        assertEquals(T0.plusSeconds(600), quoted.getQuoteExpiresAt());

        // 1 phút sau: cao điểm / thiếu xe đẩy giá sống lên 39.000.
        nextFee.set(new BigDecimal("39000"));
        service.setClock(Clock.fixed(T0.plusSeconds(60), ZoneOffset.UTC));

        PricingQuoteResponse forOrder = service.forOrder(quoted.getQuoteId(), customerId, request(10.80, ServiceType.STANDARD));

        assertEquals(0, new BigDecimal("26000").compareTo(forOrder.getShippingFee()));
        assertEquals(quoted.getQuoteId(), forOrder.getQuoteId());
        // Phụ phí mưa lúc báo giá được giữ nguyên cùng giá, kể cả khi đã tạnh.
        assertEquals(0, new BigDecimal("3000").compareTo(forOrder.getRainFee()));
        assertEquals(4.0, forOrder.getRainMmPerHour());
        verify(pricing, times(1)).getQuote(any());
    }

    @Test
    void anExpiredQuoteIsRejectedInsteadOfSilentlyRepriced() {
        PricingQuoteResponse quoted = service.quote(request(10.80, ServiceType.STANDARD), customerId);
        service.setClock(Clock.fixed(T0.plusSeconds(600), ZoneOffset.UTC));

        ConflictException error = assertThrows(ConflictException.class,
                () -> service.forOrder(quoted.getQuoteId(), customerId, request(10.80, ServiceType.STANDARD)));
        assertTrue(error.getMessage().contains("07:10"), error.getMessage());
    }

    @Test
    void aQuoteCannotBeReusedForAnotherAddressServiceOrAccount() {
        PricingQuoteResponse quoted = service.quote(request(10.80, ServiceType.STANDARD), customerId);
        UUID id = quoted.getQuoteId();

        assertThrows(ConflictException.class,
                () -> service.forOrder(id, customerId, request(10.90, ServiceType.STANDARD)));
        assertThrows(ConflictException.class,
                () -> service.forOrder(id, customerId, request(10.80, ServiceType.EXPRESS)));
        assertThrows(ForbiddenException.class,
                () -> service.forOrder(id, UUID.randomUUID(), request(10.80, ServiceType.STANDARD)));
    }

    @Test
    void withoutAQuoteIdTheOrderIsPricedFreshAndStillRecorded() {
        nextFee.set(new BigDecimal("39000"));

        PricingQuoteResponse forOrder = service.forOrder(null, customerId, request(10.80, ServiceType.STANDARD));

        assertEquals(0, new BigDecimal("39000").compareTo(forOrder.getShippingFee()));
        assertNotNull(forOrder.getQuoteId());
        assertTrue(store.containsKey(forOrder.getQuoteId()));
    }
}
