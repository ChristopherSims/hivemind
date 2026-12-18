package org.hivemind.workfloor

import android.content.Context
import android.content.SharedPreferences

/** Persisted client state; keys and file name match the legacy Java Activity.getPreferences(0). */
interface PairingStore {
    fun ip(): String?
    fun saveIp(ip: String)
    fun clearIp()
    fun key(origin: String): String?
    fun saveKey(origin: String, key: String): Boolean
    fun project(): String?
    fun saveProject(id: String): Boolean
}

class PrefsPairingStore(context: Context) : PairingStore {
    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun ip(): String? = prefs.getString("ip", null)

    override fun saveIp(ip: String) {
        prefs.edit().putString("ip", ip).apply()
    }

    override fun clearIp() {
        prefs.edit().remove("ip").apply()
    }

    override fun key(origin: String): String? = prefs.getString("key:$origin", null)

    override fun saveKey(origin: String, key: String): Boolean =
        prefs.edit().putString("key:$origin", key).commit()

    override fun project(): String? = prefs.getString("project", null)

    override fun saveProject(id: String): Boolean =
        prefs.edit().putString("project", id).commit()

    companion object {
        // Activity.getPreferences(0) uses getLocalClassName() == "MainActivity".
        const val PREFS_NAME = "MainActivity"
    }
}
