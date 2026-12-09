// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platformviews

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.PorterDuff
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.graphics.SurfaceTexture
import android.os.Build
import android.net.Uri
import android.util.Base64
import android.view.KeyEvent
import android.view.Gravity
import android.view.MotionEvent
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.widget.EditText
import android.widget.FrameLayout
import androidx.annotation.RequiresApi
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.doAfterTextChanged
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import dev.urivf.platform.attachedHostWebView
import java.io.DataInputStream
import java.util.zip.GZIPInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import org.json.JSONObject
import kotlin.math.roundToInt

@InvokeArg
class NativeViewOwner {
    var id: String = ""
    var generation: Long = 0
}

@InvokeArg
class NativeViewControlArgs {
    lateinit var owner: NativeViewOwner
    var action: String = ""
    var instanceId: Long? = null
    var viewType: String = ""
    var text: String = ""
    var through: Long = 0
    var window: String = ""
    var events: Channel? = null
    var geometryPort: String? = null
}

@InvokeArg
class NativeViewFrameArgs {
    lateinit var packet: String
    var size: Int? = null
}

// Device-pixel slices of the same scene, including the real interactive view.
private sealed interface SceneLayer {
    data class Draw(val bitmap: Bitmap) : SceneLayer
    data class Fill(val bounds: RectF, val color: Int) : SceneLayer
    object Controls : SceneLayer
    data class Filter(val bounds: Rect, val sigma: Float, val saturation: Float) : SceneLayer
}

@RequiresApi(31)
private class BackdropHost(activity: Activity, val web: WebView) : FrameLayout(activity) {
    val controls = FrameLayout(activity)
    private val previousWebLayer = web.layerType
    private class Pass(filter: SceneLayer.Filter) {
        val input = RenderNode("Urivf backdrop input")
        val filtered = RenderNode("Urivf backdrop filter")
        val output = RenderNode("Urivf clipped backdrop")

        init {
            val blur = if (filter.sigma > 0f)
                RenderEffect.createBlurEffect(filter.sigma, filter.sigma, Shader.TileMode.CLAMP) else null
            val effect = if (filter.saturation == 1f) blur else {
                val color = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(filter.saturation) })
                if (blur == null) RenderEffect.createColorFilterEffect(color)
                else RenderEffect.createColorFilterEffect(color, blur)
            }
            filtered.setRenderEffect(effect)
        }

        fun release() {
            input.discardDisplayList()
            filtered.discardDisplayList()
            output.discardDisplayList()
        }
    }
    private var passes = emptyList<Pass>()
    private var layers = emptyList<SceneLayer>()
    private var crop = Rect()
    private var live = false
    // HWUI retains the common input while both the clipped output and blur sample it.
    private val base = RenderNode("Urivf WebView and controls").apply {
        setUseCompositingLayer(true, null)
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG)

    fun present(bounds: Rect?, next: List<SceneLayer>, renderNode: Boolean = false) {
        if (layers.isEmpty() && next.isEmpty()) return
        val filters = next.filterIsInstance<SceneLayer.Filter>()
        if (filters.map { it.sigma to it.saturation } !=
            layers.filterIsInstance<SceneLayer.Filter>().map { it.sigma to it.saturation }) {
            passes.forEach { it.release() }
            passes = filters.map { Pass(it) }
        }
        // Keep the same hardware-backed WebView texture across blur toggles.
        if (renderNode && web.layerType != View.LAYER_TYPE_HARDWARE)
            web.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        if (live && !renderNode) base.discardDisplayList()
        live = renderNode
        crop = bounds ?: Rect()
        layers = next
        invalidate()
    }

    fun releaseWebLayer() {
        if (web.layerType != previousWebLayer) web.setLayerType(previousWebLayer, null)
    }

    private inline fun record(node: RenderNode, draw: (Canvas) -> Unit) {
        node.setPosition(0, 0, crop.width(), crop.height())
        val canvas = node.beginRecording()
        try { draw(canvas) } finally { node.endRecording() }
    }

    private fun drawRange(canvas: Canvas, start: Int, end: Int) {
        for (i in start until end) {
            when (val layer = layers[i]) {
                is SceneLayer.Draw -> canvas.drawBitmap(layer.bitmap, 0f, 0f, null)
                is SceneLayer.Fill -> {
                    fillPaint.color = layer.color
                    canvas.drawRect(layer.bounds, fillPaint)
                }
                SceneLayer.Controls -> {
                    val saved = canvas.save()
                    canvas.translate(-crop.left.toFloat(), -crop.top.toFloat())
                    if (live) canvas.drawRenderNode(base)
                    else drawChild(canvas, controls, drawingTime)
                    canvas.restoreToCount(saved)
                }
                is SceneLayer.Filter -> error("Unexpected backdrop in drawing range")
            }
        }
    }

    override fun dispatchDraw(canvas: Canvas) {
        if (layers.isEmpty() || !canvas.isHardwareAccelerated) {
            super.dispatchDraw(canvas)
            return
        }
        if (live) {
            // Normal child traversal records the hardware-backed WebView and the live EditText,
            // in paint order. Every effect below samples this one composited input.
            base.setPosition(0, 0, width, height)
            val recording = base.beginRecording()
            try { super.dispatchDraw(recording) } finally { base.endRecording() }
            val saved = canvas.save()
            canvas.clipOutRect(crop)
            canvas.drawRenderNode(base)
            canvas.restoreToCount(saved)
        } else drawChild(canvas, web, drawingTime)
        var start = 0
        var previous: RenderNode? = null
        var passIndex = 0
        for ((i, layer) in layers.withIndex()) {
            if (layer !is SceneLayer.Filter) continue
            val pass = passes[passIndex++]
            record(pass.input) { target ->
                previous?.let { target.drawRenderNode(it) }
                drawRange(target, start, i)
            }
            record(pass.filtered) { it.drawRenderNode(pass.input) }
            record(pass.output) {
                val saved = it.save()
                it.clipOutRect(layer.bounds)
                it.drawRenderNode(pass.input)
                it.restoreToCount(saved)
                it.save()
                it.clipRect(layer.bounds)
                it.drawRenderNode(pass.filtered)
                it.restoreToCount(saved)
            }
            previous = pass.output
            start = i + 1
        }
        val saved = canvas.save()
        canvas.clipRect(crop)
        canvas.translate(crop.left.toFloat(), crop.top.toFloat())
        previous?.let { canvas.drawRenderNode(it) }
        drawRange(canvas, start, layers.size)
        canvas.restoreToCount(saved)
    }
}

