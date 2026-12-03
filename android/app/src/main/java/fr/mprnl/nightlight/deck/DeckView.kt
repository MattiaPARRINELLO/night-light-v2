package fr.mprnl.nightlight.deck

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import android.util.AttributeSet
import android.util.TypedValue
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

enum class ToggleField { Blackout, Reduced, Noflash }

enum class SliderField { Intensity, Flashes }

/**
 * Deck de lumière dessiné au Canvas.
 *
 * Tout est peint à la main pour garder une seule direction visuelle, en mode
 * portrait comme en paysage. Les zones tactiles sont les mêmes rectangles que
 * ceux dessinés : aucun décalage entre ce qu'on voit et ce qu'on touche.
 */
class DeckView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : View(context, attrs) {

    interface Listener {
        fun onBoost(active: Boolean)
        fun onPreset(id: String)
        fun onToggle(field: ToggleField, value: Boolean)
        fun onSlider(field: SliderField, value: Float)
        fun onSliderEnd(field: SliderField)
        fun onSettings()
        fun onRetry()
    }

    var state: DeckState = DeckState()
        set(value) {
            val previousCount = field.presets.size
            field = value
            if (contentReady && value.presets.size != previousCount) layoutPresets()
            invalidate()
        }

    var listener: Listener? = null

    private val content = RectF()
    private val topBar = RectF()
    private val boostRect = RectF()
    private val presetArea = RectF()
    private val settingsRect = RectF()
    private val statusRect = RectF()
    private val autoRect = RectF()
    private val brandRect = RectF()
    private val titleRect = RectF()
    private val toggleRects = List(3) { RectF() }
    private val sliderRects = List(2) { RectF() }
    private val presetRects = ArrayList<RectF>()
    private var presetScroll = 0f
    private var presetMinScroll = 0f
    private var presetColumns = 2
    private var presetPadHeight = 0f
    private var landscape = false
    private var contentReady = false

    private var mode = TouchMode.None
    private var downX = 0f
    private var downY = 0f
    private var scrollStart = 0f
    private var scrollMoved = false
    private var presetIndex = -1
    private var pressedPreset = -1
    private var pressedToggle = -1
    private var pressedSlider = -1
    private var pressedBoost = false
    private var pressedSettings = false
    private var pressedStatus = false
    private var animationUntil = 0L

    private val touchSlop = context.resources.displayMetrics.density * 8f

    private val panelRadius = dp(18f)
    private val padRadius = dp(14f)

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val brandPaint = textPaint("sans-serif-medium", 11.5f, C.text)
    private val brandAccentPaint = textPaint("sans-serif-medium", 11.5f, C.amber)
    private val titlePaint = textPaint("sans-serif-medium", 18f, C.text)
    private val artistPaint = textPaint("sans-serif", 10.5f, C.muted)
    private val statusPaint = textPaint("sans-serif-medium", 9f, C.text)
    private val autoPaint = textPaint("sans-serif-medium", 8.5f, C.muted)
    private val labelPaint = textPaint("sans-serif-medium", 9.5f, C.muted)
    private val padNamePaint = textPaint("sans-serif-medium", 14f, C.text)
    private val padHoldPaint = textPaint("sans-serif-medium", 8f, C.amber)
    private val boostPaint = textPaint("sans-serif-medium", 27f, C.amberBright)
    private val boostSubPaint = textPaint("sans-serif-medium", 8.5f, C.muted)
    private val sliderLabelPaint = textPaint("sans-serif-medium", 10f, C.muted)
    private val sliderValuePaint = textPaint("sans-serif-light", 21f, C.text)
    private val togglePaint = textPaint("sans-serif-medium", 9.5f, C.text)
    private val toggleSubPaint = textPaint("sans-serif-medium", 7.5f, C.muted)
    private val emptyTitlePaint = textPaint("sans-serif-medium", 14f, C.text)
    private val emptySubPaint = textPaint("sans-serif", 10.5f, C.muted)

    private var backgroundShader: LinearGradient? = null
    private var amberGlow: RadialGradient? = null
    private var cyanGlow: RadialGradient? = null

    init {
        isClickable = true
        isFocusable = true
        setLayerType(LAYER_TYPE_HARDWARE, null)
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        backgroundShader = LinearGradient(
            0f,
            0f,
            0f,
            h.toFloat(),
            intArrayOf(C.bgTop, C.bgMid, C.bgBottom),
            null,
            Shader.TileMode.CLAMP,
        )
        amberGlow = RadialGradient(
            w * 0.12f,
            h * 0.92f,
            max(w, h) * 0.78f,
            intArrayOf(alpha(C.amber, 26), alpha(C.amber, 8), Color.TRANSPARENT),
            floatArrayOf(0f, 0.45f, 1f),
            Shader.TileMode.CLAMP,
        )
        cyanGlow = RadialGradient(
            w * 0.94f,
            h * 0.06f,
            max(w, h) * 0.62f,
            intArrayOf(alpha(C.cyan, 18), alpha(C.cyan, 5), Color.TRANSPARENT),
            floatArrayOf(0f, 0.5f, 1f),
            Shader.TileMode.CLAMP,
        )
        layoutDeck(w, h)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (!contentReady) return
        val now = System.currentTimeMillis()

        paint.alpha = 255
        paint.shader = backgroundShader
        paint.style = Paint.Style.FILL
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
        paint.shader = amberGlow
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
        paint.shader = cyanGlow
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
        paint.shader = null

        drawTopBar(canvas, now)
        drawBoost(canvas, now)
        drawToggles(canvas)
        drawSliders(canvas)
        drawPresets(canvas, now)

        if (now < animationUntil || state.connection == Connection.Connecting ||
            pressedBoost || state.boostUntil > now
        ) {
            postInvalidateOnAnimation()
        }
    }

