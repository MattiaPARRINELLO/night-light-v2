package fr.mprnl.nightlight.deck

import android.content.Context

/** Réglages locaux du deck. Le jeton reste sur l'appareil et n'est jamais journalisé. */
class SettingsStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    var serverUrl: String
        get() = prefs.getString(KEY_URL, DEFAULT_URL).orEmpty()
        set(value) = prefs.edit().putString(KEY_URL, value).apply()

    var token: String
        get() = prefs.getString(KEY_TOKEN, "").orEmpty()
        set(value) = prefs.edit().putString(KEY_TOKEN, value).apply()

    var demoMode: Boolean
        get() = prefs.getBoolean(KEY_DEMO, false)
        set(value) = prefs.edit().putBoolean(KEY_DEMO, value).apply()

    fun isConfigured(): Boolean = token.isNotBlank() && serverUrl.isNotBlank()

    private companion object {
        const val PREFS = "nightlight-deck"
        const val KEY_URL = "server-url"
        const val KEY_TOKEN = "access-token"
        const val KEY_DEMO = "demo-mode"
        const val DEFAULT_URL = "wss://main.mprnl.fr/nightlight/api/remote"
    }
}

/**
 * Normalise une adresse saisie à la main.
 *
 * `https://hote` devient `wss://hote/api/remote`, pour que coller l'adresse
 * du site suffise quand le serveur est à la racine. Un chemin déjà présent
 * est respecté.
 */
fun normalizeServerUrl(raw: String): String {
    var url = raw.trim()
    if (url.isEmpty()) return ""
    url = when {
        url.startsWith("https://", ignoreCase = true) -> "wss://" + url.substring(8)
        url.startsWith("http://", ignoreCase = true) -> "ws://" + url.substring(7)
        url.startsWith("wss://", ignoreCase = true) || url.startsWith("ws://", ignoreCase = true) -> url
        else -> "wss://$url"
    }
    url = url.trimEnd('/')
    val schemeEnd = url.indexOf("://")
    val pathStart = url.indexOf('/', schemeEnd + 3)
    if (pathStart == -1) return "$url/api/remote"
    return url
}
