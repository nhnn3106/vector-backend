package fit.iuh.se.orderservice.service;

import java.util.UUID;

/** Resolves the immutable IAM owner of an enterprise before a business order is persisted. */
public interface EnterpriseOwnershipResolver {
    UUID resolveOwnerUserId(UUID enterpriseId, String authorizationHeader);
}
