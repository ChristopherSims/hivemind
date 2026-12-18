package org.hivemind.workfloor.ui

import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import org.hivemind.workfloor.PairRequest
import org.hivemind.workfloor.QrDecoder
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

@Composable
fun ScannerScreen(onDecoded: (String) -> Unit, onUnavailable: () -> Unit) {
    val lifecycleOwner = LocalLifecycleOwner.current
    val executor = remember { Executors.newSingleThreadExecutor() }
    val busy = remember { AtomicBoolean(false) }
    val done = remember { AtomicBoolean(false) }
    val decoded by rememberUpdatedState(onDecoded)
    val unavailable by rememberUpdatedState(onUnavailable)

    DisposableEffect(Unit) {
        onDispose { executor.shutdown() }
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { viewContext ->
                val previewView = PreviewView(viewContext).apply {
                    scaleType = PreviewView.ScaleType.FILL_CENTER
                }
                val future = ProcessCameraProvider.getInstance(viewContext)
                future.addListener({
                    try {
                        val provider = future.get()
                        val preview = Preview.Builder().build().also {
                            it.setSurfaceProvider(previewView.surfaceProvider)
                        }
                        val analysis = ImageAnalysis.Builder()
                            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                            .build()
                        analysis.setAnalyzer(executor) { image ->
                            try {
                                if (!done.get() && busy.compareAndSet(false, true)) {
                                    val text = QrDecoder.decodeLuminance(
                                        luminance(image), image.width, image.height,
                                    )
                                    if (text != null) {
                                        val valid = try {
                                            PairRequest(text)
                                            true
                                        } catch (_: IllegalArgumentException) {
                                            false
                                        }
                                        if (valid && done.compareAndSet(false, true)) {
                                            previewView.post { decoded(text) }
                                        }
                                    }
                                    busy.set(false)
                                }
                            } finally {
                                image.close()
                            }
                        }
                        provider.unbindAll()
                        provider.bindToLifecycle(
                            lifecycleOwner,
                            CameraSelector.DEFAULT_BACK_CAMERA,
                            preview,
                            analysis,
                        )
                    } catch (_: Exception) {
                        previewView.post { unavailable() }
                    }
                }, ContextCompat.getMainExecutor(viewContext))
                previewView
            },
        )
        Text(
            text = "Center the Hivemind pairing QR code",
            color = Color.White,
            textAlign = TextAlign.Center,
            fontSize = 18.sp,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(Color(0xDD091126))
                .padding(horizontal = 16.dp, vertical = 72.dp),
        )
    }
}

private fun luminance(image: ImageProxy): ByteArray {
    val plane = image.planes[0]
    val width = image.width
    val height = image.height
    val out = ByteArray(width * height)
    if (plane.pixelStride == 1 && plane.rowStride == width) {
        plane.buffer.rewind()
        plane.buffer.get(out, 0, width * height)
    } else {
        val bytes = ByteArray(plane.buffer.remaining())
        plane.buffer.rewind()
        plane.buffer.get(bytes)
        for (y in 0 until height) {
            val row = y * plane.rowStride
            for (x in 0 until width) {
                val index = row + x * plane.pixelStride
                if (index < bytes.size) out[y * width + x] = bytes[index]
            }
        }
    }
    return out
}

class ScannerActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.CAMERA) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            unavailable()
            return
        }
        setContent {
            ScannerScreen(
                onDecoded = { text ->
                    setResult(RESULT_OK, android.content.Intent().putExtra("pair", text))
                    finish()
                },
                onUnavailable = { unavailable() },
            )
        }
    }

    private fun unavailable() {
        Toast.makeText(this, "Camera unavailable. Use manual pairing.", Toast.LENGTH_LONG).show()
        finish()
    }
}
