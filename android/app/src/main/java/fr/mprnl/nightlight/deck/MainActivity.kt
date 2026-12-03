package fr.mprnl.nightlight.deck

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.window.OnBackInvokedDispatcher
import android.widget.FrameLayout

/**
 * Écran unique du deck.
 *
 * Le système reste en immersion : la projection et le deck n'ont pas de barres
 * qui brillent. Les encarts système (découpe, gestes, clavier) sont appliqués en
 * marge pour ne jamais passer sous un pad.
 */
class MainActivity : Activity() {

    private lateinit var root: FrameLayout
    private lateinit var deckView: DeckView
    private lateinit var controller: DeckController
    private lateinit var store: SettingsStore
    private var settingsPanel: SettingsPanel? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        root = FrameLayout(this).apply { setBackgroundColor(0xFF05070A.toInt()) }
        deckView = DeckView(this)
        root.addView(
            deckView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        store = SettingsStore(this)
        controller = DeckController(
            context = this,
            view = deckView,
            onOpenSettings = ::showSettings,
            onStateChanged = ::updateSettingsStatus,
        )
        setContentView(root)
        applyInsets()
        enterImmersive()
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
            ) {
                if (settingsPanel != null) hideSettings() else finish()
            }
        }
        if (!store.isConfigured() && !store.demoMode) {
            root.post { if (settingsPanel == null) showSettings() }
        }
    }

    override fun onResume() {
        super.onResume()
        enterImmersive()
        controller.resume()
    }

    override fun onPause() {
        controller.pause()
        super.onPause()
    }

    override fun onDestroy() {
        controller.shutdown()
        super.onDestroy()
    }

    @SuppressLint("GestureBackNavigation")
    @Deprecated("Compatibilité avec les versions antérieures au back prédictif")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (settingsPanel != null) {
            hideSettings()
            return
        }
        super.onBackPressed()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) enterImmersive()
    }

    private fun showSettings() {
        if (settingsPanel != null) return
        val panel = SettingsPanel(this)
        panel.bind(store.serverUrl, store.token, store.demoMode)
        panel.onClose = { hideSettings() }
        panel.onApply = { values ->
            controller.applyConfig(values.url, values.token, values.demo)
        }
        settingsPanel = panel
        root.addView(
            panel,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        panel.alpha = 0f
        panel.animate().alpha(1f).setDuration(180L).start()
        updateSettingsStatus(controller.currentState)
    }

    private fun hideSettings() {
        val panel = settingsPanel ?: return
        settingsPanel = null
        panel.findFocus()?.clearFocus()
        val keyboard = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        keyboard?.hideSoftInputFromWindow(panel.windowToken, 0)
        root.removeView(panel)
        enterImmersive()
    }

    private fun updateSettingsStatus(state: DeckState) {
        val panel = settingsPanel ?: return
        when (state.connection) {
            Connection.Demo -> panel.setStatus(
                state.notice.ifBlank { "Mode démo actif, aucun réseau" },
                SettingsPanel.Tone.Neutral,
            )
            Connection.Connecting -> panel.setStatus("Connexion en cours…", SettingsPanel.Tone.Busy)
            Connection.Connected -> panel.setStatus(
                if (state.lastStateAt == 0L) "Connecté · show en attente" else "Connecté · show actif",
                SettingsPanel.Tone.Good,
            )
            Connection.Offline -> panel.setStatus(
                "Serveur injoignable, reconnexion automatique",
                SettingsPanel.Tone.Bad,
            )
            Connection.AuthError -> panel.setStatus(
                "Jeton refusé par le serveur",
                SettingsPanel.Tone.Bad,
            )
        }
    }

    private fun applyInsets() {
        root.setOnApplyWindowInsetsListener { view, insets ->
            val left: Int
            val top: Int
            val right: Int
            val bottom: Int
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(
                    WindowInsets.Type.systemBars() or
                        WindowInsets.Type.displayCutout() or
                        WindowInsets.Type.ime(),
                )
                left = bars.left
                top = bars.top
                right = bars.right
                bottom = bars.bottom
            } else {
                @Suppress("DEPRECATION")
                left = insets.systemWindowInsetLeft
                @Suppress("DEPRECATION")
                top = insets.systemWindowInsetTop
                @Suppress("DEPRECATION")
                right = insets.systemWindowInsetRight
                @Suppress("DEPRECATION")
                bottom = insets.systemWindowInsetBottom
            }
            view.setPadding(left, top, right, bottom)
            insets
        }
        root.requestApplyInsets()
    }

    @Suppress("DEPRECATION")
    private fun enterImmersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.apply {
                hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
            return
        }
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            )
    }
}
