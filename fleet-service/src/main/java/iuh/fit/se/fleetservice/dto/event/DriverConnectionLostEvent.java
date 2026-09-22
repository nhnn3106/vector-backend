package iuh.fit.se.fleetservice.dto.event;

import java.time.Instant;

public class DriverConnectionLostEvent {
    private String driverId;
    private Instant timestamp;
    /** Only set on the 5-minute (critical) queue: the driver's last good fix before it went silent, or null if it never sent one. */
    private Double lat;
    private Double lng;

    public DriverConnectionLostEvent() {
    }

    public String getDriverId() {
        return driverId;
    }

    public void setDriverId(String driverId) {
        this.driverId = driverId;
    }

    public Instant getTimestamp() {
        return timestamp;
    }

    public void setTimestamp(Instant timestamp) {
        this.timestamp = timestamp;
    }

    public Double getLat() {
        return lat;
    }

    public void setLat(Double lat) {
        this.lat = lat;
    }

    public Double getLng() {
        return lng;
    }

    public void setLng(Double lng) {
        this.lng = lng;
    }
}
