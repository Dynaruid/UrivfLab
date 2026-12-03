// SPDX-License-Identifier: BSD-3-Clause
package dev.urivf.platform

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.provider.OpenableColumns
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.util.concurrent.Executors

@InvokeArg
class DeviceFileNameArgs {
    lateinit var uri: String
}

internal class DeviceFileNameResolver(private val activity: Activity) {
    private val documentQueries = Executors.newSingleThreadExecutor()

    fun resolve(invoke: Invoke) {
        val uri = Uri.parse(invoke.parseArgs(DeviceFileNameArgs::class.java).uri)
        if (uri.scheme != "content" || activity.checkUriPermission(
                uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION
            ) != PackageManager.PERMISSION_GRANTED) {
            invoke.resolve(JSObject())
            return
        }
        documentQueries.execute {
            val response = JSObject()
            try {
                activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                    ?.use { cursor ->
                        if (cursor.moveToFirst()) response.put("name", cursor.getString(0))
                    }
            } catch (_: Exception) {
                // The provider can revoke the grant between the permission check and the query.
            }
            invoke.resolve(response)
        }
    }

    fun close() {
        documentQueries.shutdownNow()
    }
}
