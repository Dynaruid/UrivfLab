// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import androidx.activity.result.ActivityResult
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import com.fasterxml.jackson.databind.JsonNode

internal class ProcessTextController(private val activity: Activity) {
    private var pending: Invoke? = null

    private fun intent() = Intent(Intent.ACTION_PROCESS_TEXT).setType("text/plain")

    @Suppress("DEPRECATION")
    private fun handlers() = activity.packageManager.queryIntentActivities(intent(), 0).filter {
        val info = it.activityInfo
        info.packageName == activity.packageName || (info.exported &&
            (info.permission == null ||
                activity.checkSelfPermission(info.permission) == PackageManager.PERMISSION_GRANTED))
    }

    fun query(invoke: Invoke) {
        val actions = JSObject()
        for (handler in handlers()) {
            val info = handler.activityInfo
            val id = ComponentName(info.packageName, info.name).flattenToString()
            actions.put(id, handler.loadLabel(activity.packageManager).toString())
        }
        invoke.resolve(actions)
    }

    fun launch(invoke: Invoke, request: JsonNode, start: (Invoke, Intent) -> Unit) {
        check(pending == null) { "A text processor is already open" }
        val target = ComponentName.unflattenFromString(request["id"].textValue())
        require(target != null && handlers().any {
            it.activityInfo.packageName == target.packageName && it.activityInfo.name == target.className
        }) { "Text processor unavailable" }
        val text = request["text"].textValue()
        require(!text.isNullOrBlank() && request["readOnly"].isBoolean)
        val intent = intent().setComponent(target)
            .putExtra(Intent.EXTRA_PROCESS_TEXT, text)
            .putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, request["readOnly"].booleanValue())
        pending = invoke
        try {
            start(invoke, intent)
        } catch (error: Exception) {
            pending = null
            throw error
        }
    }

    fun result(invoke: Invoke, result: ActivityResult) {
        if (pending !== invoke) return
        pending = null
        val text = if (result.resultCode == Activity.RESULT_OK)
            result.data?.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString() else null
        invoke.resolve(JSObject().apply { if (text != null) put("text", text) })
    }

    fun close() {
        pending?.resolve(JSObject())
        pending = null
    }
}
