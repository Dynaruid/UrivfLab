// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.graphics.Rect
import android.os.Build
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.WebView
import android.widget.Magnifier
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import com.fasterxml.jackson.databind.JsonNode
import kotlin.math.roundToInt

@InvokeArg
class TextSelectionArgs {
    lateinit var request: JsonNode
    var onEvent: Channel? = null
}

internal class TextSelectionController(private val activity: Activity) {
    private var webView: WebView? = null
    private var events: Channel? = null
    private var toolbar: Toolbar? = null
    private var magnifier: Magnifier? = null
    private var magnifierOwner: String? = null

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
                        invoke.resolve(JSObject().apply { put("magnifier", Build.VERSION.SDK_INT >= 28) })
                        return@runOnUiThread
                    }
                    "menu" -> {
                        val current = toolbar
                        if (request.path("open").asBoolean()) {
                            current?.mode?.finish()
                            val next = Toolbar(owner, requireNotNull(events), request)
                            toolbar = next
                            next.mode = view.startActionMode(next, ActionMode.TYPE_FLOATING)
                            if (next.mode == null) next.dismiss()
                        } else if (current?.owner == owner) {
                            val actionsChanged = current.request["items"] != request["items"]
                            current.request = request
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
                put("index", item.itemId - 1)
                put("revision", request["revision"].asInt())
            })
            return true
        }

        override fun onDestroyActionMode(mode: ActionMode) = dismiss()

        fun dismiss() {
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
        events = null
        webView = null
    }
}
