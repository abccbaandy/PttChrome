package io.github.abccbaandy.pttchrome

import org.json.JSONArray

/** 選字列上由網頁決定的一個項目（bridge 'selectMenu'）。按下去做什麼由網頁的 `pttSelectAction(id)` 回答。 */
data class SelectionMenuItem(val id: String, val title: String)

/** 選字列的純邏輯（JVM test 守護）；接進 WebView 的部分在 [SelectionWebView]。 */
object SelectionMenu {
    /** 只擋壞掉的輸入：一般人不會加到這麼多，放不下的系統自己收進「⋮」。 */
    const val MAX_ITEMS = 30

    fun parse(items: JSONArray?): List<SelectionMenuItem> {
        if (items == null) return emptyList()
        return (0 until items.length()).mapNotNull { i ->
            val o = items.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id")
            val title = o.optString("title")
            if (id.isEmpty() || title.isEmpty()) null else SelectionMenuItem(id, title)
        }.distinctBy { it.id }.take(MAX_ITEMS)
    }

    /**
     * 我們的項目要用的 order：跟「複製」一樣 ⇒ 排在它後面（同 order 照加入順序）。
     * null ＝這一條不加：沒有「複製」（長按輸入框空白處的「貼上」列）、或有「剪下」（輸入框裡選字，
     * 再塞項目會把「貼上」擠進「⋮」）。
     * @param menu 選字列現有的項目：標題 → order
     */
    fun insertOrder(menu: List<Pair<String, Int>>, copy: String, cut: String): Int? =
        if (menu.any { it.first == cut }) null else menu.firstOrNull { it.first == copy }?.second
}
