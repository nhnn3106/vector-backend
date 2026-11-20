package fit.iuh.se.paymentservice.config;

import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.http.client.JdkClientHttpRequestFactory;

import java.net.http.HttpClient;
import java.time.Duration;

/**
 * Nơi duy nhất dựng {@link ClientHttpRequestFactory} cho các lời gọi HTTP đi ra.
 *
 * Dùng {@code java.net.http.HttpClient} của JDK nên có sẵn pool kết nối keep-alive
 * và không cần thêm dependency. Mọi lời gọi đều phải có timeout kết nối và timeout đọc.
 *
 * Giữ nguyên hành vi của SimpleClientHttpRequestFactory trước đây: HTTP/1.1 và
 * không tự theo redirect ({@code Redirect.NEVER} là mặc định của HttpClient).
 *
 * File này có bản sao giống hệt ở order, payment, iam, storage (chỉ khác dòng package);
 * sửa một nơi thì chạy scripts/check-http-helper-sync.sh để kiểm đồng bộ.
 */
public final class HttpClients {

    private HttpClients() {
    }

    public static ClientHttpRequestFactory requestFactory(Duration connect, Duration read) {
        HttpClient client = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(connect)
                .build();
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(client);
        factory.setReadTimeout(read);
        return factory;
    }
}
