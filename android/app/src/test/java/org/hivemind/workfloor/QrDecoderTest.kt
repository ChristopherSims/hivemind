package org.hivemind.workfloor

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Base64

class QrDecoderTest {
    private fun render(text: String): ByteArray {
        val size = 320
        val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)
        val pixels = ByteArray(size * size) { 0xFF.toByte() }
        for (y in 0 until matrix.height) {
            for (x in 0 until matrix.width) {
                if (matrix[x, y]) pixels[y * size + x] = 0
            }
        }
        return pixels
    }

    @Test fun decodesRenderedPairingQr() {
        val text = "HM1|01234567|" + Base64.getEncoder().encodeToString(ByteArray(32)) + "|192.168.1.20"
        val pixels = render(text)
        assertEquals(text, QrDecoder.decodeLuminance(pixels, 320, 320))
        val request = PairRequest(QrDecoder.decodeLuminance(pixels, 320, 320)!!)
        assertEquals("01234567", request.code)
        assertEquals("192.168.1.20", request.hosts.last())
    }

    @Test fun blankFrameReturnsNull() {
        val blank = ByteArray(320 * 320) { 0xFF.toByte() }
        assertNull(QrDecoder.decodeLuminance(blank, 320, 320))
    }

    @Test fun badDimensionsReturnNull() {
        assertNull(QrDecoder.decodeLuminance(ByteArray(4), 0, 0))
        assertNull(QrDecoder.decodeLuminance(ByteArray(4), 10, 10))
    }
}
