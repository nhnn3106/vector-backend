package fit.iuh.se.orderservice.controller;

import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.service.BusinessStatementService;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

/** Bảng kê chỉ của chính doanh nghiệp gọi; xem của doanh nghiệp khác chỉ dành cho quản trị/nội bộ. */
class BusinessStatementControllerAccessTest {

    private final BusinessStatementService service = mock(BusinessStatementService.class);
    private final BusinessStatementController controller = new BusinessStatementController(service);

    private static Authentication as(UUID userId, String role) {
        return new UsernamePasswordAuthenticationToken(userId.toString(), null,
                List.of(new SimpleGrantedAuthority(role)));
    }

    @Test
    void myStatementIsAlwaysScopedToTheJwtSubject() {
        UUID caller = UUID.randomUUID();
        controller.myStatement(null, null, as(caller, "ROLE_BUSINESS"));
        verify(service).build(caller, null, null);
    }

    @Test
    void businessAndDispatcherCannotReadAnotherBusinessStatement() {
        UUID victim = UUID.randomUUID();
        assertThrows(ForbiddenException.class,
                () -> controller.statementOf(victim, null, null, as(UUID.randomUUID(), "ROLE_BUSINESS")));
        assertThrows(ForbiddenException.class,
                () -> controller.statementOf(victim, null, null, as(UUID.randomUUID(), "ROLE_DISPATCHER")));
        verify(service, never()).build(any(), any(), any());
    }

    @Test
    void superAdminCanReadAnyBusinessStatement() {
        UUID business = UUID.randomUUID();
        controller.statementOf(business, null, null, as(UUID.randomUUID(), "ROLE_SUPER_ADMIN"));
        verify(service).build(business, null, null);
    }

    @Test
    void anonymousCallerIsRejected() {
        assertThrows(ForbiddenException.class, () -> controller.myStatement(null, null, null));
        verify(service, never()).build(any(), isNull(), isNull());
    }
}
