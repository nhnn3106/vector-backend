package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;

public interface PricingQuoteService {
    PricingQuoteResponse getQuote(PricingQuoteRequest request);
}
