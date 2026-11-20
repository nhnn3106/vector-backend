package fit.iuh.se.paymentservice.service;

import fit.iuh.se.paymentservice.entity.Wallet;
import fit.iuh.se.paymentservice.repository.WalletRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** T8 / MT 8.5: số dư khả dụng nhiều tài xế bằng một query, id trượt mới đi qua canonical(). */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class WalletServiceAvailableBalancesTest {
    @Mock private WalletRepository walletRepository;
    @Mock private WalletKeyResolver walletKeyResolver;
    @InjectMocks private WalletService walletService;

    private Wallet wallet(String userId, String balance) {
        return Wallet.builder().userId(userId).balance(new BigDecimal(balance)).build();
    }

    @Test
    void rawIdsResolveInOneQueryAndKeepInputOrder() {
        when(walletRepository.findByUserIdIn(any())).thenReturn(List.of(wallet("c", "30"), wallet("a", "10"), wallet("b", "20")));

        Map<String, BigDecimal> result = walletService.getAvailableBalances(List.of("b", "a", "c"));

        assertEquals(List.of("b", "a", "c"), new ArrayList<>(result.keySet()));
        assertEquals(new BigDecimal("20"), result.get("b"));
        assertEquals(new BigDecimal("10"), result.get("a"));
        assertEquals(new BigDecimal("30"), result.get("c"));
        verify(walletRepository, times(1)).findByUserIdIn(any());
        verify(walletRepository, never()).findByUserId(anyString());
        verify(walletKeyResolver, never()).canonical(anyString());
    }

    @Test
    void fiftyIdsAreOneQueryPlusOneLookupPerMissedId() {
        List<String> ids = new ArrayList<>();
        List<Wallet> found = new ArrayList<>();
        for (int i = 0; i < 50; i++) {
            ids.add("u" + i);
            if (i < 47) found.add(wallet("u" + i, String.valueOf(i)));
        }
        when(walletRepository.findByUserIdIn(any())).thenReturn(found);
        when(walletKeyResolver.canonical("u47")).thenReturn("iam-47");
        when(walletRepository.findByUserId("iam-47")).thenReturn(Optional.of(wallet("iam-47", "470")));
        when(walletKeyResolver.canonical("u48")).thenReturn("u48");
        when(walletRepository.findByUserId("u48")).thenReturn(Optional.empty());
        when(walletKeyResolver.canonical("u49")).thenReturn("iam-49");
        when(walletRepository.findByUserId("iam-49")).thenReturn(Optional.empty());

        Map<String, BigDecimal> result = walletService.getAvailableBalances(ids);

        assertEquals(ids, new ArrayList<>(result.keySet()));
        assertEquals(new BigDecimal("470"), result.get("u47"));
        assertEquals(BigDecimal.ZERO, result.get("u48"));
        assertEquals(BigDecimal.ZERO, result.get("u49"));
        assertEquals(new BigDecimal("12"), result.get("u12"));
        verify(walletRepository, times(1)).findByUserIdIn(any());
        verify(walletRepository, times(3)).findByUserId(anyString());
    }

    @Test
    void blankNullAndDuplicateIdsAreSkippedAndEmptyInputQueriesNothing() {
        when(walletRepository.findByUserIdIn(any())).thenReturn(List.of(wallet("a", "10")));

        Map<String, BigDecimal> result = walletService.getAvailableBalances(Arrays.asList("a", null, " ", "", "a"));

        assertEquals(List.of("a"), new ArrayList<>(result.keySet()));
        assertEquals(new BigDecimal("10"), result.get("a"));

        assertEquals(Map.of(), walletService.getAvailableBalances(Arrays.asList(null, "")));
        verify(walletRepository, times(1)).findByUserIdIn(any());
    }
}
