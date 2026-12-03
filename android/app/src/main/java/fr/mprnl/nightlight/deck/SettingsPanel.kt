package fr.mprnl.nightlight.deck

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.graphics.drawable.StateListDrawable
import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Space
import android.widget.Switch
import android.widget.TextView

/**
 * Réglages plein écran : adresse, jeton masqué, démo et test de connexion.
 *
 * Construit en Views classiques pour rester lisible sans dépendance de thème.
 * Le jeton n'est affiché qu'à la demande et vit dans SharedPreferences.
 */
@SuppressLint("SetTextI18n")
class SettingsPanel(context: Context) : FrameLayout(context) {

    data class Values(val url: String, val token: String, val demo: Boolean)

    enum class Tone { Neutral, Busy, Good, Bad }

    var onApply: ((Values) -> Unit)? = null
    var onClose: (() -> Unit)? = null

    private val urlField: EditText
    private val tokenField: EditText
    private val tokenToggle: TextView
    private val demoSwitch: Switch
    private val statusView: TextView

    private var tokenVisible = false

    init {
        isClickable = true
        setBackgroundColor(C.bg)
        val scroll = ScrollView(context).apply {
            isFillViewport = true
            overScrollMode = View.OVER_SCROLL_NEVER
            clipToPadding = false
        }
        addView(scroll, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))

        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(18), dp(22), dp(44))
        }
        scroll.addView(column, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))

        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        column.addView(header, matchWidth())
        header.addView(
            TextView(context).apply {
                text = "Réglages"
                setTextColor(C.text)
                textSize = 29f
                typeface = Typeface.create("sans-serif-light", Typeface.NORMAL)
                letterSpacing = 0f
            },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
        )
        val close = TextView(context).apply {
            text = "FERMER"
            setTextColor(C.cyan)
            textSize = 10f
            letterSpacing = 0.14f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(10), dp(14), dp(10))
            background = RippleDrawable(
                ColorStateList.valueOf(alpha(C.cyan, 45)),
                rounded(C.chip, 10f, C.line),
                null,
            )
            isClickable = true
            setOnClickListener { onClose?.invoke() }
        }
        header.addView(close, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))

        column.addView(
            TextView(context).apply {
                text = "NIGHT LIGHT · DECK DE LUMIÈRE"
                setTextColor(C.muted)
                textSize = 9f
                letterSpacing = 0.18f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                setPadding(0, dp(6), 0, dp(16))
            },
            matchWidth(),
        )

        val card = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(C.card, 20f, C.line)
            setPadding(dp(18), dp(18), dp(18), dp(18))
        }
        column.addView(card, matchWidth())

        card.addView(sectionLabel("SERVEUR"))
        urlField = field("wss://main.mprnl.fr/nightlight/api/remote", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
        urlField.imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_NEXT
        card.addView(urlField, fieldParams(top = 8))
        card.addView(
            helper("URL WebSocket complète, par défaut sur main.mprnl.fr."),
            matchWidth(),
        )

        card.addView(sectionLabel("JETON D'ACCÈS", top = 18))
        val tokenRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        card.addView(tokenRow, fieldParams(top = 8))
        tokenField = field("Bearer token", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        tokenField.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        tokenField.transformationMethod = PasswordTransformationMethod.getInstance()
        tokenRow.addView(tokenField, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        tokenToggle = TextView(context).apply {
            text = "VOIR"
            setTextColor(C.cyan)
            textSize = 9.5f
            letterSpacing = 0.1f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setPadding(dp(13), 0, dp(13), 0)
            background = RippleDrawable(
                ColorStateList.valueOf(alpha(C.cyan, 40)),
                rounded(C.chip, 12f, C.line),
                null,
            )
            isClickable = true
            setOnClickListener { toggleTokenVisibility() }
        }
        tokenRow.addView(
            tokenToggle,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(50)).apply {
                marginStart = dp(8)
            },
        )
        card.addView(
            helper("Stocké sur cet appareil, jamais journalisé ni affiché par défaut."),
            matchWidth(),
        )

        val demoRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(20), 0, 0)
        }
        card.addView(demoRow, matchWidth())
        val demoTexts = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        demoRow.addView(demoTexts, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        demoTexts.addView(
            TextView(context).apply {
                text = "MODE DÉMO"
                setTextColor(C.text)
                textSize = 11f
                letterSpacing = 0.1f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            },
            matchWidth(),
        )
        demoTexts.addView(
            TextView(context).apply {
                text = "État factice, aucun réseau sollicité."
                setTextColor(C.faint)
                textSize = 10f
                setPadding(0, dp(3), 0, 0)
            },
            matchWidth(),
        )
        demoSwitch = Switch(context).apply {
            showText = false
            isClickable = true
            thumbTintList = ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                intArrayOf(C.amberBright, C.faint),
            )
            trackTintList = ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                intArrayOf(alpha(C.amber, 110), C.track),
            )
        }
        demoRow.addView(
            demoSwitch,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginStart = dp(14)
            },
        )

        statusView = TextView(context).apply {
            textSize = 10.5f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }
        column.addView(
            statusView,
            matchWidth().apply { topMargin = dp(16) },
        )

        val connect = Button(context).apply {
            text = "ENREGISTRER ET CONNECTER"
            isAllCaps = false
            textSize = 11.5f
            letterSpacing = 0.08f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(C.ink)
            background = RippleDrawable(
                ColorStateList.valueOf(alpha(Color.BLACK, 55)),
                rounded(C.amber, 14f),
                null,
            )
            minHeight = 0
            minimumHeight = 0
            setPadding(dp(10), dp(16), dp(10), dp(16))
            stateListAnimator = null
            isAllCaps = false
            setOnClickListener { apply() }
        }
        column.addView(
            connect,
            matchWidth().apply { topMargin = dp(14) },
        )

        column.addView(
            TextView(context).apply {
                text = "Le bouton enregistre l'adresse et le jeton, puis reconnecte le deck. " +
                    "En cas d'échec, la reconnexion automatique reprend avec un délai croissant."
                setTextColor(C.faint)
                textSize = 10f
                setLineSpacing(dp(3).toFloat(), 1f)
                setPadding(0, dp(12), 0, 0)
            },
            matchWidth(),
        )

        column.addView(
            TextView(context).apply {
                text = "Night Light Deck 1.0 · protocole 1"
                setTextColor(C.faint)
                textSize = 9f
                letterSpacing = 0.08f
                setPadding(0, dp(26), 0, 0)
            },
            matchWidth(),
        )

        setStatus("Prêt à configurer", Tone.Neutral)
    }

    fun bind(url: String, token: String, demo: Boolean) {
        urlField.setText(url)
        tokenField.setText(token)
        demoSwitch.isChecked = demo
        setStatus("Prêt à configurer", Tone.Neutral)
    }

    fun setStatus(text: String, tone: Tone) {
        val color = when (tone) {
            Tone.Neutral -> C.muted
            Tone.Busy -> C.amber
            Tone.Good -> C.cyan
            Tone.Bad -> C.red
        }
        statusView.text = text
        statusView.setTextColor(color)
        statusView.background = rounded(alpha(color, if (tone == Tone.Neutral) 10 else 20), 12f, alpha(color, 60))
    }

    private fun apply() {
        val url = normalizeServerUrl(urlField.text.toString())
        val token = tokenField.text.toString().trim()
        val demo = demoSwitch.isChecked
        if (!demo) {
            if (url.isBlank() || token.isBlank()) {
                setStatus("Adresse et jeton requis hors démo", Tone.Bad)
                return
            }
        }
        urlField.setText(url)
        onApply?.invoke(Values(url, token, demo))
        setStatus(if (demo) "Mode démo actif" else "Connexion en cours…", if (demo) Tone.Neutral else Tone.Busy)
    }

    private fun toggleTokenVisibility() {
        tokenVisible = !tokenVisible
        if (tokenVisible) {
            tokenField.transformationMethod = null
            tokenField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            tokenToggle.text = "MASQUER"
        } else {
            tokenField.transformationMethod = PasswordTransformationMethod.getInstance()
            tokenField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            tokenToggle.text = "VOIR"
        }
        tokenField.setSelection(tokenField.text.length)
    }

    private fun sectionLabel(text: String, top: Int = 0): TextView =
        TextView(context).apply {
            this.text = text
            setTextColor(C.muted)
            textSize = 9f
            letterSpacing = 0.16f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setPadding(0, dp(top), 0, 0)
        }

    private fun helper(text: String): TextView =
        TextView(context).apply {
            this.text = text
            setTextColor(C.faint)
            textSize = 9.5f
            setLineSpacing(dp(2).toFloat(), 1f)
            setPadding(0, dp(7), 0, 0)
        }

    private fun field(hintText: String, input: Int): EditText =
        EditText(context).apply {
            hint = hintText
            inputType = input
            setTextColor(C.text)
            setHintTextColor(C.faint)
            textSize = 14.5f
            typeface = Typeface.create("sans-serif", Typeface.NORMAL)
            background = fieldBackground()
            setPadding(dp(14), dp(13), dp(14), dp(13))
            isSingleLine = true
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            setSelectAllOnFocus(false)
        }

    private fun fieldBackground(): StateListDrawable {
        val drawable = StateListDrawable()
        drawable.addState(
            intArrayOf(android.R.attr.state_focused),
            rounded(C.field, 12f, alpha(C.amber, 170)),
        )
        drawable.addState(intArrayOf(), rounded(C.field, 12f, C.line))
        return drawable
    }

    private fun rounded(fill: Int, radiusDp: Float, border: Int? = null): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(fill)
            cornerRadius = dp(radiusDp.toInt()).toFloat()
            if (border != null) {
                setStroke(dp(1), border)
            }
        }

    private fun matchWidth(): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)

    private fun fieldParams(top: Int): LinearLayout.LayoutParams =
        matchWidth().apply { topMargin = dp(top) }

    private fun dp(value: Int): Int = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP,
        value.toFloat(),
        resources.displayMetrics,
    ).toInt()

    private fun alpha(color: Int, alpha: Int): Int =
        (alpha.coerceIn(0, 255) shl 24) or (color and 0x00FFFFFF)

    private object C {
        val bg = 0xFF05070A.toInt()
        val card = 0xFF0B1118.toInt()
        val field = 0xFF0E151C.toInt()
        val chip = 0xFF0C1319.toInt()
        val track = 0xFF1A242E.toInt()
        val line = 0xFF24313D.toInt()
        val text = 0xFFF2EFE7.toInt()
        val muted = 0xFF97A5B1.toInt()
        val faint = 0xFF5B6874.toInt()
        val amber = 0xFFFFB648.toInt()
        val amberBright = 0xFFFFD28A.toInt()
        val cyan = 0xFF4FD8E8.toInt()
        val red = 0xFFFF6B57.toInt()
        val ink = 0xFF1B1205.toInt()
    }
}
