package io.github.abccbaandy.pttchrome

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.util.Log
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.inspector.WindowInspector
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.TextView
import androidx.core.net.toUri
import org.json.JSONObject
import org.json.JSONTokener

/**
 * 在 WebView 原生的選字列（複製、分享…）加上網頁給的項目（快速搜尋）。其餘照系統原樣。
 *
 * 清單由網頁**事先**推過來（bridge 'selectMenu' → [setMenuItems]），選字列打開時直接用；打開之後才問網頁的話，
 * 項目會晚一步跳出來。按下去才問網頁要開哪個網址（`pttSelectAction`），拿到的一定是那一刻選到的字。
 * 見 docs/android-app.md「選字列」。
 */
@SuppressLint("ViewConstructor")
class SelectionWebView(context: Context, private val openUrl: (Uri) -> Unit) : WebView(context) {
    private var items: List<SelectionMenuItem> = emptyList()
    private var mode: ActionMode? = null

    fun setMenuItems(next: List<SelectionMenuItem>) {
        if (next == items) return
        items = next
        // 系統自己的「網頁搜尋」（有裝 Google App 的手機才有）跟我們的項目重複。
        settings.disabledActionModeMenuItems =
            if (next.isEmpty()) WebSettings.MENU_ITEM_NONE else WebSettings.MENU_ITEM_WEB_SEARCH
        mode?.invalidate()
    }

    override fun startActionMode(callback: ActionMode.Callback, type: Int): ActionMode? =
        super.startActionMode(Wrapped(callback), type)

    private inner class Wrapped(private val inner: ActionMode.Callback) : ActionMode.Callback2() {
        /** 這條選字列上我們的項目（itemId － ID_BASE 是索引）；清單中途換掉也不會對錯。 */
        private var shown: List<SelectionMenuItem> = emptyList()

        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            val ok = inner.onCreateActionMode(mode, menu)
            if (ok) {
                this@SelectionWebView.mode = mode
                if (BuildConfig.DEBUG) postDelayed(Probe(mode), PROBE_MS)
            }
            return ok
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            // WebView 每次都整份重加、不清舊的 ⇒ 不先清掉，重整（invalidate）之後每一項都有兩份。
            menu.clear()
            val changed = inner.onPrepareActionMode(mode, menu)
            val now = (0 until menu.size()).map { menu.getItem(it) }.map { it.title.toString() to it.order }
            val order = SelectionMenu.insertOrder(
                now, context.getString(android.R.string.copy), context.getString(android.R.string.cut)
            )
            shown = if (order == null) emptyList() else items
            // ALWAYS：WebView 的「複製」也是。用 IF_ROOM 會被排到所有 ALWAYS 的後面。
            shown.forEachIndexed { i, item ->
                menu.add(GROUP, ID_BASE + i, order ?: 0, item.title).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
            }
            if (BuildConfig.DEBUG) {
                Log.i(TAG, "menu " + (0 until menu.size()).joinToString("|") { menu.getItem(it).title.toString() })
            }
            return changed || shown.isNotEmpty()
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            if (item.groupId != GROUP) return inner.onActionItemClicked(mode, item)
            val id = shown.getOrNull(item.itemId - ID_BASE)?.id ?: return true
            evaluateJavascript("window.pttSelectAction ? window.pttSelectAction(${JSONObject.quote(id)}) : null") { s ->
                val url = (JSONTokener(s ?: "null").nextValue() as? String)?.toUri()
                if (BuildConfig.DEBUG) Log.i(TAG, "action $id $url")
                if (url != null && (url.scheme == "https" || url.scheme == "http")) openUrl(url)
                mode.finish()
            }
            return true
        }

        override fun onDestroyActionMode(mode: ActionMode) {
            if (this@SelectionWebView.mode === mode) this@SelectionWebView.mode = null
            inner.onDestroyActionMode(mode)
        }

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
            if (inner is ActionMode.Callback2) inner.onGetContentRect(mode, view, outRect)
            else super.onGetContentRect(mode, view, outRect)
        }
    }

    /**
     * 只有 debug 版：選字列是另一個視窗，模擬器 e2e 的 UIAutomator 讀不到它 ⇒ 把看得見的項目與位置寫進 logcat
     *（tests/e2e/android/native_select.android.spec.js）。選字列還開著就一直看，有變才寫。
     */
    private inner class Probe(private val watched: ActionMode) : Runnable {
        private var last = ""

        @SuppressLint("DiscouragedApi") // 系統資源沒有公開常數
        override fun run() {
            if (mode !== watched) return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val text = resources.getIdentifier("floating_toolbar_menu_item_text", "id", "android")
                val more = resources.getIdentifier("overflow", "id", "android")
                val out = StringBuilder()
                WindowInspector.getGlobalWindowViews().forEach { root ->
                    val found = ArrayList<View>()
                    collect(root, setOf(text, more), found)
                    found.filter { it.isShown && it.width > 0 }.forEach { v ->
                        val at = IntArray(2).also { v.getLocationOnScreen(it) }
                        val label = if (v.id == more) "⋮" else (v as? TextView)?.text ?: ""
                        out.append("$label@${at[0] + v.width / 2},${at[1] + v.height / 2}|")
                    }
                }
                if (out.toString() != last) {
                    last = out.toString()
                    Log.i(TAG, "shown $last")
                }
            }
            postDelayed(this, PROBE_MS)
        }

        private fun collect(v: View, ids: Set<Int>, out: MutableList<View>) {
            if (v.id in ids) out.add(v)
            if (v is android.view.ViewGroup) for (i in 0 until v.childCount) collect(v.getChildAt(i), ids, out)
        }
    }

    private companion object {
        const val TAG = "PttSelect"
        const val GROUP = 0x5e1
        const val ID_BASE = 0x5e100
        const val PROBE_MS = 400L
    }
}