@TauriPlugin
class PlatformViewsPlugin(private val activity: Activity) : Plugin(activity) {
    private data class Owner(val id: String, val generation: Long)
    private data class Control(val frame: FrameLayout, val editor: EditText)
    private data class Placement(val id: Long, val bounds: Rect, val clip: Rect)
    private data class Geometry(val width: Int, val height: Int, val scale: Double, val x: Int, val y: Int)
    private data class Input(val id: Long, val bounds: Rect)
    private sealed interface WireLayer {
        data class Draw(val offset: Int, val bytes: Int) : WireLayer
        data class Ready(val layer: SceneLayer) : WireLayer
    }
    private data class Scene(
        val token: LongArray,
        val geometry: Geometry,
        val placements: List<Placement>,
        val input: List<Input>,
        val wire: ByteArray,
        val layers: List<WireLayer>,
        val crop: Rect?,
        val renderNode: Boolean,
    ) {
        val sequence get() = token[1]
        val viewport get() = token[2]
    }

    private class Pending(val scene: Scene, val bitmap: Bitmap, val invoke: Invoke)

    private class Session(val owner: Owner, val window: String, val events: Channel, val overlay: FrameLayout) {
        val controls = mutableMapOf<Long, Control>()
        val hitRegions = mutableListOf<HitRegion>()
        var foreground: TextureView? = null
        var pending: Pending? = null
        var submitted: LongArray? = null
        var through: Long = 0
        var geometryPort: WebMessagePort? = null

        fun send(event: JSObject) {
            events.send(JSObject().apply {
                put("window", window)
                put("owner", JSObject().apply { put("id", owner.id); put("generation", owner.generation) })
                put("event", event)
            })
        }
    }

    private var webView: WebView? = null
    private var active: Session? = null
    private var paused = false
    private val skia = Executors.newSingleThreadExecutor()

    override fun load(webView: WebView) {
        if (this.webView !== webView) close()
        this.webView = webView
    }

    override fun onPause(activity: AppCompatActivity) {
        if (activity !== this.activity) return
        paused = true
        active?.let { hide(it) }
    }