    /* ------------------------------------------------------------- layout */

    private fun layoutDeck(width: Int, height: Int) {
        val left = paddingLeft + dp(16f)
        val top = paddingTop + dp(8f)
        val right = width - paddingRight - dp(16f)
        val bottom = height - paddingBottom - dp(10f)
        if (right <= left || bottom <= top) {
            contentReady = false
            return
        }
        content.set(left, top, right, bottom)
        landscape = content.width() > content.height() * 1.25f
        if (landscape) {
            layoutLandscape()
        } else {
            layoutPortrait()
        }
        layoutPresets()
        contentReady = true
    }

    private fun layoutPortrait() {
        val w = content.width()
        val h = content.height()
        val topBarHeight = dp(74f)
        topBar.set(content.left, content.top, content.right, content.top + topBarHeight)
        layoutTopBar(portrait = true)

        val gap = dp(12f)
        val toggleHeight = dp(54f)
        val sliderBlockHeight = dp(62f)
        val sliderGap = dp(8f)
        val minPresets = dp(78f)
        val fixed = topBarHeight + gap + toggleHeight + gap + sliderBlockHeight * 2 + sliderGap + gap + minPresets
        val desiredBoost = (h * 0.27f).coerceIn(dp(140f), dp(230f))
        val boostHeight = min(desiredBoost, max(dp(112f), h - fixed + desiredBoost))
        var y = topBar.bottom + gap
        boostRect.set(content.left, y, content.right, y + boostHeight)
        y = boostRect.bottom + gap

        val toggleGap = dp(10f)
        val toggleWidth = (w - toggleGap * 2f) / 3f
        for (index in 0 until 3) {
            val left = content.left + index * (toggleWidth + toggleGap)
            toggleRects[index].set(left, y, left + toggleWidth, y + toggleHeight)
        }
        y += toggleHeight + gap

        for (index in 0 until 2) {
            sliderRects[index].set(content.left, y, content.right, y + sliderBlockHeight)
            y += sliderBlockHeight + if (index == 0) sliderGap else 0f
        }
        y += gap
        presetArea.set(content.left, y, content.right, content.bottom)
    }

    private fun layoutLandscape() {
        val topBarHeight = dp(50f)
        topBar.set(content.left, content.top, content.right, content.top + topBarHeight)
        layoutTopBar(portrait = false)

        val gap = dp(12f)
        val columnGap = dp(14f)
        val leftWidth = content.width() * 0.41f
        val top = topBar.bottom + gap
        val left = RectF(content.left, top, content.left + leftWidth, content.bottom)
        val right = RectF(content.left + leftWidth + columnGap, top, content.right, content.bottom)

        val sliderBlockHeight = dp(56f)
        val sliderGap = dp(8f)
        val slidersHeight = sliderBlockHeight * 2 + sliderGap
        val boostHeight = max(dp(96f), left.height() - slidersHeight - gap)
        boostRect.set(left.left, left.top, left.right, left.top + boostHeight)

        var y = boostRect.bottom + gap
        for (index in 0 until 2) {
            sliderRects[index].set(left.left, y, left.right, y + sliderBlockHeight)
            y += sliderBlockHeight + if (index == 0) sliderGap else 0f
        }

        val toggleGap = dp(8f)
        val toggleHeight = dp(56f)
        val toggleWidth = (right.width() - toggleGap * 2f) / 3f
        for (index in 0 until 3) {
            val leftToggle = right.left + index * (toggleWidth + toggleGap)
            toggleRects[index].set(leftToggle, top, leftToggle + toggleWidth, top + toggleHeight)
        }
        presetArea.set(right.left, top + toggleHeight + gap, right.right, content.bottom)
    }

    private fun layoutTopBar(portrait: Boolean) {
        if (portrait) {
            val rowOneTop = topBar.top + dp(2f)
            val side = dp(34f)
            settingsRect.set(topBar.right - side, rowOneTop, topBar.right, rowOneTop + side)
            val statusWidth = dp(92f)
            statusRect.set(settingsRect.left - dp(8f) - statusWidth, rowOneTop, settingsRect.left - dp(8f), rowOneTop + dp(28f))
            statusRect.offset(0f, (side - statusRect.height()) / 2f)
            val autoWidth = dp(64f)
            autoRect.set(statusRect.left - dp(6f) - autoWidth, statusRect.top, statusRect.left - dp(6f), statusRect.bottom)
            brandRect.set(topBar.left, rowOneTop, autoRect.left - dp(8f), rowOneTop + side)
            titleRect.set(topBar.left, topBar.top + dp(38f), topBar.right, topBar.bottom)
        } else {
            val rowTop = topBar.top + dp(8f)
            val side = dp(34f)
            settingsRect.set(topBar.right - side, rowTop, topBar.right, rowTop + side)
            val statusWidth = dp(92f)
            statusRect.set(settingsRect.left - dp(8f) - statusWidth, rowTop + dp(3f), settingsRect.left - dp(8f), rowTop + dp(31f))
            val autoWidth = dp(64f)
            autoRect.set(statusRect.left - dp(6f) - autoWidth, statusRect.top, statusRect.left - dp(6f), statusRect.bottom)
            brandRect.set(topBar.left, topBar.top, topBar.left + dp(96f), topBar.bottom)
            titleRect.set(brandRect.right + dp(12f), topBar.top, autoRect.left - dp(12f), topBar.bottom)
        }
    }

