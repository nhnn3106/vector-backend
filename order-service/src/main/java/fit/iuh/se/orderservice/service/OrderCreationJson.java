package fit.iuh.se.orderservice.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.MapperFeature;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.databind.json.JsonMapper;
import org.springframework.stereotype.Component;

@Component
public class OrderCreationJson {
    private final ObjectMapper mapper = JsonMapper.builder().findAndAddModules()
            .enable(MapperFeature.SORT_PROPERTIES_ALPHABETICALLY)
            .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)
            .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS).build();

    public JsonNode tree(Object value) { return mapper.valueToTree(value); }
    public <T> T read(JsonNode value, Class<T> type) {
        try { return mapper.treeToValue(value, type); }
        catch (Exception exception) { throw new IllegalStateException("Invalid durable create result", exception); }
    }
}
