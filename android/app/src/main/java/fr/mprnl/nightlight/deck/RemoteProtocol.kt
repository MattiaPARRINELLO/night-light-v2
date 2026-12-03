package fr.mprnl.nightlight.deck

import org.json.JSONArray
import org.json.JSONObject

/** Valeurs réglables du show, telles que le deck les comprend. */
data class DeckSettings(
    val intensity: Float = 1f,
    val flashes: Float = 0.9f,
    val reduced: Boolean = false,
    val noflash: Boolean = false,
    val blackout: Boolean = false,
)

/** Patch partiel : un champ absent ne doit jamais écraser une valeur distante. */
data class SettingsPatch(
    val intensity: Float? = null,
    val flashes: Float? = null,
    val reduced: Boolean? = null,
    val noflash: Boolean? = null,
    val blackout: Boolean? = null,
) {
    fun applyTo(settings: DeckSettings): DeckSettings = settings.copy(
        intensity = intensity ?: settings.intensity,
        flashes = flashes ?: settings.flashes,
        reduced = reduced ?: settings.reduced,
        noflash = noflash ?: settings.noflash,
        blackout = blackout ?: settings.blackout,
    )
}

/** Pad de preset DMX exposé par le serveur. */
data class PresetPad(
    val id: String,
    val name: String,
    val hold: Boolean,
)

enum class Connection {
    Demo,
    Connecting,
    Connected,
    Offline,
    AuthError,
}

/** Tout ce que le deck affiche. Immuable pour que le rendu reste simple. */
data class DeckState(
    val connection: Connection = Connection.Demo,
    val settings: DeckSettings = DeckSettings(),
    val presets: List<PresetPad> = emptyList(),
    val title: String = "",
    val artist: String = "",
    val mode: String = "",
    val autoLooks: Boolean? = null,
    val boostUntil: Long = 0L,
    val activePresetId: String? = null,
    val lastStateAt: Long = 0L,
    val notice: String = "",
)

/** Résultat tolérant d'un message `state` reçu du serveur. */
data class RemoteUpdate(
    val settings: SettingsPatch? = null,
    val presets: List<PresetPad>? = null,
    val title: String? = null,
    val artist: String? = null,
    val mode: String? = null,
    val autoLooks: Boolean? = null,
    val boostUntil: Long? = null,
    val activePresetId: String? = null,
)

/**
 * Lecture et écriture du protocole de la télécommande.
 *
 * Tout est optionnel : une version future du serveur peut ajouter ou retirer un
 * champ sans casser le deck. Aucun message reçu n'est journalisé.
 */
object RemoteProtocol {
    const val VERSION = 1
    const val BOOST_SEC = 8

    fun command(type: String, configure: JSONObject.() -> Unit = {}): String {
        val command = JSONObject().put("type", type)
        command.configure()
        return JSONObject()
            .put("version", VERSION)
            .put("at", System.currentTimeMillis())
            .put("command", command)
            .toString()
    }

    fun parse(text: String): RemoteUpdate? {
        val root = runCatching { JSONObject(text) }.getOrNull() ?: return null
        if (root.has("version") && root.optInt("version", VERSION) != VERSION) return null
        val state = root.obj("state") ?: return null
        val settings = state.obj("settings")
        val analysis = state.obj("analysis")
        val sync = state.obj("sync")
        val track = state.obj("track") ?: state.obj("nowPlaying")
        val looks = state.obj("looks")

        val title = firstNonBlank(
            track?.text("title"),
            track?.text("name"),
            analysis?.text("title"),
            sync?.text("expectedTitle"),
            sync?.text("playerTitle"),
            state.text("trackTitle"),
        )
        val artist = firstNonBlank(
            track?.text("artist"),
            analysis?.text("artist"),
            sync?.text("artist"),
            state.text("trackArtist"),
        )
        val mode = firstNonBlank(
            state.text("mode"),
            state.text("showMode"),
            state.text("status"),
        )
        val autoLooks = state.bool("autoLooks")
            ?: state.bool("looksAuto")
            ?: looks?.bool("auto")
            ?: settings?.bool("autoLooks")
        val boostUntil = state.obj("strobeBoost")?.long("until")
            ?: state.obj("boost")?.long("until")
        val activePreset = state.text("activePresetId")
            ?: state.text("activePreset")
            ?: state.obj("activePreset")?.text("id")

        val patch = settings?.let { readSettings(it) }

        return RemoteUpdate(
            settings = patch,
            presets = readPresets(state.arr("dmxPresets") ?: state.arr("presets")),
            title = title,
            artist = artist,
            mode = mode,
            autoLooks = autoLooks,
            boostUntil = boostUntil,
            activePresetId = activePreset,
        )
    }

    private fun readSettings(settings: JSONObject): SettingsPatch? {
        val intensity = settings.number("intensity")?.coerceIn(0f, 1.5f)
        val flashes = settings.number("flashes")?.coerceIn(0f, 1.5f)
        val reduced = settings.bool("reduced")
        val noflash = settings.bool("noflash")
        val blackout = settings.bool("blackout")
        if (intensity == null && flashes == null && reduced == null && noflash == null && blackout == null) {
            return null
        }
        return SettingsPatch(intensity, flashes, reduced, noflash, blackout)
    }

    private fun readPresets(array: JSONArray?): List<PresetPad>? {
        if (array == null) return null
        val presets = ArrayList<PresetPad>(array.length())
        for (index in 0 until array.length()) {
            val entry = array.obj(index) ?: continue
            val id = entry.text("id") ?: continue
            val name = entry.text("name") ?: id
            presets.add(PresetPad(id, name, entry.bool("hold") == true))
        }
        return presets
    }

    private fun firstNonBlank(vararg values: String?): String? =
        values.firstOrNull { !it.isNullOrBlank() }

    private fun JSONObject.obj(key: String): JSONObject? =
        runCatching { if (has(key) && !isNull(key)) getJSONObject(key) else null }.getOrNull()

    private fun JSONArray.obj(index: Int): JSONObject? =
        runCatching { if (isNull(index)) null else getJSONObject(index) }.getOrNull()

    private fun JSONObject.arr(key: String): JSONArray? =
        runCatching { if (has(key) && !isNull(key)) getJSONArray(key) else null }.getOrNull()

    private fun JSONObject.text(key: String): String? =
        runCatching {
            if (!has(key) || isNull(key)) return null
            when (val value = get(key)) {
                is String -> value.trim().takeIf { it.isNotEmpty() }
                is Number -> value.toString()
                else -> null
            }
        }.getOrNull()

    private fun JSONObject.number(key: String): Float? =
        runCatching {
            if (!has(key) || isNull(key)) return null
            when (val value = get(key)) {
                is Number -> value.toFloat()
                is String -> value.toFloatOrNull()
                else -> null
            }
        }.getOrNull()

    private fun JSONObject.bool(key: String): Boolean? =
        runCatching {
            if (!has(key) || isNull(key)) return null
            when (val value = get(key)) {
                is Boolean -> value
                is String -> when (value.trim().lowercase()) {
                    "true", "on", "1", "yes" -> true
                    "false", "off", "0", "no" -> false
                    else -> null
                }
                else -> null
            }
        }.getOrNull()

    private fun JSONObject.long(key: String): Long? =
        runCatching {
            if (!has(key) || isNull(key)) return null
            when (val value = get(key)) {
                is Number -> value.toLong()
                is String -> value.toLongOrNull()
                else -> null
            }
        }.getOrNull()
}