    private fun layoutPresets() {
        if (presetArea.height() <= 0f) {
            presetRects.clear()
            return
        }
        val areaWidth = presetArea.width()
        val count = state.presets.size
        presetColumns = when {
            landscape && areaWidth >= dp(560f) -> 4
            landscape -> 3
            areaWidth >= dp(560f) -> 3
            else -> 2
        }
        presetPadHeight = if (landscape) dp(56f) else dp(62f)
        val gap = dp(8f)
        val padWidth = (areaWidth - gap * (presetColumns - 1)) / presetColumns
        val gridTop = dp(26f)
        presetRects.clear()
        if (count == 0) {
            presetMinScroll = 0f
            presetScroll = 0f
            return
        }
        for (index in 0 until count) {
            val row = index / presetColumns
            val column = index % presetColumns
            val left = presetArea.left + column * (padWidth + gap)
            val top = presetArea.top + gridTop + row * (presetPadHeight + gap)
            presetRects.add(RectF(left, top, left + padWidth, top + presetPadHeight))
        }
        val rows = ceil(count / presetColumns.toFloat()).toInt()
        val contentHeight = gridTop + rows * presetPadHeight + (rows - 1) * gap + dp(4f)
        presetMinScroll = min(0f, presetArea.height() - contentHeight)
        presetScroll = presetScroll.coerceIn(presetMinScroll, 0f)
    }

    /* ------------------------------------------------------------ peinture */

    private fun drawTopBar(canvas: Canvas, now: Long) {
        if (pressedStatus) {
            paint.color = alpha(C.text, 10)
            canvas.drawRoundRect(statusRect, dp(10f), dp(10f), paint)
        }
        drawBrand(canvas)
        drawTrack(canvas)
        drawAuto(canvas)
        drawStatus(canvas, now)
        drawSettings(canvas)

        paint.color = alpha(C.amber, 34)
        canvas.drawRect(content.left, topBar.bottom, content.right, topBar.bottom + dp(1f), paint)
        paint.color = alpha(C.cyan, 34)
        canvas.drawRect(content.left, topBar.bottom, content.left + content.width() * 0.22f, topBar.bottom + dp(1f), paint)
    }

    private fun drawBrand(canvas: Canvas) {
        val size = if (landscape) 10.5f else 11f
        brandPaint.textSize = sp(size)
        brandAccentPaint.textSize = sp(size)
        val baseline = brandRect.centerY() - (brandPaint.fontMetrics.ascent + brandPaint.fontMetrics.descent) / 2f
        val spacing = dp(1.1f)
        val firstWidth = spacedWidth("NIGHT", brandPaint, spacing)
        var x = brandRect.left
        drawSpaced(canvas, "NIGHT", x, baseline, brandPaint, spacing)
        x += firstWidth + dp(5f)
        drawSpaced(canvas, "LIGHT", x, baseline, brandAccentPaint, spacing)
    }

    private fun drawTrack(canvas: Canvas) {
        val title = state.title.ifBlank {
            if (state.connection == Connection.Demo) "Démo hors ligne" else "En attente du show"
        }
        val modeLabel = modeLabel(state.mode)
        val artistParts = listOf(state.artist, modeLabel).filter { it.isNotBlank() }
        val artist = if (artistParts.isEmpty()) {
            if (state.connection == Connection.Connected) "Aucun état reçu" else state.notice
        } else {
            artistParts.joinToString(" · ")
        }

        if (landscape) {
            titlePaint.textSize = sp(15f)
            artistPaint.textSize = sp(9.5f)
            val titleBaseline = titleRect.centerY() - dp(2f)
            val artistBaseline = titleRect.centerY() + dp(12f)
            canvas.drawText(fit(title, titlePaint, titleRect.width()), titleRect.left, titleBaseline, titlePaint)
            if (artist.isNotBlank()) {
                canvas.drawText(fit(artist, artistPaint, titleRect.width()), titleRect.left, artistBaseline, artistPaint)
            }
            return
        }

        titlePaint.textSize = sp(18f)
        artistPaint.textSize = sp(10.5f)
        val titleBaseline = titleRect.top + dp(15f)
        val artistBaseline = titleRect.top + dp(31f)
        canvas.drawText(fit(title, titlePaint, titleRect.width()), titleRect.left, titleBaseline, titlePaint)
        if (artist.isNotBlank()) {
            canvas.drawText(fit(artist, artistPaint, titleRect.width()), titleRect.left, artistBaseline, artistPaint)
        }
    }

    private fun drawAuto(canvas: Canvas) {
        paint.style = Paint.Style.FILL
        paint.color = C.chip
        canvas.drawRoundRect(autoRect, dp(9f), dp(9f), paint)
        stroke.color = alpha(C.line, 180)
        stroke.strokeWidth = dp(1f)
        canvas.drawRoundRect(autoRect, dp(9f), dp(9f), stroke)

        autoPaint.textSize = sp(8.5f)
        val label = "AUTO"
        val value = when (state.autoLooks) {
            true -> "ON"
            false -> "OFF"
            null -> "?"
        }
        val valueColor = when (state.autoLooks) {
            true -> C.amberBright
            false -> C.muted
            null -> C.faint
        }
        val spacing = dp(0.5f)
        val labelWidth = spacedWidth(label, autoPaint, spacing)
        val valueWidth = autoPaint.measureText(value)
        val total = labelWidth + dp(4f) + valueWidth
        val x = autoRect.centerX() - total / 2f
        val baseline = autoRect.centerY() - (autoPaint.fontMetrics.ascent + autoPaint.fontMetrics.descent) / 2f
        autoPaint.color = C.muted
        drawSpaced(canvas, label, x, baseline, autoPaint, spacing)
        autoPaint.color = valueColor
        canvas.drawText(value, x + labelWidth + dp(4f), baseline, autoPaint)
    }

