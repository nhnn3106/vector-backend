package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.dto.response.OrderResponse;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.repositories.OrderCreateOperationRepository;
import fit.iuh.se.orderservice.repositories.PrepaidHoldIntentRepository;
import fit.iuh.se.orderservice.service.impl.OrderServiceImpl;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class OrderCreationService {
    private final OrderCreateOperationRepository operations;
    private final PrepaidHoldIntentRepository intents;
    private final OrderServiceImpl orders;
    private final OrderCreationState state;
    private final PrepaidHoldReconciler reconciler;
    private final OrderCreationJson json;

    public record Result(int httpStatus, String body) { }

    public Result create(UUID key, UUID owner, CreateOrderRequest request, String authorization) {
        if (owner == null || !owner.equals(request.getCustomerId())) {
            throw new ForbiddenException("Authenticated owner must match customerId");
        }
        request.setPaymentMethod(request.getPaymentMethod().trim().toUpperCase(Locale.ROOT));
        if (!"PREPAID".equals(request.getPaymentMethod()) && !"COD".equals(request.getPaymentMethod())) {
            throw new BadRequestException("Payment method must be PREPAID or COD");
        }
        String fingerprint = fingerprint(owner, request);
        if (operations.findById(key).isPresent()) return state.result(key, owner, fingerprint);
        Order prepared = orders.prepareOrder(request, authorization);
        try {
            state.initialize(key, owner, fingerprint, prepared);
        } catch (DataIntegrityViolationException collision) {
            if (operations.findById(key).isEmpty()) throw collision;
            return state.result(key, owner, fingerprint);
        }
        intents.findByCreateIdempotencyKey(key).ifPresent(intent -> reconciler.attempt(intent.getOperationId()));
        return state.result(key, owner, fingerprint);
    }

    public OrderResponse createLegacy(CreateOrderRequest request, String authorization, UUID owner) {
        Result result = create(UUID.randomUUID(), owner, request, authorization);
        // Kept for existing in-process callers; HTTP uses the full status/body result.
        try {
            var tree = new com.fasterxml.jackson.databind.ObjectMapper().readTree(result.body());
            if (result.httpStatus() >= 400) throw new BadRequestException(tree.path("message").asText());
            return json.read(tree.get("data"), OrderResponse.class);
        } catch (com.fasterxml.jackson.core.JsonProcessingException exception) {
            throw new IllegalStateException(exception);
        }
    }

    String fingerprint(UUID owner, CreateOrderRequest request) {
        var canonical = (com.fasterxml.jackson.databind.node.ObjectNode) json.tree(request);
        canonical.remove("shippingFee"); // Client quote is never authoritative.
        canonical.put("serviceType", request.getServiceType() == null ? "STANDARD" : request.getServiceType().name());
        canonical.put("priorityType", request.getPriorityType() == null ? "NORMAL" : request.getPriorityType().name());
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest((owner + "\n" + canonical).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }
}
