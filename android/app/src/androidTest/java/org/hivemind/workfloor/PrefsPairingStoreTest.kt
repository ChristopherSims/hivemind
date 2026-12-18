package org.hivemind.workfloor

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PrefsPairingStoreTest {
    private val context: Context get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun keepsLegacyPreferencesFileName() {
        // Legacy MainActivity.getPreferences(0) used getLocalClassName() == "MainActivity".
        assertEquals("MainActivity", PrefsPairingStore.PREFS_NAME)
    }

    @Test fun roundTripsIpKeyAndProjectInLegacyFile() {
        val legacy = context.getSharedPreferences("MainActivity", Context.MODE_PRIVATE)
        legacy.edit().clear().commit()
        val store = PrefsPairingStore(context)
        store.saveIp("192.168.1.20")
        store.saveKey("https://192.168.1.20:8443", "pin-key")
        store.saveProject("p1")
        assertEquals("192.168.1.20", legacy.getString("ip", null))
        assertEquals("pin-key", legacy.getString("key:https://192.168.1.20:8443", null))
        assertEquals("192.168.1.20", store.ip())
        assertEquals("pin-key", store.key("https://192.168.1.20:8443"))
        assertEquals("p1", store.project())
        store.clearIp()
        assertNull(store.ip())
        legacy.edit().clear().commit()
        assertTrue(legacy.getAll().isEmpty())
    }
}
