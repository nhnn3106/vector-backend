package fit.iuh.se.storageservice.stamp;

import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageReadParam;
import javax.imageio.ImageReader;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageInputStream;
import javax.imageio.stream.ImageOutputStream;
import java.awt.Color;
import java.awt.Font;
import java.awt.FontMetrics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.AffineTransform;
import java.awt.geom.RoundRectangle2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * Vẽ khối thông tin vào góc dưới bên trái ảnh bằng chứng và trả về JPEG mới.
 *
 * Giữ RAM thấp vì storage-service chỉ có heap vài trăm MB: ảnh được giải nén
 * thẳng ở kích thước thu nhỏ (subsampling) để cạnh dài không quá
 * {@link #MAX_LONG_SIDE}, thay vì giải nén đủ 12MP (~48MB) rồi mới thu nhỏ.
 */
public final class EvidenceStampRenderer {

    /**
     * Bước thu nhỏ là số nguyên (1/2, 1/3...), nên ảnh 12MP 4000px ra 2000px,
     * 48MP 8000px ra 2000px. Tệ nhất ~2560x1920 RGB ≈ 20MB heap mỗi ảnh.
     */
    public static final int MAX_LONG_SIDE = 2560;
    private static final float JPEG_QUALITY = 0.85f;

    static {
        // Không ghi file đệm ra đĩa (container chạy user thường, /tmp có thể nhỏ).
        ImageIO.setUseCache(false);
    }

    private EvidenceStampRenderer() {
    }

    public static byte[] render(byte[] original, List<String> lines) throws IOException {
        BufferedImage decoded = decodeSubsampled(original);
        BufferedImage canvas = orient(decoded, JpegExifOrientation.read(original));
        decoded.flush();
        drawStamp(canvas, lines);
        return encodeJpeg(canvas);
    }

    static BufferedImage decodeSubsampled(byte[] bytes) throws IOException {
        try (ImageInputStream input = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
            Iterator<ImageReader> readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) {
                throw new UnsupportedImageException("Ảnh không phải JPEG/PNG hợp lệ");
            }
            ImageReader reader = readers.next();
            try {
                reader.setInput(input, true, true);
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                int step = Math.max(1, (int) Math.ceil(Math.max(width, height) / (double) MAX_LONG_SIDE));
                ImageReadParam param = reader.getDefaultReadParam();
                param.setSourceSubsampling(step, step, 0, 0);
                return reader.read(0, param);
            } catch (IOException | RuntimeException e) {
                throw new UnsupportedImageException("Không đọc được ảnh: " + e.getMessage());
            } finally {
                reader.dispose();
            }
        }
    }

    /** Xoay/lật theo EXIF và đổi sang RGB (JPEG không có kênh alpha). */
    static BufferedImage orient(BufferedImage src, int orientation) {
        int w = src.getWidth();
        int h = src.getHeight();
        boolean swap = orientation >= 5 && orientation <= 8;
        BufferedImage out = new BufferedImage(swap ? h : w, swap ? w : h, BufferedImage.TYPE_INT_RGB);
        AffineTransform t = new AffineTransform();
        switch (orientation) {
            case 2 -> { t.translate(w, 0); t.scale(-1, 1); }
            case 3 -> { t.translate(w, h); t.rotate(Math.PI); }
            case 4 -> { t.translate(0, h); t.scale(1, -1); }
            case 5 -> { t.rotate(-Math.PI / 2); t.scale(-1, 1); }
            case 6 -> { t.translate(h, 0); t.rotate(Math.PI / 2); }
            case 7 -> { t.scale(-1, 1); t.translate(-h, 0); t.translate(0, w); t.rotate(3 * Math.PI / 2); }
            case 8 -> { t.translate(0, w); t.rotate(3 * Math.PI / 2); }
            default -> { }
        }
        Graphics2D g = out.createGraphics();
        try {
            g.setColor(Color.WHITE);
            g.fillRect(0, 0, out.getWidth(), out.getHeight());
            g.drawImage(src, t, null);
        } finally {
            g.dispose();
        }
        return out;
    }

    static void drawStamp(BufferedImage image, List<String> lines) {
        int w = image.getWidth();
        int h = image.getHeight();
        int fontSize = Math.max(12, Math.round(Math.min(w, h) * 0.028f));
        int padding = Math.round(fontSize * 0.6f);
        int margin = Math.round(fontSize * 0.8f);
        int maxTextWidth = Math.max(fontSize * 6, Math.round(w * 0.92f) - margin - 2 * padding);

        Graphics2D g = image.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
            g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            Font regular = new Font(Font.SANS_SERIF, Font.PLAIN, fontSize);
            Font bold = regular.deriveFont(Font.BOLD);

            List<String> wrapped = new ArrayList<>();
            List<Boolean> isTitle = new ArrayList<>();
            for (int i = 0; i < lines.size(); i++) {
                Font font = i == 0 ? bold : regular;
                for (String part : wrap(lines.get(i), g.getFontMetrics(font), maxTextWidth)) {
                    wrapped.add(part);
                    isTitle.add(i == 0);
                }
            }

            FontMetrics regularMetrics = g.getFontMetrics(regular);
            FontMetrics boldMetrics = g.getFontMetrics(bold);
            int lineHeight = Math.round(regularMetrics.getHeight() * 1.05f);
            int textWidth = 0;
            for (int i = 0; i < wrapped.size(); i++) {
                FontMetrics m = isTitle.get(i) ? boldMetrics : regularMetrics;
                textWidth = Math.max(textWidth, m.stringWidth(wrapped.get(i)));
            }
            int boxWidth = textWidth + 2 * padding;
            int boxHeight = lineHeight * wrapped.size() + 2 * padding - (lineHeight - regularMetrics.getHeight());
            int boxX = margin;
            int boxY = Math.max(0, h - margin - boxHeight);

            g.setColor(new Color(0, 0, 0, 150));
            g.fill(new RoundRectangle2D.Float(boxX, boxY, boxWidth, boxHeight, padding, padding));

            int baseline = boxY + padding + regularMetrics.getAscent();
            for (int i = 0; i < wrapped.size(); i++) {
                g.setFont(isTitle.get(i) ? bold : regular);
                g.setColor(isTitle.get(i) ? new Color(253, 224, 71) : Color.WHITE);
                g.drawString(wrapped.get(i), boxX + padding, baseline);
                baseline += lineHeight;
            }
        } finally {
            g.dispose();
        }
    }

    /** Ngắt dòng theo từ; từ dài hơn cả dòng thì cắt theo ký tự. */
    static List<String> wrap(String text, FontMetrics metrics, int maxWidth) {
        List<String> out = new ArrayList<>();
        StringBuilder line = new StringBuilder();
        for (String word : text.split(" ")) {
            String candidate = line.isEmpty() ? word : line + " " + word;
            if (metrics.stringWidth(candidate) <= maxWidth) {
                line.setLength(0);
                line.append(candidate);
                continue;
            }
            if (!line.isEmpty()) {
                out.add(line.toString());
                line.setLength(0);
            }
            String rest = word;
            while (metrics.stringWidth(rest) > maxWidth && rest.length() > 1) {
                int cut = rest.length() - 1;
                while (cut > 1 && metrics.stringWidth(rest.substring(0, cut)) > maxWidth) {
                    cut--;
                }
                out.add(rest.substring(0, cut));
                rest = rest.substring(cut);
            }
            line.append(rest);
        }
        if (!line.isEmpty()) {
            out.add(line.toString());
        }
        return out;
    }

    static byte[] encodeJpeg(BufferedImage image) throws IOException {
        ImageWriter writer = ImageIO.getImageWritersByFormatName("jpeg").next();
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(256 * 1024);
        try (ImageOutputStream output = ImageIO.createImageOutputStream(bytes)) {
            writer.setOutput(output);
            ImageWriteParam param = writer.getDefaultWriteParam();
            param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
            param.setCompressionQuality(JPEG_QUALITY);
            writer.write(null, new IIOImage(image, null, null), param);
        } finally {
            writer.dispose();
        }
        return bytes.toByteArray();
    }

    public static class UnsupportedImageException extends IOException {
        public UnsupportedImageException(String message) {
            super(message);
        }
    }
}
