package fit.iuh.se.orderservice.contract;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.config.RabbitMQConfig;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.support.converter.AbstractJackson2MessageConverter;
import org.springframework.amqp.support.converter.Jackson2JavaTypeMapper;
import org.springframework.amqp.support.converter.MessageConverter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Đọc mẫu JSON ở contracts/events/ và đi qua bộ chuyển đổi RabbitMQ thật của order-service. */
final class ContractSamples {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final MessageConverter CONVERTER = newConverter();

    private ContractSamples() {
    }

    private static MessageConverter newConverter() {
        MessageConverter converter = new RabbitMQConfig().jsonMessageConverter();
        ((AbstractJackson2MessageConverter) converter).setTypePrecedence(Jackson2JavaTypeMapper.TypePrecedence.INFERRED);
        return converter;
    }

    /** Mẫu nằm ở gốc repo; maven chạy test với thư mục làm việc là thư mục service. */
    static String raw(String routingKey) throws IOException {
        return Files.readString(Path.of("..", "contracts", "events", routingKey + ".json"), StandardCharsets.UTF_8);
    }

    static JsonNode tree(String routingKey) throws IOException {
        return MAPPER.readTree(raw(routingKey));
    }

    /** Giả lập phía nhận: listener container gắn kiểu tham số của method vào message trước khi chuyển đổi. */
    static <T> T receive(String json, Class<T> type) {
        MessageProperties props = new MessageProperties();
        props.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        props.setInferredArgumentType(type);
        Object result = CONVERTER.fromMessage(new Message(json.getBytes(StandardCharsets.UTF_8), props));
        return type.cast(result);
    }

    /** Giả lập phía phát: RabbitTemplate.convertAndSend dùng đúng bộ chuyển đổi này. */
    static JsonNode publish(Object event) throws IOException {
        Message message = CONVERTER.toMessage(event, new MessageProperties());
        return MAPPER.readTree(message.getBody());
    }

    /** So hình dạng: cùng tập tên field và cùng loại giá trị (chuỗi / số / mảng / ...), đệ quy. */
    static List<String> shapeDiff(String path, JsonNode expected, JsonNode actual) {
        List<String> diffs = new ArrayList<>();
        if (expected.getNodeType() != actual.getNodeType()
                && !(expected.isNumber() && actual.isNumber())) {
            diffs.add(path + ": mẫu là " + expected.getNodeType() + " nhưng bên phát ra " + actual.getNodeType());
            return diffs;
        }
        if (expected.isObject()) {
            expected.fieldNames().forEachRemaining(name -> {
                if (!actual.has(name)) {
                    diffs.add(path + "." + name + ": có trong mẫu, bên phát không ra");
                } else {
                    diffs.addAll(shapeDiff(path + "." + name, expected.get(name), actual.get(name)));
                }
            });
            actual.fieldNames().forEachRemaining(name -> {
                if (!expected.has(name)) {
                    diffs.add(path + "." + name + ": bên phát ra field không có trong mẫu (cập nhật contracts/events)");
                }
            });
        } else if (expected.isArray() && expected.size() > 0 && actual.size() > 0) {
            diffs.addAll(shapeDiff(path + "[0]", expected.get(0), actual.get(0)));
        }
        return diffs;
    }
}