    override fun onResume(activity: AppCompatActivity) {
        if (activity === this.activity) paused = false
    }

    override fun onDestroy(activity: AppCompatActivity) {
        if (activity !== this.activity) return
        close()
        webView = null
        skia.shutdownNow()
    }

    @Command
    fun control(invoke: Invoke) {
        val args = invoke.parseArgs(NativeViewControlArgs::class.java)
        activity.runOnUiThread {
            try {
                require(!invoke.isContextual || invoke.activity === activity) {
                    "Android platform view Activity is unavailable"
                }
                if (args.action == "open" && webView == null && invoke.activity === activity)
                    attachedHostWebView(activity)?.let(::load)
                handle(args)
                if (args.action == "open") invoke.resolve(JSObject().apply {
                    val backdrop = Build.VERSION.SDK_INT >= 31 && active?.overlay?.parent is BackdropHost
                    put("nativeBackdrop", backdrop)
                    put("backdropScene", backdrop)
                    put("renderNodeBackdrop", backdrop)
                    put("geometryPort", active?.geometryPort != null)
                })
                else invoke.resolve()
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Android platform view command failed")
            }
        }
    }

    private fun supportsBackdrop() = Build.VERSION.SDK_INT >= 31 && webView?.isHardwareAccelerated == true

    private fun handle(args: NativeViewControlArgs) {
        val view = webView ?: error("Android WebView is unavailable")
        val owner = Owner(args.owner.id, args.owner.generation)
        require(owner.id.isNotEmpty() && owner.id.length <= 80 && owner.generation in 1..MAX_ID) { "Invalid native view owner" }
        val action = args.action
        if (action == "open") {
            val events = args.events ?: error("Native view event channel is required")
            require(args.window.isNotEmpty()) { "Native view window is required" }
            if (active?.owner == owner) error("The native view session already exists")
            close()
            val parent = view.parent as? ViewGroup ?: error("Android WebView has no ViewGroup parent")
            val overlay = if (Build.VERSION.SDK_INT >= 31 && supportsBackdrop()) {
                val host = BackdropHost(activity, view)
                val index = parent.indexOfChild(view)
                val params = view.layoutParams
                val focused = view.hasFocus()
                parent.removeView(view)
                parent.addView(host, index, params)
                host.addView(view, FrameLayout.LayoutParams(-1, -1))
                host.addView(host.controls, FrameLayout.LayoutParams(-1, -1))
                if (focused) view.requestFocus()
                host.controls
            } else FrameLayout(activity).also { parent.addView(it, ViewGroup.LayoutParams(-1, -1)) }
            overlay.apply {
                clipChildren = true
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }
            val session = Session(owner, args.window, events, overlay)
            active = session
            args.geometryPort?.let { openGeometryPort(view, session, it) }
            return
        }
        val session = active?.takeIf { it.owner == owner } ?: error("Stale native view owner")
        val id = args.instanceId ?: 0
        when (action) {
            "create" -> {
                val initial = args.text
                require(args.viewType == "urivf.android.edit" && id in 1..MAX_ID &&
                    !session.controls.containsKey(id) && session.controls.size < 8 && initial.length <= 65_536) { "Invalid native control registration" }
                val editor = EditText(activity).apply {
                    setBackgroundColor(Color.WHITE)
                    setTextColor(Color.BLACK)
                    setSingleLine(false)
                    gravity = android.view.Gravity.TOP
                    setText(initial)
                    doAfterTextChanged { editable ->
                        if (active === session && session.controls.containsKey(id))
                            session.send(JSObject().apply {
                                put("kind", "input")
                                put("instanceId", id)
                                put("value", editable?.toString() ?: "")
                            })
                    }
                    setOnKeyListener { _, code, event ->
                        if (code != KeyEvent.KEYCODE_TAB) false else {
                            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0)
                                session.send(JSObject().apply {
                                    put("kind", "tab")
                                    put("instanceId", id)
                                    put("backwards", event.isShiftPressed)
                                })
                            true
                        }
                    }
                }
                val clip = FrameLayout(activity).apply {
                    clipChildren = true
                    visibility = View.INVISIBLE
                    addView(editor, FrameLayout.LayoutParams(-1, -1))
                }
                session.overlay.addView(clip, FrameLayout.LayoutParams(0, 0))
                session.controls[id] = Control(clip, editor)
            }
            "update" -> {
                val editor = session.controls[id]?.editor ?: error("Unknown native control")
                val text = args.text
                require(text.length <= 65_536) { "Native control text is too large" }
                if (editor.text.toString() != text) editor.setText(text)
            }
            "focus" -> {
                if (id == 0L) view.requestFocus() else {
                    val control = session.controls[id] ?: error("Unknown native control")
                    require(control.frame.visibility == View.VISIBLE && control.editor.requestFocus()) { "The native control could not receive focus" }
                }
            }
            "remove" -> session.controls.remove(id)?.let {
                hideControl(it)
                session.overlay.removeView(it.frame)
                hide(session)
            }
            "hide" -> {
                val through = args.through
                require(through in 0..MAX_ID) { "Invalid native view sequence" }
                session.through = maxOf(session.through, through)
                if ((session.submitted?.get(1) ?: 0) <= through) hide(session)
            }
            "close" -> close()
            else -> error("Unknown native view command")
        }
    }

    private fun openGeometryPort(view: WebView, session: Session, token: String) {
        // The normal Tauri open command has already authorized this window and owner.
        // Transfer exclusively to the embedded app's main document. Development origins
        // continue to use the authenticated command transport.
        val document = view.url?.substringBefore('#')?.substringBefore('?') ?: return
        val page = Uri.parse(document)
        if (page.scheme !in listOf("https", "http") || page.encodedAuthority != "tauri.localhost" ||
            !token.matches(Regex("[0-9a-fA-F-]{36}"))) return
        val ports = try { view.createWebMessageChannel() } catch (_: RuntimeException) { return }
        try {
            ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage) {
                    if (active !== session || session.geometryPort == null) return
                    val receipt = try {
                        val data = message.data
                        require(view.url?.substringBefore('#')?.substringBefore('?') == document &&
                            data != null && data.length in 1..65_528)
                        val scene = decodeScene(session, JSONObject(data), ByteArray(0), 0)
                        when {
                            paused || stale(session, scene) -> "stale"
                            applyReady(session, scene) -> "applied"
                            else -> "fallback"
                        }
                    } catch (_: Exception) { "fallback" }
                    port.postMessage(WebMessage(receipt))
                }
            })
            view.postWebMessage(WebMessage(token, arrayOf(ports[1])),
                Uri.parse("${page.scheme}://${page.encodedAuthority}"))
            session.geometryPort = ports[0]
        } catch (_: RuntimeException) {
            ports[0].close()
            ports[1].close()
        }
    }

    private fun applyReady(session: Session, scene: Scene): Boolean {
        if (!(scene.wire.isEmpty() && scene.layers.isEmpty()) &&
            !(scene.renderNode && scene.layers.all { it is WireLayer.Ready })) return false
        retireForeground(session)
        place(session, scene, scene.layers.map { (it as WireLayer.Ready).layer })
        return true
    }

    @Command
    fun frame(invoke: Invoke) {
        val args = invoke.parseArgs(NativeViewFrameArgs::class.java)
        val packet = try {
            require(args.packet.length <= MAX_ENCODED_FRAME)
            val bytes = Base64.decode(args.packet, Base64.DEFAULT)
            val size = args.size ?: bytes.size
            require(size in 8..MAX_FRAME_BYTES)
            if (bytes.size >= 2 && bytes[0] == 0x1f.toByte() && bytes[1] == 0x8b.toByte()) {
                DataInputStream(GZIPInputStream(bytes.inputStream())).use { input ->
                    ByteArray(size).also { input.readFully(it); require(input.read() == -1) }
                }
            } else bytes.also { require(it.size == size) }
        } catch (error: Exception) {
            invoke.reject(error.message ?: "Invalid Android native packet")
            return
        }
        activity.runOnUiThread {
            try {
                val session = active ?: error("Native view session is closed")
                val scene = decode(session, packet)
                if (paused || stale(session, scene)) {
                    acknowledge(invoke, false)
                } else if (applyReady(session, scene)) {
                    acknowledge(invoke, true)
                } else {
                    skia.execute { render(session, scene, invoke) }
                }
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Android native frame failed")
            }
        }
    }

    private fun acknowledge(invoke: Invoke, applied: Boolean) =
        invoke.resolve(JSObject().apply { put("applied", applied) })

    private fun decode(session: Session, packet: ByteArray): Scene {
        require(packet.size in 8..MAX_FRAME_BYTES) { "Invalid Android frame length" }
        val header = ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN)
        require(header.int == 1) { "Unsupported Android platform view wire" }
        val metadataLength = header.int
        require(metadataLength in 1..minOf(packet.size - 8, 65_528)) { "Invalid Android geometry packet length" }
        return decodeScene(session, JSONObject(String(packet, 8, metadataLength, Charsets.UTF_8)), packet, 8 + metadataLength)
    }

    private fun decodeScene(session: Session, meta: JSONObject, packet: ByteArray, payloadStart: Int): Scene {
        val owner = meta.getJSONObject("owner")
        require(Owner(owner.getString("id"), owner.getLong("generation")) == session.owner) { "Stale native frame owner" }
        val key = longArrayOf(session.owner.generation, meta.getLong("sequence"), meta.getLong("viewportGeneration"),
            meta.getLong("rendererGeneration"), meta.getLong("contextGeneration"), meta.getLong("surfaceGeneration"))
        require(key.all { it in 0..MAX_ID } && key.take(4).all { it > 0 }) { "Invalid Android frame generation" }
        val scale = meta.getDouble("scale")
        val width = meta.getInt("width")
        val height = meta.getInt("height")
        require(scale > 0.0 && scale <= 64.0 && width in 1..16_384 && height in 1..16_384 &&
            width.toLong() * height <= 16_777_216) { "Invalid Android foreground dimensions" }
        val webOffset = IntArray(2)
        val overlayOffset = IntArray(2)
        (webView ?: error("Android WebView closed")).getLocationInWindow(webOffset)
        session.overlay.getLocationInWindow(overlayOffset)
        val origin = meta.getJSONArray("origin")
        val geometry = Geometry(width, height, scale,
            pixel(origin.getDouble(0) * scale + webOffset[0] - overlayOffset[0]),
            pixel(origin.getDouble(1) * scale + webOffset[1] - overlayOffset[1]))
        val placementJson = meta.getJSONArray("placements")
        val inputJson = meta.getJSONArray("input")
        require(placementJson.length() <= 8 && inputJson.length() <= 128) { "Android native regions exceed their limit" }
        val placements = List(placementJson.length()) { index ->
            val row = placementJson.getJSONObject(index)
            val id = row.getLong("instanceId")
            require(session.controls.containsKey(id)) { "Unknown Android native view" }
            val bounds = rectangle(row.getJSONObject("bounds"), geometry)
            Placement(id, bounds, clipping(rectangle(row.getJSONObject("clip"), geometry), bounds))
        }
        val input = List(inputJson.length()) { index ->
            val row = inputJson.getJSONObject(index)
            val id = row.getLong("instanceId")
            val clip = placements.firstOrNull { it.id == id }?.clip ?: error("Unknown Android hit target")
            Input(id, clipping(rectangle(row.getJSONObject("rect"), geometry), clip))
        }.filter { !it.bounds.isEmpty }.distinct()
        val raster = meta.optJSONArray("rasterBounds")
        if (raster == null) {
            require(!meta.has("layers") && packet.size <= 384 * 1024)
            return Scene(key, geometry, placements, input, packet.copyOfRange(payloadStart, packet.size), emptyList(), null, renderNode = false)
        }
        require(supportsBackdrop() && raster.length() == 4 && placements.size == 1)
        val crop = Rect(raster.getInt(0), raster.getInt(1), raster.getInt(2), raster.getInt(3))
        require(!crop.isEmpty && Rect(0, 0, width, height).contains(crop))
        val bytesPerSlice = crop.width() * crop.height() * 4
        val live = meta.optBoolean("renderNode")
        require(!live || (Build.VERSION.SDK_INT >= 31 && session.overlay.parent is BackdropHost))
        crop.offset(geometry.x, geometry.y)
        require(crop.contains(placements.single().clip))
        val rows = meta.getJSONArray("layers")
        require(rows.length() in (if (live) 1 else 2)..16)
        val layers = mutableListOf<WireLayer>()
        var offset = payloadStart
        var after = 0
        var filters = 0
        for (index in 0 until rows.length()) {
            val row = rows.getJSONObject(index)
            val position = row.getInt("after")
            require(position in after..1 && (if (live) position == 1 else index > 0 || position == 0))
            if (position > after) layers.add(WireLayer.Ready(SceneLayer.Controls))
            after = position
            when (row.getString("kind")) {
                "draw" -> {
                    require(!row.has("pixels") && row.getInt("bytes") == bytesPerSlice && bytesPerSlice <= packet.size - offset)
                    layers.add(WireLayer.Draw(offset, bytesPerSlice))
                    offset += bytesPerSlice
                }
                "backdrop" -> {
                    require((live || index > 0) && ++filters <= 4)
                    val bounds = clipping(rectangle(row.getJSONObject("bounds"), geometry), crop)
                    bounds.offset(-crop.left, -crop.top)
                    val sigma = row.getDouble("sigma")
                    val saturation = row.getDouble("saturation")
                    require(sigma in 0.0..16.0 && saturation in 0.0..2.0)
                    layers.add(WireLayer.Ready(SceneLayer.Filter(bounds, (sigma * scale).toFloat(), saturation.toFloat())))
                }
                "fills" -> {
                    val fills = row.getJSONArray("fills")
                    require(live && fills.length() in 1..128)
                    for (i in 0 until fills.length()) {
                        val fill = fills.getJSONObject(i)
                        val rect = fill.getJSONObject("bounds")
                        val x = rect.getDouble("x") * scale + geometry.x - crop.left
                        val y = rect.getDouble("y") * scale + geometry.y - crop.top
                        val w = rect.getDouble("width") * scale
                        val h = rect.getDouble("height") * scale
                        require(x.isFinite() && y.isFinite() && w >= 0 && h >= 0 &&
                            x >= -1 && y >= -1 && x + w <= crop.width() + 1 && y + h <= crop.height() + 1)
                        val color = fill.getLong("color")
                        require(color in 0..0xffffffffL)
                        layers.add(WireLayer.Ready(SceneLayer.Fill(RectF(x.toFloat(), y.toFloat(),
                            (x + w).toFloat(), (y + h).toFloat()), color.toInt())))
                    }
                }
                else -> error("Unknown Android backdrop layer")
            }
        }
        require(filters > 0 && after == 1 && offset == packet.size)
        return Scene(key, geometry, placements, input, packet, layers, crop, renderNode = live)
    }

    private fun pixel(value: Double): Int {
        require(value.isFinite() && value in -65_536.0..65_536.0) { "Invalid Android view coordinate" }
        return value.roundToInt()
    }

    private fun rectangle(value: JSONObject, geometry: Geometry): Rect {
        val x = value.getDouble("x")
        val y = value.getDouble("y")
        val width = value.getDouble("width")
        val height = value.getDouble("height")
        require(width >= 0 && height >= 0) { "Invalid Android view bounds" }
        return Rect(pixel(x * geometry.scale + geometry.x), pixel(y * geometry.scale + geometry.y),
            pixel((x + width) * geometry.scale + geometry.x), pixel((y + height) * geometry.scale + geometry.y))
    }

    private fun clipping(rect: Rect, clip: Rect) = Rect(rect).apply { if (!intersect(clip)) setEmpty() }

    private fun stale(session: Session, scene: Scene): Boolean {
        val last = session.submitted
        return scene.sequence <= session.through || (last != null &&
            (scene.sequence <= last[1] || (2..5).any { scene.token[it] < last[it] }))
    }

    private fun render(session: Session, scene: Scene, invoke: Invoke) {
        val (width, height, scale) = scene.geometry
        fun makeBitmap(w: Int, h: Int, pixels: ByteBuffer) =
            Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply {
                density = Bitmap.DENSITY_NONE
                copyPixelsFromBuffer(pixels)
            }
        val bitmap: Bitmap?
        val layers: List<SceneLayer>
        try {
            val crop = scene.crop
            if (crop == null) {
                val pixels = rasterize(scene.wire, scene.token, width, height, scale) ?: error("Unsupported Android Skia foreground")
                bitmap = makeBitmap(width, height, ByteBuffer.wrap(pixels))
                layers = emptyList()
            } else {
                bitmap = null
                layers = scene.layers.map { layer ->
                    when (layer) {
                        is WireLayer.Draw -> SceneLayer.Draw(makeBitmap(crop.width(), crop.height(),
                            ByteBuffer.wrap(scene.wire, layer.offset, layer.bytes).slice()))
                        is WireLayer.Ready -> layer.layer
                    }
                }
            }
        } catch (error: Exception) {
            activity.runOnUiThread {
                if (active === session && !stale(session, scene)) hide(session, "Android Skia foreground failed")
                invoke.reject(error.message ?: "Android Skia foreground failed")
            }
            return
        }
        activity.runOnUiThread {
            if (active !== session || paused || stale(session, scene)) {
                bitmap?.recycle()
                for (layer in layers) if (layer is SceneLayer.Draw) layer.bitmap.recycle()
                acknowledge(invoke, false)
            } else if (bitmap == null) {
                retireForeground(session)
                place(session, scene, layers)
                acknowledge(invoke, true)
            } else {
                val pending = Pending(scene, bitmap, invoke)
                session.pending = pending
                val surface = session.foreground ?: createForeground(session)
                if (surface.isAvailable) commit(session, surface)
                else surface.postDelayed({
                    if (session.pending === pending) hide(session, "Android texture did not become available")
                }, 800)
            }
        }
    }

    private fun createForeground(session: Session): TextureView {
        val surface = TextureView(activity).apply {
            isOpaque = false
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
                    if (active === session) commit(session, this@apply)
                }
                override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {}
                override fun onSurfaceTextureUpdated(texture: SurfaceTexture) {}
                override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
                    if (session.foreground === this@apply) {
                        retirePending(session, "Android texture was destroyed")
                        clearHits(session)
                        for (control in session.controls.values) hideControl(control)
                    }
                    return true
                }
            }
        }
        session.foreground = surface
        session.overlay.addView(surface, FrameLayout.LayoutParams(-1, -1))
        return surface
    }

    private fun commit(session: Session, surface: TextureView) {
        val pending = session.pending ?: return
        session.pending = null
        if (paused || stale(session, pending.scene)) {
            pending.bitmap.recycle()
            acknowledge(pending.invoke, false)
            return
        }
        try {
            val canvas = surface.lockCanvas() ?: error("Android texture canvas was unavailable")
            try {
                canvas.drawColor(Color.TRANSPARENT, PorterDuff.Mode.CLEAR)
                canvas.drawBitmap(pending.bitmap, pending.scene.geometry.x.toFloat(), pending.scene.geometry.y.toFloat(), null)
            } finally { surface.unlockCanvasAndPost(canvas) }
            place(session, pending.scene)
            acknowledge(pending.invoke, true)
        } catch (error: Exception) {
            hide(session, "Android foreground submission failed")
            pending.invoke.reject(error.message ?: "Android foreground submission failed")
        } finally { pending.bitmap.recycle() }
    }

    private fun place(session: Session, scene: Scene, layers: List<SceneLayer> = emptyList()) {
        if (Build.VERSION.SDK_INT >= 31) (session.overlay.parent as? BackdropHost)?.present(scene.crop, layers, scene.renderNode)
        val front = mutableListOf<View>()
        for ((id, control) in session.controls) {
            val placement = scene.placements.firstOrNull { it.id == id }
            if (placement == null || placement.clip.isEmpty) {
                hideControl(control)
            } else {
                val bounds = placement.bounds
                position(control.frame, placement.clip)
                position(control.editor, bounds, placement.clip.left, placement.clip.top)
                // The clip may crop the visible edges while the editor keeps its original layout.
                control.frame.visibility = View.VISIBLE
                front.add(control.frame)
            }
        }
        session.foreground?.let { front.add(it) }
        if (session.hitRegions.size != scene.input.size || session.hitRegions.indices.any {
                session.hitRegions[it].input.id != scene.input[it].id || session.hitRegions[it].scene.viewport != scene.viewport
            }) {
            clearHits(session)
            for (region in scene.input) {
                val hit = HitRegion(activity, session, region, scene)
                session.overlay.addView(hit, FrameLayout.LayoutParams(0, 0))
                session.hitRegions.add(hit)
            }
        }
        for ((index, hit) in session.hitRegions.withIndex()) {
            hit.input = scene.input[index]
            hit.scene = scene
            position(hit, hit.input.bounds)
            front.add(hit)
        }
        val first = session.overlay.childCount - front.size
        if (front.indices.any { session.overlay.getChildAt(first + it) !== front[it] })
            for (child in front) child.bringToFront()
        session.submitted = scene.token
    }

    private fun position(view: View, bounds: Rect, originX: Int = 0, originY: Int = 0) {
        val params = view.layoutParams as FrameLayout.LayoutParams
        val gravity = Gravity.TOP or Gravity.LEFT
        if (params.width != bounds.width() || params.height != bounds.height() || params.gravity != gravity) {
            params.width = bounds.width()
            params.height = bounds.height()
            params.gravity = gravity
            view.layoutParams = params
        }
        view.translationX = (bounds.left - originX).toFloat()
        view.translationY = (bounds.top - originY).toFloat()
    }

    private fun clearHits(session: Session) {
        for (hit in session.hitRegions) { hit.cancel(); session.overlay.removeView(hit) }
        session.hitRegions.clear()
    }

    private fun retirePending(session: Session, reason: String?) {
        val pending = session.pending ?: return
        session.pending = null
        pending.bitmap.recycle()
        if (reason == null) acknowledge(pending.invoke, false) else pending.invoke.reject(reason)
    }

    private fun retireForeground(session: Session, reason: String? = null) {
        retirePending(session, reason)
        val surface = session.foreground ?: return
        session.foreground = null
        session.overlay.removeView(surface)
    }

    private fun hideControl(control: Control) {
        if (control.frame.visibility != View.VISIBLE) return
        val editor = control.editor
        val input = activity.getSystemService(InputMethodManager::class.java)
        if (editor.isFocused || input?.isActive(editor) == true) {
            WindowCompat.getInsetsController(activity.window, editor).hide(WindowInsetsCompat.Type.ime())
        }
        editor.clearFocus()
        control.frame.visibility = View.INVISIBLE
    }

    private fun hide(session: Session, reason: String? = null) {
        if (Build.VERSION.SDK_INT >= 31) (session.overlay.parent as? BackdropHost)?.present(null, emptyList())
        clearHits(session)
        for (control in session.controls.values) hideControl(control)
        retireForeground(session, reason)
    }

    private fun close() {
        val session = active ?: return
        active = null
        session.geometryPort?.close()
        session.geometryPort = null
        hide(session)
        val holder = session.overlay.parent as? ViewGroup ?: return
        holder.removeView(session.overlay)
        if (Build.VERSION.SDK_INT >= 31 && holder is BackdropHost && holder.web.parent === holder) {
            holder.releaseWebLayer()
            val parent = holder.parent as? ViewGroup ?: return
            val index = parent.indexOfChild(holder)
            val params = holder.layoutParams
            val focused = holder.web.hasFocus()
            holder.removeView(holder.web)
            parent.removeView(holder)
            parent.addView(holder.web, index, params)
            if (focused) holder.web.requestFocus()
        }
    }

    private class HitRegion(activity: Activity, private val session: Session, var input: Input, var scene: Scene) : View(activity) {
        private var pointer: Int? = null
        private var x = 0f
        private var y = 0f

        init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (event.actionMasked == MotionEvent.ACTION_DOWN) pointer = event.getPointerId(0)
            val id = pointer ?: return true
            val index = event.findPointerIndex(id)
            if (index >= 0) {
                x = event.getX(index)
                y = event.getY(index)
            }
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> emit("down")
                MotionEvent.ACTION_MOVE -> if (index >= 0) emit("move") else cancel()
                MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> if (event.actionIndex == index) {
                    pointer = null
                    emit("up")
                }
                MotionEvent.ACTION_CANCEL -> cancel()
            }
            return true
        }

        fun cancel() { if (pointer != null) { pointer = null; emit("cancel") } }

        private fun emit(kind: String) {
            val geometry = scene.geometry
            session.send(JSObject().put("kind", kind).put("sequence", scene.sequence)
                .put("viewportGeneration", scene.viewport).put("device", "touch")
                .put("x", (x + input.bounds.left - geometry.x) / geometry.scale)
                .put("y", (y + input.bounds.top - geometry.y) / geometry.scale))
        }
    }

    private external fun rasterize(packet: ByteArray, token: LongArray, width: Int, height: Int, scale: Double): ByteArray?

    companion object {
        private const val MAX_ID = 9_007_199_254_740_991L
        private const val MAX_FRAME_BYTES = 8 * 1024 * 1024
        private const val MAX_ENCODED_FRAME = ((MAX_FRAME_BYTES + 2) / 3) * 4
    }
}
