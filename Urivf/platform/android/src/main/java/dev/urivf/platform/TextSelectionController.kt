// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.app.PendingIntent
import android.content.Intent
import android.graphics.Rect
import android.os.Build
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.textclassifier.TextClassification
import android.view.textclassifier.TextClassificationManager
import android.webkit.WebView
import android.widget.Magnifier
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import com.fasterxml.jackson.databind.JsonNode
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.ExecutorService
import kotlin.math.roundToInt

@InvokeArg
class TextSelectionArgs {
    lateinit var request: JsonNode
    var onEvent: Channel? = null
}

internal class TextSelectionController(
    private val activity: Activity,
    private val processors: ProcessTextController,
    private val startProcessor: (Invoke, Intent) -> Unit
) {
    private var webView: WebView? = null
    private var events: Channel? = null
    private var toolbar: Toolbar? = null
    private var magnifier: Magnifier? = null
    private var magnifierOwner: String? = null
    private var classifierThread: ExecutorService? = null

    fun hasMenu(): Boolean = toolbar?.mode != null

    fun attach(view: WebView) {
        close()
        webView = view
    }

    fun apply(invoke: Invoke) {
        val args = invoke.parseArgs(TextSelectionArgs::class.java)
        activity.runOnUiThread {
            try {
                val request = args.request
                val owner = request.path("owner").asText()
                val view = requireNotNull(webView)
                when (request.path("kind").asText()) {
                    "capabilities" -> {
                        dismiss()
                        events = requireNotNull(args.onEvent)
                        invoke.resolve(JSObject().apply {
                            put("menu", true)
                            put("magnifier", Build.VERSION.SDK_INT >= 28)
                        })
                        return@runOnUiThread
                    }
                    "queryProcessors" -> {
                        processors.query(invoke)
                        return@runOnUiThread
                    }
                    "processText" -> {
                        processors.launch(invoke, request, startProcessor)
                        return@runOnUiThread
                    }
                    "share" -> {
                        val text = request["text"].textValue()
                        require(!text.isNullOrBlank())
                        activity.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND)
                            .setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
                    }
                    "smartAction" -> toolbar?.takeIf {
                        it.owner == owner && it.request["revision"] == request["revision"]
                    }?.performSmartAction(request["index"].asInt())
                    "menu" -> {
                        val current = toolbar
                        if (request.path("open").asBoolean()) {
                            current?.mode?.finish()
                            val next = Toolbar(owner, requireNotNull(events), request)
                            toolbar = next
                            next.mode = view.startActionMode(next, ActionMode.TYPE_FLOATING)
                            if (next.mode == null) {
                                toolbar = null
                                invoke.reject("Android floating menu unavailable")
                                return@runOnUiThread
                            }
                            next.updateClassification()
                        } else if (current?.owner == owner) {
                            val textChanged = current.request["selectedText"] != request["selectedText"]
                            val actionsChanged = current.request["items"] != request["items"] || textChanged
                            current.request = request
                            if (textChanged) current.updateClassification()
                            if (actionsChanged) current.mode?.invalidate()
                            current.mode?.invalidateContentRect()
                        }
                    }
                    "closeMenu" -> if (toolbar?.owner == owner) toolbar?.mode?.finish()
                    "magnifier" -> if (Build.VERSION.SDK_INT >= 28) {
                        if (owner != magnifierOwner) dismissMagnifier()
                        @Suppress("DEPRECATION")
                        val lens = magnifier ?: Magnifier(view).also { magnifier = it }
                        magnifierOwner = owner
                        lens.show(request["x"].floatValue(), request["y"].floatValue())
                    }
                    "closeMagnifier" -> if (owner == magnifierOwner) dismissMagnifier()
                    else -> error("Unknown text selection operation")
                }
                invoke.resolve()
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Android text selection failed")
            }
        }
    }

    private inner class Toolbar(val owner: String, val events: Channel, var request: JsonNode) :
        ActionMode.Callback2() {
        var mode: ActionMode? = null
        private var back: OnBackPressedCallback? = null
        private var classification: Future<*>? = null
        private var smartActions = emptyList<Pair<String, PendingIntent>>()
        private var selectionVersion = 0

        fun updateClassification() {
            val version = ++selectionVersion
            classification?.cancel(true)
            smartActions = emptyList()
            val text = request.path("selectedText").asText("")
            if (Build.VERSION.SDK_INT < 28 || text.isBlank()) return
            val worker = classifierThread ?: Executors.newSingleThreadExecutor().also { classifierThread = it }
            classification = worker.submit {
                val actions = try {
                    val input = TextClassification.Request.Builder(text, 0, text.length)
                        .setDefaultLocales(activity.resources.configuration.locales).build()
                    activity.getSystemService(TextClassificationManager::class.java)?.textClassifier
                        ?.classifyText(input)?.actions.orEmpty().filter { it.isEnabled }
                        .map { it.title.toString() to it.actionIntent }
                } catch (_: RuntimeException) {
                    emptyList()
                }
                activity.runOnUiThread {
                    if (toolbar === this && version == selectionVersion && actions.isNotEmpty()) {
                        smartActions = actions
                        mode?.invalidate()
                    }
                }
            }
        }

        fun performSmartAction(index: Int) {
            val action = smartActions.getOrNull(index) ?: return
            mode?.finish()
            action.second.send()
        }

        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            // This mode sits above the WebView's route and history back handlers.
            val host = activity as? AppCompatActivity
            if (host != null) {
                val callback = object : OnBackPressedCallback(true) {
                    override fun handleOnBackPressed() = mode.finish()
                }
                host.onBackPressedDispatcher.addCallback(host, callback)
                back = callback
            }
            return true
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            menu.clear()
            for ((index, action) in request["items"].withIndex()) {
                menu.add(Menu.NONE, index + 1, index, action["label"].asText()).apply {
                    isEnabled = action["enabled"].asBoolean()
                    setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                }
            }
            for ((index, action) in smartActions.withIndex()) {
                menu.add(1, -1 - index, request["items"].size() + index, action.first)
                    .setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
            }
            return true
        }

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
            val above = request["above"]
            val below = request["below"]
            outRect.set(above["x"].floatValue().roundToInt(), above["y"].floatValue().roundToInt(),
                below["x"].floatValue().roundToInt(), below["y"].floatValue().roundToInt())
            outRect.sort()
            if (outRect.width() == 0) outRect.right++
            if (outRect.height() == 0) outRect.bottom++
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            if (toolbar !== this || !item.isEnabled) return false
            events.send(JSObject().apply {
                put("owner", owner)
                if (item.groupId == 1) put("smartIndex", -1 - item.itemId)
                else put("index", item.itemId - 1)
                put("revision", request["revision"].asInt())
            })
            return true
        }

        override fun onDestroyActionMode(mode: ActionMode) = dismiss()

        fun dismiss() {
            classification?.cancel(true)
            smartActions = emptyList()
            back?.remove()
            back = null
            if (toolbar === this) toolbar = null
            mode = null
            events.send(JSObject().apply {
                put("owner", owner)
                put("dismissed", true)
            })
        }
    }

    private fun dismissMagnifier() {
        if (Build.VERSION.SDK_INT >= 28) magnifier?.dismiss()
        magnifier = null
        magnifierOwner = null
    }

    fun dismiss() {
        toolbar?.mode?.finish()
        dismissMagnifier()
    }

    fun close() {
        dismiss()
        processors.close()
        classifierThread?.shutdownNow()
        classifierThread = null
        events = null
        webView = null
    }
}
