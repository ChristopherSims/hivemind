package org.hivemind.workfloor;

import android.app.Activity;
import android.content.Intent;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
import com.google.zxing.*;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

@SuppressWarnings("deprecation")
public final class ScanActivity extends Activity implements SurfaceHolder.Callback {
    private Camera camera;
    private SurfaceView preview;
    private boolean active;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout layout = new FrameLayout(this);
        preview = new SurfaceView(this);
        preview.getHolder().addCallback(this);
        layout.addView(preview);
        TextView hint = new TextView(this);
        hint.setText("Center the Hivemind pairing QR code");
        hint.setGravity(Gravity.CENTER);
        hint.setTextSize(18);
        hint.setPadding(16, 72, 16, 72);
        hint.setBackgroundColor(0xdd091126);
        layout.addView(hint, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        setContentView(layout);
    }

    @Override protected void onResume() { super.onResume(); active = true; start(); }
    @Override protected void onPause() { active = false; stop(); super.onPause(); }
    public void surfaceCreated(SurfaceHolder holder) { start(); }
    public void surfaceDestroyed(SurfaceHolder holder) { stop(); }
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}

    private void stop() {
        if (camera != null) {
            camera.setPreviewCallback(null);
            camera.release();
            camera = null;
        }
    }

    private void start() {
        if (!active || camera != null || !preview.getHolder().getSurface().isValid()) return;
        try {
            camera = Camera.open();
            Camera.Parameters params = camera.getParameters();
            if (params.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            camera.setParameters(params);
            Camera.Size size = camera.getParameters().getPreviewSize();
            camera.setDisplayOrientation(90);
            camera.setPreviewDisplay(preview.getHolder());
            camera.startPreview();
            camera.setOneShotPreviewCallback(new Camera.PreviewCallback() {
                public void onPreviewFrame(byte[] data, Camera source) {
                    if (camera != source) return;
                    try {
                        PlanarYUVLuminanceSource pixels = new PlanarYUVLuminanceSource(data, size.width,
                                size.height, 0, 0, size.width, size.height, false);
                        String text = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(pixels))).getText();
                        new PairRequest(text);
                        setResult(RESULT_OK, new Intent().putExtra("pair", text));
                        finish();
                        return;
                    } catch (ReaderException | IllegalArgumentException ignored) { }
                    preview.postDelayed(() -> {
                        if (camera == source) camera.setOneShotPreviewCallback(this);
                    }, 120);
                }
            });
        } catch (Exception unavailable) {
            stop();
            Toast.makeText(this, "Camera unavailable. Use manual pairing.", Toast.LENGTH_LONG).show();
            finish();
        }
    }
}
