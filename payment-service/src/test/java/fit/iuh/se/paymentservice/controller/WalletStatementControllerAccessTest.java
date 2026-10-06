package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.dto.WalletStatementRequest;
import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.WalletStatementService;
import org.junit.jupiter.api.Test;
import org.springframework.security.access.AccessDeniedException;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Bảng kê ví nhận userId trong body nên chỉ dịch vụ nội bộ / quản trị được gọi. */
class WalletStatementControllerAccessTest {

    private final WalletStatementService service = mock(WalletStatementService.class);
    private final WalletAccessGuard guard = mock(WalletAccessGuard.class);
    private final WalletStatementController controller = new WalletStatementController(service, guard);

    private static WalletStatementRequest request() {
        return WalletStatementRequest.builder().userId("someone-else")
                .from("2026-09-30T17:00:00Z").to("2026-10-31T17:00:00Z").build();
    }

    @Test
    void endUserTokenIsRejected() {
        when(guard.isBackOffice()).thenReturn(false);
        assertThrows(AccessDeniedException.class, () -> controller.build(request()));
        verify(service, never()).build(any());
    }

    @Test
    void internalCallerIsServed() {
        when(guard.isBackOffice()).thenReturn(true);
        WalletStatementRequest request = request();
        controller.build(request);
        verify(service).build(request);
    }
}
