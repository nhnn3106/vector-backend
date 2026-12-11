package fit.iuh.se.storageservice.stamp;

/**
 * Đọc thẻ EXIF Orientation (0x0112) trong segment APP1 của JPEG.
 *
 * ImageIO bỏ qua thẻ này, nên ảnh điện thoại lưu "nằm ngang + cờ xoay" sẽ bị
 * vẽ chữ lên sai chiều. Tự đọc vài byte thay vì kéo thêm thư viện metadata.
 * Trả 1 (giữ nguyên) khi không phải JPEG, không có EXIF hoặc dữ liệu hỏng.
 */
public final class JpegExifOrientation {

    private JpegExifOrientation() {
    }

    public static int read(byte[] jpeg) {
        try {
            return readUnchecked(jpeg);
        } catch (RuntimeException e) {
            return 1;
        }
    }

    private static int readUnchecked(byte[] b) {
        if (b == null || b.length < 4 || (b[0] & 0xFF) != 0xFF || (b[1] & 0xFF) != 0xD8) {
            return 1;
        }
        int pos = 2;
        while (pos + 4 <= b.length) {
            if ((b[pos] & 0xFF) != 0xFF) {
                return 1;
            }
            int marker = b[pos + 1] & 0xFF;
            // SOS / EOI: hết phần header, không còn EXIF phía sau.
            if (marker == 0xDA || marker == 0xD9) {
                return 1;
            }
            int length = ((b[pos + 2] & 0xFF) << 8) | (b[pos + 3] & 0xFF);
            int segmentStart = pos + 4;
            if (marker == 0xE1 && length >= 8 && segmentStart + 6 <= b.length
                    && b[segmentStart] == 'E' && b[segmentStart + 1] == 'x'
                    && b[segmentStart + 2] == 'i' && b[segmentStart + 3] == 'f') {
                return fromTiff(b, segmentStart + 6, Math.min(b.length, pos + 2 + length));
            }
            pos += 2 + length;
        }
        return 1;
    }

    private static int fromTiff(byte[] b, int tiff, int end) {
        boolean little;
        if (b[tiff] == 'I' && b[tiff + 1] == 'I') {
            little = true;
        } else if (b[tiff] == 'M' && b[tiff + 1] == 'M') {
            little = false;
        } else {
            return 1;
        }
        int ifd = tiff + (int) u32(b, tiff + 4, little);
        if (ifd + 2 > end) {
            return 1;
        }
        int entries = u16(b, ifd, little);
        for (int i = 0; i < entries; i++) {
            int entry = ifd + 2 + i * 12;
            if (entry + 12 > end) {
                return 1;
            }
            if (u16(b, entry, little) == 0x0112) {
                int value = u16(b, entry + 8, little);
                return value >= 1 && value <= 8 ? value : 1;
            }
        }
        return 1;
    }

    private static int u16(byte[] b, int at, boolean little) {
        int a = b[at] & 0xFF;
        int c = b[at + 1] & 0xFF;
        return little ? (c << 8) | a : (a << 8) | c;
    }

    private static long u32(byte[] b, int at, boolean little) {
        long v = 0;
        for (int i = 0; i < 4; i++) {
            int shift = little ? 8 * i : 8 * (3 - i);
            v |= ((long) (b[at + i] & 0xFF)) << shift;
        }
        return v;
    }
}
