package fit.iuh.se.paymentservice.controller;

import fit.iuh.se.paymentservice.security.WalletAccessGuard;
import fit.iuh.se.paymentservice.service.WalletService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Ứng tiền cước T+0 đã tắt: kể cả back-office gọi với số tiền tự khai cũng không chạm tới ví. */
@ExtendWith(MockitoExtension.class)
class WalletControllerAdvanceT0DisabledTest {
    @Mock private WalletService walletService;
    @Mock private WalletAccessGuard walletAccessGuard;

    @Test
    void requestingAnAdvanceIsGoneAndMovesNoMoney() throws Exception {
        MockMvc mvc = MockMvcBuilders.standaloneSetup(
                new WalletController(walletService, null, walletAccessGuard, null, null, null)).build();

        mvc.perform(post("/api/v1/wallets/advance-t0")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"driverId\":\"driver-1\",\"manifestId\":\"MF-9281\",\"tripEarnings\":1250000}"))
                .andExpect(status().isGone())
                .andExpect(jsonPath("$.message").exists());

        verifyNoInteractions(walletService, walletAccessGuard);
    }
}
