package org.hivemind.workfloor;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.awt.image.BufferedImage;
import java.io.File;
import java.util.Arrays;
import javax.imageio.ImageIO;

/** Exercise the phone decoder against the synthetic Playwright pairing screenshot. */
public final class ReadQr {
    public static void main(String[] args) throws Exception {
        BufferedImage screen = ImageIO.read(new File(args[0]));
        int width = screen.getWidth(), height = screen.getHeight();
        byte[] pixels = new byte[width * height];
        for (int y = 0; y < height; y++)
            for (int x = 0; x < width; x++)
                pixels[y * width + x] = (byte) (screen.getRGB(x, y) >> 8);
        PlanarYUVLuminanceSource image = new PlanarYUVLuminanceSource(
                pixels, width, height, 0, 0, width, height, false);
        String text = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(image))).getText();
        PairRequest qr = new PairRequest(text);
        assert Arrays.asList(qr.hosts).contains("192.168.1.20");
        assert qr.code.equals("01234567") && Arrays.equals(qr.fingerprint, new byte[32]);
        System.out.println("Decoded dashboard QR with expected host, fingerprint and code");
    }
}
