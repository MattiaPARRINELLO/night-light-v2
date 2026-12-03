package fr.mprnl.nightlight.deck

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Cerveau du deck : tient l'état affiché, traduit les gestes en commandes et
 * applique les états reçus. Aucune commande n'est renvoyée en démo.
 */
class DeckController(
    context: Context,
    private val view: DeckView,
    private val onOpenSettings: () -> Unit,
    private val onStateChanged: (DeckState) -> Unit = {},
) : RemoteClient.Listener, DeckView.Listener {

    private val store = SettingsStore(context)
    private val handler = Handler(Looper.getMainLooper())
    private val client = RemoteClient(this)

    private var state = DeckState()
    private var demo = false
    private var boostHeld = false
    private var boostReleasedAt = 0L
    private var lastIntensityAt = 0L
    private var lastFlashesAt = 0L
    private var lastIntensitySentAt = 0L
    private var lastFlashesSentAt = 0L
    private var lastIntensitySent: Float? = null
    private var lastFlashesSent: Float? = null

    private val renewBoost = object : Runnable {
        override fun run() {
            if (!boostHeld || demo) return
            sendBoost(true)
            state = if (state.boostUntil <= System.currentTimeMillis()) {
                state.copy(boostUntil = System.currentTimeMillis() + RemoteProtocol.BOOST_SEC * 1000L)
            } else {
                state
            }
            render()
            handler.postDelayed(this, BOOST_RENEW_MS)
        }
    }

    private val clearPreset = Runnable {
        state = state.copy(activePresetId = null)
        render()
    }

    init {
        view.listener = this
        view.state = state
    }

    val currentState: DeckState
        get() = state

    fun resume() {
        openLink()
    }

    fun pause() {
        releaseBoost(send = true)
        client.stop()
        if (!demo) {
            state = state.copy(connection = Connection.Offline)
            render()
        }
    }

    fun shutdown() {
        handler.removeCallbacksAndMessages(null)
        client.stop()
    }

    /** Enregistre les réglages saisis puis reconnecte immédiatement. */
    fun applyConfig(url: String, token: String, demoMode: Boolean) {
        store.serverUrl = normalizeServerUrl(url)
        store.token = token.trim()
        store.demoMode = demoMode
        openLink()
    }

    fun retry() {
        if (demo || !store.isConfigured()) {
            onOpenSettings()
            return
        }
        client.stop()
        state = state.copy(connection = Connection.Connecting, notice = "")
        render()
        client.connect(
            RemoteClient.Config(
                url = normalizeServerUrl(store.serverUrl),
                token = store.token,
            ),
        )
    }

    private fun openLink() {
        handler.removeCallbacks(renewBoost)
        lastIntensitySent = null
        lastFlashesSent = null
        if (store.demoMode || !store.isConfigured()) {
            enterDemo()
            return
        }
        val wasDemo = demo
        demo = false
        state = if (wasDemo) {
            DeckState(connection = Connection.Connecting, settings = state.settings)
        } else {
            state.copy(connection = Connection.Connecting, notice = "")
        }
        render()
        client.connect(
            RemoteClient.Config(
                url = normalizeServerUrl(store.serverUrl),
                token = store.token,
            ),
        )
    }

    private fun enterDemo() {
        demo = true
        client.stop()
        boostHeld = false
        state = DeckState(
            connection = Connection.Demo,
            settings = DeckSettings(),
            presets = DEMO_PRESETS,
            title = "Démo hors ligne",
            artist = "Aucun serveur connecté",
            mode = "DÉMO",
            autoLooks = true,
            notice = if (store.token.isBlank()) "Jeton absent : mode démo" else "",
        )
        render()
    }

    /* ------------------------------------------------------------- gestes */

    override fun onBoost(active: Boolean) {
        if (active) {
            if (state.settings.noflash) return
            boostHeld = true
            state = state.copy(boostUntil = System.currentTimeMillis() + RemoteProtocol.BOOST_SEC * 1000L)
            sendBoost(true)
            handler.removeCallbacks(renewBoost)
            handler.postDelayed(renewBoost, BOOST_RENEW_MS)
            render()
            return
        }
        boostReleasedAt = System.currentTimeMillis()
        releaseBoost(send = true)
        render()
    }

    override fun onPreset(id: String) {
        val preset = state.presets.firstOrNull { it.id == id } ?: return
        handler.removeCallbacks(clearPreset)
        state = state.copy(activePresetId = id)
        if (!preset.hold) {
            handler.postDelayed(clearPreset, PRESET_ECHO_MS)
        }
        if (!demo) {
            client.send(RemoteProtocol.command("dmx-preset") { put("id", id) })
        }
        render()
    }

    override fun onToggle(field: ToggleField, value: Boolean) {
        if (field == ToggleField.Noflash && value) releaseBoost(send = true)
        val settings = when (field) {
            ToggleField.Blackout -> state.settings.copy(blackout = value)
            ToggleField.Reduced -> state.settings.copy(reduced = value)
            ToggleField.Noflash -> state.settings.copy(noflash = value)
        }
        state = state.copy(settings = settings)
        sendSettings(
            when (field) {
                ToggleField.Blackout -> SettingsPatch(blackout = value)
                ToggleField.Reduced -> SettingsPatch(reduced = value)
                ToggleField.Noflash -> SettingsPatch(noflash = value)
            },
        )
        render()
    }

    override fun onSlider(field: SliderField, value: Float) {
        val clamped = value.coerceIn(0f, 1.5f)
        val now = System.currentTimeMillis()
        val settings = when (field) {
            SliderField.Intensity -> state.settings.copy(intensity = clamped)
            SliderField.Flashes -> state.settings.copy(flashes = clamped)
        }
        state = state.copy(settings = settings)
        when (field) {
            SliderField.Intensity -> {
                lastIntensityAt = now
                if (now - lastIntensitySentAt >= SLIDER_SEND_MS) {
                    lastIntensitySentAt = now
                    sendSettings(SettingsPatch(intensity = clamped))
                }
            }
            SliderField.Flashes -> {
                lastFlashesAt = now
                if (now - lastFlashesSentAt >= SLIDER_SEND_MS) {
                    lastFlashesSentAt = now
                    sendSettings(SettingsPatch(flashes = clamped))
                }
            }
        }
        render()
    }

    override fun onSliderEnd(field: SliderField) {
        val settings = state.settings
        when (field) {
            SliderField.Intensity -> {
                val previous = lastIntensitySent
                if (previous == null || abs(previous - settings.intensity) > 0.004f) {
                    sendSettings(SettingsPatch(intensity = settings.intensity))
                }
            }
            SliderField.Flashes -> {
                val previous = lastFlashesSent
                if (previous == null || abs(previous - settings.flashes) > 0.004f) {
                    sendSettings(SettingsPatch(flashes = settings.flashes))
                }
            }
        }
    }

    override fun onSettings() {
        onOpenSettings()
    }

    override fun onRetry() {
        retry()
    }

    /* -------------------------------------------------------------- réseau */

    override fun onConnection(connection: Connection, detail: String) {
        if (demo) return
        state = state.copy(connection = connection, notice = detail)
        if (connection == Connection.Connected) {
            if (System.currentTimeMillis() - state.lastStateAt > SHOW_STALE_MS) {
                state = state.copy(lastStateAt = 0L)
            }
            client.sendHello()
        }
        render()
    }

    override fun onRemoteUpdate(update: RemoteUpdate) {
        val now = System.currentTimeMillis()
        val settings = update.settings?.let { patch ->
            patch.copy(
                intensity = patch.intensity?.takeUnless { now - lastIntensityAt < LOCAL_GRACE_MS },
                flashes = patch.flashes?.takeUnless { now - lastFlashesAt < LOCAL_GRACE_MS },
            ).applyTo(state.settings)
        } ?: state.settings

        val boostUntil = when {
            boostHeld -> state.boostUntil
            now - boostReleasedAt < RELEASE_GRACE_MS -> 0L
            update.boostUntil == null -> state.boostUntil
            update.boostUntil <= now -> 0L
            else -> update.boostUntil
        }

        state = state.copy(
            connection = Connection.Connected,
            settings = settings,
            presets = update.presets ?: state.presets,
            title = update.title ?: state.title,
            artist = update.artist ?: state.artist,
            mode = update.mode ?: state.mode,
            autoLooks = update.autoLooks ?: state.autoLooks,
            boostUntil = boostUntil,
            activePresetId = update.activePresetId ?: state.activePresetId,
            lastStateAt = now,
        )
        if (settings.noflash && boostHeld) releaseBoost(send = true)
        render()
    }

    /* ------------------------------------------------------------- sortie */

    private fun releaseBoost(send: Boolean) {
        boostReleasedAt = System.currentTimeMillis()
        if (!boostHeld) return
        boostHeld = false
        handler.removeCallbacks(renewBoost)
        state = state.copy(boostUntil = 0L)
        if (send) sendBoost(false)
    }

    private fun sendBoost(active: Boolean) {
        if (demo) return
        client.send(
            RemoteProtocol.command("strobe-boost") {
                put("active", active)
                if (active) put("durationSec", RemoteProtocol.BOOST_SEC)
            },
        )
    }

    private fun sendSettings(patch: SettingsPatch) {
        if (demo) return
        val body = JSONObject()
        patch.intensity?.let { body.put("intensity", round2(it)) }
        patch.flashes?.let { body.put("flashes", round2(it)) }
        patch.reduced?.let { body.put("reduced", it) }
        patch.noflash?.let { body.put("noflash", it) }
        patch.blackout?.let { body.put("blackout", it) }
        if (body.length() == 0) return
        val sent = client.send(RemoteProtocol.command("set-settings") { put("patch", body) })
        if (!sent) return
        patch.intensity?.let { lastIntensitySent = it }
        patch.flashes?.let { lastFlashesSent = it }
    }

    private fun render() {
        view.state = state
        view.invalidate()
        onStateChanged(state)
    }

    private fun round2(value: Float): Double = (value * 100.0).roundToInt() / 100.0

    private companion object {
        const val BOOST_RENEW_MS = 2_000L
        const val PRESET_ECHO_MS = 1_400L
        const val SLIDER_SEND_MS = 55L
        const val LOCAL_GRACE_MS = 450L
        const val RELEASE_GRACE_MS = 900L
        const val SHOW_STALE_MS = 5_000L

        val DEMO_PRESETS = listOf(
            PresetPad("demo-orange", "ORANGE", hold = true),
            PresetPad("demo-cyan", "CYAN", hold = false),
            PresetPad("demo-sweep", "BALAYAGE", hold = false),
            PresetPad("demo-strobe", "STROBE", hold = false),
            PresetPad("demo-face", "FACE", hold = true),
            PresetPad("demo-cold", "FROID", hold = false),
        )
    }
}
