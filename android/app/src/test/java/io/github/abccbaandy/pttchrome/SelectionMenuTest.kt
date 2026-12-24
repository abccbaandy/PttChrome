package io.github.abccbaandy.pttchrome

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 原生選字列上由網頁給的項目：清單解析、要不要加、排在哪。 */
class SelectionMenuTest {
    @Test
    fun `分享的文字每行後面的空白去掉，行首縮排、字中間的空白與空行留著`() {
        assertEquals("甲\n\n 乙 丙", SelectionMenu.cleanText("甲\u00a0\u00a0\n\u00a0\n\u00a0乙\u00a0丙\u3000 "))
    }

    @Test fun parseKeepsOrderAndDropsBadEntries() {
        val json = """[{"id":"google","title":"Google"},{"id":"","title":"x"},{"id":"a"},3,
            {"id":"c1","title":"維基百科"},{"id":"google","title":"重複"}]"""
        assertEquals(
            listOf(SelectionMenuItem("google", "Google"), SelectionMenuItem("c1", "維基百科")),
            SelectionMenu.parse(JSONArray(json))
        )
        assertEquals(emptyList<SelectionMenuItem>(), SelectionMenu.parse(null))
    }

    @Test fun parseIsBounded() {
        val a = JSONArray()
        repeat(100) { a.put(org.json.JSONObject().put("id", "i$it").put("title", "t$it")) }
        assertEquals(SelectionMenu.MAX_ITEMS, SelectionMenu.parse(a).size)
    }

    @Test fun itemsShareTheOrderOfCopy() {
        // Android 14 模擬器（Chrome 113）量到的一條：系統的文字分類項目在「複製」前面。
        val menu = listOf("翻譯" to 1, "複製" to 3, "分享" to 5, "全部選取" to 6)
        assertEquals(3, SelectionMenu.insertOrder(menu, "複製", "剪下"))
    }

    @Test fun inputFieldsAndPasteBarAreLeftAlone() {
        assertNull(SelectionMenu.insertOrder(listOf("剪下" to 2, "複製" to 3, "貼上" to 4), "複製", "剪下"))
        assertNull(SelectionMenu.insertOrder(listOf("貼上" to 4, "全部選取" to 6), "複製", "剪下"))
        assertNull(SelectionMenu.insertOrder(emptyList(), "複製", "剪下"))
    }
}