    private fun drawStatus(canvas: Canvas, now: Long) {
        val color = when (state.connection) {
            Connection.Demo -> C.amber
            Connection.Connecting -> C.amber
            Connection.Connected -> C.cyan
            Connection.Offline -> C.red
            Connection.AuthError -> C.red
        }
        val label = when (state.connection) {
            Connection.Demo -> "DÉMO"
            Connection.Connecting -> "CONNEXION"
            Connection.Connected -> "EN LIGNE"
            Connection.Offline -> "HORS LIGNE"
            Connection.AuthError -> "REFUSÉ"
        }

        paint.style = Paint.Style.FILL
        paint.color = C.chip
        canvas.drawRoundRect(statusRect, dp(9f), dp(9f), paint)
        stroke.color = alpha(color, 90)
        stroke.strokeWidth = dp(1f)
        canvas.drawRoundRect(statusRect, dp(9f), dp(9f), stroke)

        val dotColor = if (state.connection == Connection.Connecting) {
            val pulse = (0.5f + 0.5f * sin(now / 180.0)).toFloat()
            blend(C.amber, C.amberBright, pulse)
        } else {
            color
        }
        val dotRadius = dp(3f)
        statusPaint.textSize = sp(9f)
        val spacing = dp(0.5f)
        val labelWidth = spacedWidth(label, statusPaint, spacing)
        val total = dotRadius * 2 + dp(6f) + labelWidth
        val start = statusRect.centerX() - total / 2f
        paint.color = dotColor
        canvas.drawCircle(start + dotRadius, statusRect.centerY(), dotRadius, paint)
        statusPaint.color = color
        val baseline = statusRect.centerY() - (statusPaint.fontMetrics.ascent + statusPaint.fontMetrics.descent) / 2f
        drawSpaced(canvas, label, start + dotRadius * 2 + dp(6f), baseline, statusPaint, spacing)
    }

    private fun drawSettings(canvas: Canvas) {
        paint.style = Paint.Style.FILL
        paint.color = if (pressedSettings) C.panelPressed else C.panel
        canvas.drawRoundRect(settingsRect, dp(10f), dp(10f), paint)
        stroke.color = alpha(C.cyan, 55)
        stroke.strokeWidth = dp(1f)
        canvas.drawRoundRect(settingsRect, dp(10f), dp(10f), stroke)

        val cx = settingsRect.centerX()
        val cy = settingsRect.centerY()
        val half = dp(7f)
        stroke.color = C.cyan
        stroke.strokeWidth = dp(1.6f)
        stroke.strokeCap = Paint.Cap.ROUND
        for (index in -1..1) {
            val y = cy + index * dp(5f)
            canvas.drawLine(cx - half, y, cx + half, y, stroke)
            val knobX = cx + when (index) {
                -1 -> dp(2.5f)
                0 -> -dp(3f)
                else -> dp(1f)
            }
            paint.color = C.cyan
            canvas.drawCircle(knobX, y, dp(2f), paint)
        }
        stroke.strokeCap = Paint.Cap.BUTT
    }

