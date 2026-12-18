package org.hivemind.workfloor

class FakePairingStore : PairingStore {
    val ips = mutableListOf<String>()
    val keys = mutableMapOf<String, String>()
    val projects = mutableListOf<String>()
    private var currentIp: String? = null
    private var currentProject: String? = null

    override fun ip(): String? = currentIp

    override fun saveIp(ip: String) {
        currentIp = ip
        ips += ip
    }

    override fun clearIp() {
        currentIp = null
    }

    override fun key(origin: String): String? = keys[origin]

    override fun saveKey(origin: String, key: String): Boolean {
        keys[origin] = key
        return true
    }

    override fun project(): String? = currentProject

    override fun saveProject(id: String): Boolean {
        currentProject = id
        projects += id
        return true
    }
}
