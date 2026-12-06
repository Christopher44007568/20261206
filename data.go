package main

import (
	"fmt"
	"strings"
)

// Row is one table record shown in the previewer.
type Row struct {
	ID    int    `json:"id"`
	Title string `json:"title"`
	Link  string `json:"link"`
	Note  string `json:"note"`
}

// Dataset is the full boundary corpus plus a content version.
type Dataset struct {
	Version string `json:"version"`
	Rows    []Row  `json:"rows"`
}

const totalRows = 120

// boundaryRows returns a deterministic dataset full of edge cases so the
// preview page can compare layout differences across formats:
// empty fields, HTML-sensitive characters, very long text, unicode,
// malformed links and duplicate titles.
func boundaryRows() []Row {
	rows := make([]Row, 0, totalRows)
	for i := 1; i <= totalRows; i++ {
		rows = append(rows, Row{
			ID:    i,
			Title: fmt.Sprintf("常规记录 %03d", i),
			Link:  fmt.Sprintf("https://example.com/docs/%d", i),
			Note:  fmt.Sprintf("第 %d 条普通备注。", i),
		})
	}
	// Boundary cases overwrite the first slots deterministically.
	rows[0] = Row{ID: 1, Title: "", Link: "", Note: ""}                                                                                                 // all empty
	rows[1] = Row{ID: 2, Title: "<script>alert('x')</script>", Link: "https://a.b/?q=<b>&r=\"s\"", Note: "含 <>&\"' 特殊字符"}                               // HTML-sensitive
	rows[2] = Row{ID: 3, Title: strings.Repeat("长标题", 60), Link: "https://example.com/" + strings.Repeat("p/", 40), Note: strings.Repeat("很长的备注。", 80)} // very long
	rows[3] = Row{ID: 4, Title: "Unicode 🚀 café 中文 العربية", Link: "https://例え.jp/パス?キー=値", Note: "emoji 🎉 与多语言混合"}
	rows[4] = Row{ID: 5, Title: "非链接", Link: "not-a-url", Note: "链接字段不是合法 URL"}
	rows[5] = Row{ID: 6, Title: "换行\n标题", Link: "https://example.com/nl", Note: "第一行\n第二行\r\n第三行"}
	rows[6] = Row{ID: 7, Title: "重复标题", Link: "https://example.com/dup-a", Note: "与下一条标题相同"}
	rows[7] = Row{ID: 8, Title: "重复标题", Link: "https://example.com/dup-b", Note: "与上一条标题相同"}
	rows[8] = Row{ID: 9, Title: "  前后空格  ", Link: " https://example.com/spaces ", Note: "\t制表符与空格\t"}
	rows[9] = Row{ID: 10, Title: "Markdown *star* `code` #hash", Link: "https://example.com/md", Note: "| 管道 | 表格 |\n| --- | --- |"}
	return rows
}