    private fun drawBoost(canvas: Canvas, now: Long) {
        val disabled = state.settings.noflash
        val active = state.boostUntil > now
        val held = pressedBoost || active
        val accent = if (disabled) C.faint else C.amber
        val radius = panelRadius

        if (held && !disabled) {
            paint.alpha = 255
            paint.shader = RadialGradient(
                boostRect.centerX(),
                boostRect.centerY(),
                max(boostRect.width(), boostRect.height()) * 0.52f,
                intArrayOf(alpha(C.amber, 70), alpha(C.amber, 22), Color.TRANSPARENT),
                floatArrayOf(0f, 0.55f, 1f),
                Shader.TileMode.CLAMP,
            )
            canvas.drawRoundRect(boostRect, radius, radius, paint)
            paint.shader = null
        }

        val inset = if (pressedBoost && !disabled) dp(2f) else 0f
        val r = RectF(boostRect)
        r.inset(inset, inset)

        paint.style = Paint.Style.FILL
        paint.alpha = 255
        paint.shader = if (held && !disabled) {
            LinearGradient(
                r.left,
                r.top,
                r.right,
                r.bottom,
                intArrayOf(C.amberBright, C.amber, C.amberDark),
                null,
                Shader.TileMode.CLAMP,
            )
        } else {
            LinearGradient(
                r.left,
                r.top,
                r.right,
                r.bottom,
                intArrayOf(C.panelTop, C.panelBottom),
                null,
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRoundRect(r, radius, radius, paint)
        paint.shader = null

        stroke.color = if (held && !disabled) alpha(C.amberBright, 210) else alpha(accent, 70)
        stroke.strokeWidth = dp(1.2f)
        canvas.drawRoundRect(r, radius, radius, stroke)

        if (held && !disabled) {
            stroke.color = alpha(C.amberBright, 40)
            stroke.strokeWidth = dp(8f)
            canvas.drawRoundRect(r, radius, radius, stroke)
        }

        val ringCenterX = r.centerX()
        val ringCenterY = r.centerY() - dp(7f)
        val ringRadius = min(r.width(), r.height()) * 0.32f
        stroke.strokeWidth = dp(6f)
        stroke.color = if (held && !disabled) alpha(C.boostInk, 42) else alpha(accent, 38)
        canvas.drawCircle(ringCenterX, ringCenterY, ringRadius, stroke)

        val remaining = if (state.boostUntil > now) {
            ((state.boostUntil - now) / (RemoteProtocol.BOOST_SEC * 1000f)).coerceIn(0f, 1f)
        } else {
            0f
        }
        if (remaining > 0f && !disabled) {
            stroke.strokeWidth = dp(6f)
            stroke.strokeCap = Paint.Cap.ROUND
            stroke.color = if (held) C.boostInk else C.amberBright
            val box = RectF(
                ringCenterX - ringRadius,
                ringCenterY - ringRadius,
                ringCenterX + ringRadius,
                ringCenterY + ringRadius,
            )
            canvas.drawArc(box, -90f, 360f * remaining, false, stroke)
            stroke.strokeCap = Paint.Cap.BUTT
        }

        boostPaint.textSize = sp(if (landscape) 23f else 27f)
        boostPaint.color = when {
            disabled -> C.faint
            held -> C.boostInk
            else -> C.amberBright
        }
        val baseline = ringCenterY - (boostPaint.fontMetrics.ascent + boostPaint.fontMetrics.descent) / 2f
        canvas.drawText("BOOST", ringCenterX - boostPaint.measureText("BOOST") / 2f, baseline, boostPaint)

        val sub = when {
            disabled -> "SANS FLASH ACTIF"
            pressedBoost -> "RELÂCHER POUR COUPER"
            active -> "BOOST EN COURS"
            else -> "MAINTENIR · 8 S"
        }
        boostSubPaint.textSize = sp(8.5f)
        boostSubPaint.color = if (held && !disabled) alpha(C.boostInk, 190) else if (disabled) C.faint else C.muted
        val subWidth = spacedWidth(sub, boostSubPaint, dp(0.7f))
        val subBaseline = r.bottom - dp(20f)
        drawSpaced(canvas, sub, r.centerX() - subWidth / 2f, subBaseline, boostSubPaint, dp(0.7f))
    }

    private fun drawToggles(canvas: Canvas) {
        val labels = listOf("BLACKOUT", "RÉDUIT", "SANS FLASH")
        val values = listOf(state.settings.blackout, state.settings.reduced, state.settings.noflash)
        val accents = listOf(C.red, C.cyan, C.amber)
        for (index in 0 until 3) {
            drawToggle(
                canvas,
                toggleRects[index],
                labels[index],
                values[index],
                accents[index],
                pressedToggle == index,
            )
        }
    }

    private fun drawToggle(
        canvas: Canvas,
        rect: RectF,
        label: String,
        active: Boolean,
        accent: Int,
        pressed: Boolean,
    ) {
        val inset = if (pressed) dp(1.5f) else 0f
        val r = RectF(rect)
        r.inset(inset, inset)
        paint.style = Paint.Style.FILL
        paint.alpha = 255
        paint.shader = if (active) {
            LinearGradient(
                r.left,
                r.top,
                r.left,
                r.bottom,
                intArrayOf(blend(C.panelTop, accent, 0.28f), blend(C.panelBottom, accent, 0.16f)),
                null,
                Shader.TileMode.CLAMP,
            )
        } else {
            LinearGradient(
                r.left,
                r.top,
                r.left,
                r.bottom,
                intArrayOf(C.panelTop, C.panelBottom),
                null,
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRoundRect(r, padRadius, padRadius, paint)
        paint.shader = null
        stroke.color = if (active) alpha(accent, 150) else alpha(C.line, 150)
        stroke.strokeWidth = dp(1f)
        canvas.drawRoundRect(r, padRadius, padRadius, stroke)

        if (active) {
            paint.color = accent
            val bar = RectF(r.left + dp(10f), r.bottom - dp(4f), r.right - dp(10f), r.bottom - dp(2f))
            canvas.drawRoundRect(bar, dp(1f), dp(1f), paint)
        }

        togglePaint.textSize = sp(if (landscape) 8.5f else 9.5f)
        togglePaint.color = if (active) C.text else C.muted
        val labelWidth = spacedWidth(label, togglePaint, dp(0.6f))
        val labelBaseline = r.centerY() - dp(5f)
        drawSpaced(canvas, label, r.centerX() - labelWidth / 2f, labelBaseline, togglePaint, dp(0.6f))

        toggleSubPaint.textSize = sp(7.5f)
        toggleSubPaint.color = if (active) accent else C.faint
        val sub = if (active) "ACTIF" else "INACTIF"
        val subWidth = spacedWidth(sub, toggleSubPaint, dp(0.5f))
        val subBaseline = r.centerY() + dp(11f)
        drawSpaced(canvas, sub, r.centerX() - subWidth / 2f, subBaseline, toggleSubPaint, dp(0.5f))
    }

    private fun drawSliders(canvas: Canvas) {
        drawSlider(
            canvas,
            sliderRects[0],
            "INTENSITÉ",
            state.settings.intensity,
            C.amber,
            pressedSlider == 0,
        )
        drawSlider(
            canvas,
            sliderRects[1],
            "FLASHS",
            state.settings.flashes,
            C.cyan,
            pressedSlider == 1,
        )
    }

    private fun drawSlider(
        canvas: Canvas,
        rect: RectF,
        label: String,
        value: Float,
        accent: Int,
        pressed: Boolean,
    ) {
        sliderLabelPaint.textSize = sp(9.5f)
        val labelBaseline = rect.top + dp(13f)
        drawSpaced(canvas, label, rect.left, labelBaseline, sliderLabelPaint, dp(0.8f))

        val formatted = String.format(Locale.FRANCE, "%.2f", value)
        sliderValuePaint.textSize = sp(if (landscape) 19f else 21f)
        sliderValuePaint.color = C.text
        canvas.drawText(formatted, rect.right - sliderValuePaint.measureText(formatted), rect.top + dp(16f), sliderValuePaint)
        val unitPaint = sliderLabelPaint
        unitPaint.color = C.faint
        unitPaint.textSize = sp(8.5f)
        val unit = "sur 1,5"
        canvas.drawText(
            unit,
            rect.right - sliderValuePaint.measureText(formatted) - dp(5f) - unitPaint.measureText(unit),
            rect.top + dp(15f),
            unitPaint,
        )

        val trackHeight = dp(24f)
        val track = RectF(rect.left, rect.bottom - trackHeight - dp(3f), rect.right, rect.bottom - dp(3f))
        val centerY = track.centerY()
        paint.style = Paint.Style.FILL
        paint.color = C.track
        canvas.drawRoundRect(track, trackHeight / 2f, trackHeight / 2f, paint)
        stroke.color = alpha(C.line, 170)
        stroke.strokeWidth = dp(1f)
        canvas.drawRoundRect(track, trackHeight / 2f, trackHeight / 2f, stroke)

        val innerPadding = dp(13f)
        val usable = max(1f, track.width() - innerPadding * 2f)
        val fraction = (value / 1.5f).coerceIn(0f, 1f)
        val thumbX = track.left + innerPadding + usable * fraction

        for (tick in listOf(0.5f, 1f)) {
            val x = track.left + innerPadding + usable * (tick / 1.5f)
            paint.color = alpha(C.text, 13)
            canvas.drawRect(x - dp(0.5f), centerY - dp(4f), x + dp(0.5f), centerY + dp(4f), paint)
        }

        if (fraction > 0f) {
            val fill = RectF(track.left + dp(3f), track.top + dp(3f), thumbX, track.bottom - dp(3f))
            paint.alpha = 255
            paint.shader = LinearGradient(
                fill.left,
                fill.top,
                fill.right,
                fill.top,
                intArrayOf(alpha(accent, 90), accent),
                null,
                Shader.TileMode.CLAMP,
            )
            canvas.drawRoundRect(fill, (track.height() - dp(6f)) / 2f, (track.height() - dp(6f)) / 2f, paint)
            paint.shader = null
        }

        val thumbRadius = if (pressed) dp(14f) else dp(12f)
        paint.color = C.bgBottom
        canvas.drawCircle(thumbX, centerY, thumbRadius + dp(2f), paint)
        paint.color = if (pressed) accent else blend(accent, C.text, 0.25f)
        canvas.drawCircle(thumbX, centerY, thumbRadius, paint)
        paint.color = alpha(C.bgBottom, 210)
        canvas.drawCircle(thumbX, centerY, thumbRadius * 0.34f, paint)
    }

    private fun drawPresets(canvas: Canvas, now: Long) {
        if (presetArea.height() <= dp(10f)) return
        val count = state.presets.size
        labelPaint.textSize = sp(9.5f)
        labelPaint.color = C.muted
        val baseline = presetArea.top + dp(13f)
        drawSpaced(canvas, "PRESETS DMX", presetArea.left, baseline, labelPaint, dp(0.9f))
        val headerWidth = spacedWidth("PRESETS DMX", labelPaint, dp(0.9f))
        if (count > 0) {
            labelPaint.color = C.amber
            canvas.drawText(
                String.format(Locale.FRANCE, "%02d", count),
                presetArea.left + headerWidth + dp(8f),
                baseline,
                labelPaint,
            )
        }
        if (presetMinScroll < -dp(2f)) {
            labelPaint.color = C.faint
            labelPaint.textSize = sp(8f)
            val hint = "DÉFILER"
            drawSpaced(
                canvas,
                hint,
                presetArea.right - spacedWidth(hint, labelPaint, dp(0.7f)),
                baseline,
                labelPaint,
                dp(0.7f),
            )
        }

        val clipTop = presetArea.top + dp(22f)
        canvas.save()
        canvas.clipRect(presetArea.left, clipTop, presetArea.right, presetArea.bottom)
        canvas.translate(0f, presetScroll)

        if (count == 0) {
            drawEmptyPresets(canvas, clipTop)
        } else {
            for (index in state.presets.indices) {
                val rect = presetRects.getOrNull(index) ?: continue
                val preset = state.presets[index]
                drawPreset(
                    canvas,
                    rect,
                    preset,
                    active = state.activePresetId == preset.id,
                    pressed = pressedPreset == index,
                )
            }
        }
        canvas.restore()
    }

    private fun drawEmptyPresets(canvas: Canvas, clipTop: Float) {
        val cx = presetArea.centerX()
        val cy = max(clipTop + dp(30f), presetArea.centerY() - dp(8f))
        emptyTitlePaint.textSize = sp(14f)
        emptyTitlePaint.color = C.muted
        val title = "Aucun preset DMX"
        canvas.drawText(title, cx - emptyTitlePaint.measureText(title) / 2f, cy, emptyTitlePaint)
        emptySubPaint.textSize = sp(10.5f)
        emptySubPaint.color = C.faint
        val sub = if (state.connection == Connection.Offline || state.connection == Connection.AuthError) {
            "Reconnectez le deck dans les réglages"
        } else {
            "Le serveur n'en expose pas pour l'instant"
        }
        canvas.drawText(sub, cx - emptySubPaint.measureText(sub) / 2f, cy + dp(20f), emptySubPaint)
    }

    private fun drawPreset(canvas: Canvas, rect: RectF, preset: PresetPad, active: Boolean, pressed: Boolean) {
        val inset = if (pressed) dp(1.5f) else 0f
        val r = RectF(rect)
        r.inset(inset, inset)
        paint.style = Paint.Style.FILL
        paint.alpha = 255
        paint.shader = if (active) {
            LinearGradient(
                r.left,
                r.top,
                r.right,
                r.bottom,
                intArrayOf(blend(C.panelTop, C.amber, 0.34f), blend(C.panelBottom, C.amber, 0.16f)),
                null,
                Shader.TileMode.CLAMP,
            )
        } else {
            LinearGradient(
                r.left,
                r.top,
                r.right,
                r.bottom,
                intArrayOf(C.panelTop, C.panelBottom),
                null,
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRoundRect(r, padRadius, padRadius, paint)
        paint.shader = null
        stroke.color = if (active) alpha(C.amber, 160) else alpha(C.line, 150)
        stroke.strokeWidth = dp(1f)
        canvas.drawRoundRect(r, padRadius, padRadius, stroke)

        if (active) {
            paint.color = C.amber
            canvas.drawRoundRect(
                RectF(r.left + dp(12f), r.bottom - dp(3f), r.right - dp(12f), r.bottom - dp(1f)),
                dp(1f),
                dp(1f),
                paint,
            )
        }

        padNamePaint.textSize = sp(if (landscape) 12.5f else 14f)
        padNamePaint.color = if (active) C.amberBright else C.text
        val maxWidth = r.width() - dp(24f)
        val name = fit(preset.name, padNamePaint, maxWidth)
        val nameBaseline = if (preset.hold) r.centerY() - dp(4f) else {
            r.centerY() - (padNamePaint.fontMetrics.ascent + padNamePaint.fontMetrics.descent) / 2f
        }
        canvas.drawText(name, r.left + dp(12f), nameBaseline, padNamePaint)

        if (preset.hold) {
            padHoldPaint.textSize = sp(7.5f)
            padHoldPaint.color = if (active) C.amberBright else C.amber
            drawSpaced(canvas, "MAINTIEN", r.left + dp(12f), r.centerY() + dp(14f), padHoldPaint, dp(0.7f))
        }
    }

    /* --------------------------------------------------------------- toucher */

    // Plusieurs cibles tactiles dans une seule vue : pas de clic unique à
    // annoncer. performClick reste présent pour les services d'accessibilité.
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (!contentReady) return false
        val x = event.x
        val y = event.y
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> return handleDown(x, y)
            MotionEvent.ACTION_MOVE -> {
                handleMove(x, y)
                return mode != TouchMode.None
            }
            MotionEvent.ACTION_UP -> {
                handleUp(x, y)
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                handleCancel()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    private fun handleDown(x: Float, y: Float): Boolean {
        downX = x
        downY = y
        when {
            settingsRect.contains(x, y) -> {
                pressedSettings = true
                tapHaptic()
                invalidate()
                return true
            }
            statusRect.contains(x, y) -> {
                pressedStatus = true
                tapHaptic()
                invalidate()
                return true
            }
            boostRect.contains(x, y) -> {
                if (state.settings.noflash) {
                    tapHaptic()
                    return true
                }
                mode = TouchMode.Boost
                pressedBoost = true
                strongHaptic()
                keepAnimating()
                listener?.onBoost(true)
                invalidate()
                return true
            }
            toggleRects.any { it.contains(x, y) } -> {
                pressedToggle = toggleRects.indexOfFirst { it.contains(x, y) }
                mode = TouchMode.Toggle
                tapHaptic()
                invalidate()
                return true
            }
            sliderRects[0].contains(x, y) -> {
                mode = TouchMode.SliderIntensity
                pressedSlider = 0
                tapHaptic()
                updateSlider(SliderField.Intensity, x)
                return true
            }
            sliderRects[1].contains(x, y) -> {
                mode = TouchMode.SliderFlashes
                pressedSlider = 1
                tapHaptic()
                updateSlider(SliderField.Flashes, x)
                return true
            }
            presetArea.contains(x, y) -> {
                mode = TouchMode.Scroll
                scrollStart = presetScroll
                scrollMoved = false
                presetIndex = hitPreset(x, y)
                pressedPreset = presetIndex
                return true
            }
        }
        return false
    }

    private fun handleMove(x: Float, y: Float) {
        when (mode) {
            TouchMode.SliderIntensity -> updateSlider(SliderField.Intensity, x)
            TouchMode.SliderFlashes -> updateSlider(SliderField.Flashes, x)
            TouchMode.Scroll -> {
                val delta = y - downY
                if (!scrollMoved && abs(delta) > touchSlop) scrollMoved = true
                if (scrollMoved) {
                    presetScroll = (scrollStart + delta).coerceIn(presetMinScroll, 0f)
                    pressedPreset = -1
                    invalidate()
                }
            }
            TouchMode.Toggle -> {
                val next = toggleRects.indexOfFirst { it.contains(x, y) }
                if (next != pressedToggle) {
                    pressedToggle = next
                    invalidate()
                }
            }
            TouchMode.Boost -> {
                if (!boostRect.contains(x, y) && !pressedBoost) return
            }
            TouchMode.None -> Unit
        }
    }

    private fun handleUp(x: Float, y: Float) {
        when (mode) {
            TouchMode.Boost -> {
                pressedBoost = false
                mode = TouchMode.None
                listener?.onBoost(false)
                tapHaptic()
                invalidate()
            }
            TouchMode.SliderIntensity -> finishSlider(SliderField.Intensity)
            TouchMode.SliderFlashes -> finishSlider(SliderField.Flashes)
            TouchMode.Toggle -> {
                val index = pressedToggle
                pressedToggle = -1
                mode = TouchMode.None
                if (index >= 0 && toggleRects[index].contains(x, y)) {
                    val field = when (index) {
                        0 -> ToggleField.Blackout
                        1 -> ToggleField.Reduced
                        else -> ToggleField.Noflash
                    }
                    val active = when (index) {
                        0 -> state.settings.blackout
                        1 -> state.settings.reduced
                        else -> state.settings.noflash
                    }
                    tapHaptic()
                    listener?.onToggle(field, !active)
                }
                invalidate()
            }
            TouchMode.Scroll -> {
                val index = presetIndex
                val moved = scrollMoved
                presetIndex = -1
                pressedPreset = -1
                mode = TouchMode.None
                if (!moved && index >= 0 && index < state.presets.size) {
                    tapHaptic()
                    listener?.onPreset(state.presets[index].id)
                }
                invalidate()
            }
            TouchMode.None -> Unit
        }

        if (pressedSettings) {
            val inside = settingsRect.contains(x, y)
            pressedSettings = false
            invalidate()
            if (inside) listener?.onSettings()
        }
        if (pressedStatus) {
            val inside = statusRect.contains(x, y)
            pressedStatus = false
            invalidate()
            if (inside) listener?.onRetry()
        }
    }

    private fun finishSlider(field: SliderField) {
        pressedSlider = -1
        mode = TouchMode.None
        listener?.onSliderEnd(field)
        invalidate()
    }

    private fun handleCancel() {
        if (mode == TouchMode.Boost) listener?.onBoost(false)
        if (mode == TouchMode.SliderIntensity) listener?.onSliderEnd(SliderField.Intensity)
        if (mode == TouchMode.SliderFlashes) listener?.onSliderEnd(SliderField.Flashes)
        resetTouch()
    }

    private fun resetTouch() {
        mode = TouchMode.None
        pressedBoost = false
        pressedSettings = false
        pressedStatus = false
        pressedToggle = -1
        pressedSlider = -1
        pressedPreset = -1
        presetIndex = -1
        invalidate()
    }

    private fun updateSlider(field: SliderField, x: Float) {
        val index = if (field == SliderField.Intensity) 0 else 1
        val rect = sliderRects[index]
        val track = RectF(rect.left, rect.bottom - dp(24f) - dp(3f), rect.right, rect.bottom - dp(3f))
        val innerPadding = dp(13f)
        val usable = max(1f, track.width() - innerPadding * 2f)
        val fraction = ((x - track.left - innerPadding) / usable).coerceIn(0f, 1f)
        listener?.onSlider(field, fraction * 1.5f)
        invalidate()
    }

    private fun hitPreset(x: Float, y: Float): Int {
        if (presetRects.isEmpty()) return -1
        val gridTop = presetArea.top + dp(22f)
        if (y < gridTop) return -1
        val localY = y - presetScroll
        for (index in presetRects.indices) {
            val rect = presetRects[index]
            if (x >= rect.left && x <= rect.right && localY >= rect.top && localY <= rect.bottom) {
                return index
            }
        }
        return -1
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    override fun onDetachedFromWindow() {
        if (mode == TouchMode.Boost || pressedBoost) listener?.onBoost(false)
        resetTouch()
        super.onDetachedFromWindow()
    }

    /* ------------------------------------------------------------- utilitaires */

    private fun keepAnimating() {
        animationUntil = max(animationUntil, System.currentTimeMillis() + 800L)
        postInvalidateOnAnimation()
    }

    private fun tapHaptic() {
        performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
    }

    private fun strongHaptic() {
        performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    }

    private fun modeLabel(mode: String): String = when (mode.trim().lowercase()) {
        "" -> ""
        "live" -> "LIVE"
        "syncing" -> "CALAGE"
        "show-synced" -> "SHOW CALÉ"
        "show-local" -> "SHOW LOCAL"
        "paused" -> "PAUSE"
        "lost" -> "SYNCHRO PERDUE"
        else -> mode.uppercase(Locale.FRANCE)
    }

    private fun textPaint(family: String, sizeSp: Float, color: Int): TextPaint =
        TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(family, Typeface.NORMAL)
            textSize = sp(sizeSp)
            this.color = color
        }

    private fun fit(text: String, textPaint: Paint, maxWidth: Float): String =
        TextUtils.ellipsize(text, TextPaint(textPaint), maxWidth, TextUtils.TruncateAt.END).toString()

    private fun spacedWidth(text: String, textPaint: Paint, spacing: Float): Float {
        if (text.isEmpty()) return 0f
        var width = 0f
        for (character in text) width += textPaint.measureText(character.toString())
        return width + spacing * (text.length - 1)
    }

    private fun drawSpaced(canvas: Canvas, text: String, x: Float, baseline: Float, textPaint: Paint, spacing: Float) {
        var cursor = x
        for (character in text) {
            val value = character.toString()
            canvas.drawText(value, cursor, baseline, textPaint)
            cursor += textPaint.measureText(value) + spacing
        }
    }

    private fun dp(value: Float): Float = value * resources.displayMetrics.density

    private fun sp(value: Float): Float = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_SP,
        value,
        resources.displayMetrics,
    )

    private fun alpha(color: Int, alpha: Int): Int =
        (alpha.coerceIn(0, 255) shl 24) or (color and 0x00FFFFFF)

    private fun blend(first: Int, second: Int, amount: Float): Int {
        val t = amount.coerceIn(0f, 1f)
        val a = ((first ushr 24 and 0xFF) * (1f - t) + (second ushr 24 and 0xFF) * t).toInt()
        val r = ((first shr 16 and 0xFF) * (1f - t) + (second shr 16 and 0xFF) * t).toInt()
        val g = ((first shr 8 and 0xFF) * (1f - t) + (second shr 8 and 0xFF) * t).toInt()
        val b = ((first and 0xFF) * (1f - t) + (second and 0xFF) * t).toInt()
        return (a shl 24) or (r shl 16) or (g shl 8) or b
    }

    private enum class TouchMode { None, Boost, SliderIntensity, SliderFlashes, Toggle, Scroll }

    private object C {
        val bgTop = 0xFF080C11.toInt()
        val bgMid = 0xFF05070A.toInt()
        val bgBottom = 0xFF040508.toInt()
        val panel = 0xFF0D141B.toInt()
        val panelPressed = 0xFF16212B.toInt()
        val panelTop = 0xFF131B24.toInt()
        val panelBottom = 0xFF0A1016.toInt()
        val chip = 0xFF0C1319.toInt()
        val line = 0xFF24313D.toInt()
        val track = 0xFF0F1820.toInt()
        val text = 0xFFF2EFE7.toInt()
        val muted = 0xFF97A5B1.toInt()
        val faint = 0xFF5B6874.toInt()
        val amber = 0xFFFFB648.toInt()
        val amberBright = 0xFFFFD28A.toInt()
        val amberDark = 0xFFE0911F.toInt()
        val cyan = 0xFF4FD8E8.toInt()
        val red = 0xFFFF6B57.toInt()
        val boostInk = 0xFF1B1205.toInt()
    }
}
