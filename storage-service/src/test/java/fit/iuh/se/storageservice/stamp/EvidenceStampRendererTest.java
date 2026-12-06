package fit.iuh.se.storageservice.stamp;

import org.junit.jupiter.api.Test;

import javax.imageio.ImageIO;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class EvidenceStampRendererTest {

    private static final List<String> LINES = List.of(
            "Giao hàng lúc 14:32:05 06/12/2026",
            "Toạ độ: 10.776890, 106.700810",
            "Địa chỉ: 12 Nguyễn Huệ, Phường Bến Nghé, Quận 1, Thành phố Hồ Chí Minh",
            "Mã đơn-kiện: ORD-12-P001, ORD-12-P002",
            "Tài xế: Nguyễn Văn Á",
            "Biển số: 51C-123.45");

    @Test
    void thuNhoAnhLonVaVeKhoiChuOGocDuoiTrai() throws IOException {
        byte[] jpeg = solidJpeg(4000, 3000, new Color(240, 240, 240));

        BufferedImage out = ImageIO.read(new ByteArrayInputStream(EvidenceStampRenderer.render(jpeg, LINES)));

        assertTrue(Math.max(out.getWidth(), out.getHeight()) <= EvidenceStampRenderer.MAX_LONG_SIDE);
        assertEquals(4000 / 3000.0, out.getWidth() / (double) out.getHeight(), 0.01);
        // Góc dưới trái bị phủ nền tối, góc trên phải vẫn sáng như ảnh gốc.
        assertTrue(brightness(out.getRGB(out.getWidth() / 20, out.getHeight() - out.getHeight() / 15)) < 140);
        assertTrue(brightness(out.getRGB(out.getWidth() - 5, 5)) > 220);
    }

    @Test
    void xoayTheoExifOrientation6TruocKhiVe() throws IOException {
        byte[] landscape = withExifOrientation(solidJpeg(800, 600, Color.WHITE), 6);

        assertEquals(6, JpegExifOrientation.read(landscape));
        BufferedImage out = ImageIO.read(new ByteArrayInputStream(EvidenceStampRenderer.render(landscape, LINES)));

        assertEquals(600, out.getWidth());
        assertEquals(800, out.getHeight());
    }

    @Test
    void ngatDongDiaChiDaiKhongTranRaNgoaiAnh() throws IOException {
        String longAddress = "Địa chỉ: " + "Đường Rất Dài ".repeat(30);
        BufferedImage out = ImageIO.read(new ByteArrayInputStream(
                EvidenceStampRenderer.render(solidJpeg(600, 800, Color.WHITE), List.of("Lấy hàng lúc x", longAddress))));

        // Mép phải ảnh không bị khối chữ phủ.
        assertTrue(brightness(out.getRGB(out.getWidth() - 3, out.getHeight() - 40)) > 220);
    }

    @Test
    void tuChoiDuLieuKhongPhaiAnh() {
        assertThrows(EvidenceStampRenderer.UnsupportedImageException.class,
                () -> EvidenceStampRenderer.render("not an image".getBytes(), LINES));
    }

    @Test
    void khongCoExifThiGiuNguyen() throws IOException {
        assertEquals(1, JpegExifOrientation.read(solidJpeg(10, 10, Color.WHITE)));
        assertEquals(1, JpegExifOrientation.read(new byte[]{1, 2, 3}));
    }

    static byte[] solidJpeg(int w, int h, Color color) throws IOException {
        BufferedImage image = new BufferedImage(w, h, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        g.setColor(color);
        g.fillRect(0, 0, w, h);
        g.dispose();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "jpeg", out);
        return out.toByteArray();
    }

    /** Chèn segment APP1 EXIF (big-endian, 1 thẻ Orientation) ngay sau SOI. */
    static byte[] withExifOrientation(byte[] jpeg, int orientation) {
        byte[] tiff = {
                'M', 'M', 0, 42, 0, 0, 0, 8,
                0, 1,
                0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, (byte) orientation, 0, 0,
                0, 0, 0, 0};
        byte[] exifHeader = {'E', 'x', 'i', 'f', 0, 0};
        int length = 2 + exifHeader.length + tiff.length;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(jpeg, 0, 2);
        out.write(0xFF);
        out.write(0xE1);
        out.write(length >> 8);
        out.write(length & 0xFF);
        out.writeBytes(exifHeader);
        out.writeBytes(tiff);
        out.write(jpeg, 2, jpeg.length - 2);
        return out.toByteArray();
    }

    private static int brightness(int rgb) {
        Color c = new Color(rgb);
        return (c.getRed() + c.getGreen() + c.getBlue()) / 3;
    }
}
