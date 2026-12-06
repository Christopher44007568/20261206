package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"sort"
	"strings"
)

// Link handling modes.
const (
	LinkPreserve = "preserve" // keep as clickable link / raw URL
	LinkFlatten  = "flatten"  // replace link with its text, drop URL
	LinkFootnote = "footnote" // inline text plus numbered footnote list
)

// Supported export formats.
var supportedFormats = map[string]bool{
	"html":     true,
	"markdown": true,
	"csv":      true,
	"json":     true,
}

const pageSize = 10

// Config is the user-selected export configuration.
type Config struct {
	Format     string `json:"format"`
	PageFrom   int    `json:"pageFrom"`
	PageTo     int    `json:"pageTo"`
	TableTitle string `json:"tableTitle"`
	LinkMode   string `json:"linkMode"`
}

func (c Config) normalize() (Config, error) {
	if !supportedFormats[c.Format] {
		return c, fmt.Errorf("不支持的格式: %q", c.Format)
	}
	switch c.LinkMode {
	case LinkPreserve, LinkFlatten, LinkFootnote:
	default:
		return c, fmt.Errorf("不支持的链接处理方式: %q", c.LinkMode)
	}
	if c.PageFrom < 1 {
		c.PageFrom = 1
	}
	maxPage := (totalRows + pageSize - 1) / pageSize
	if c.PageTo < c.PageFrom {
		c.PageTo = c.PageFrom
	}
	if c.PageTo > maxPage {
		c.PageTo = maxPage
	}
	return c, nil
}

// versionOf hashes content + config so preview and export share one version.
func versionOf(cfg Config, rows []Row) string {
	h := sha256.New()
	enc := json.NewEncoder(h)
	_ = enc.Encode(cfg)
	_ = enc.Encode(rows)
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func rowsForPages(cfg Config, all []Row) []Row {
	start := (cfg.PageFrom - 1) * pageSize
	end := cfg.PageTo * pageSize
	if start > len(all) {
		start = len(all)
	}
	if end > len(all) {
		end = len(all)
	}
	return all[start:end]
}

// Section is one independently updatable preview region. The frontend
// patches only sections whose Key changed (incremental update).
type Section struct {
	Key     string `json:"key"`
	Content string `json:"content"`
}

// Rendered is the result of rendering a config against the dataset.
type Rendered struct {
	Version  string    `json:"version"`
	Config   Config    `json:"config"`
	Mime     string    `json:"mime"`
	Filename string    `json:"filename"`
	Sections []Section `json:"sections"`
}

// render produces the preview/export payload for a normalized config.
func render(cfg Config, all []Row) Rendered {
	rows := rowsForPages(cfg, all)
	version := versionOf(cfg, rows)
	r := Rendered{Version: version, Config: cfg}

	title := cfg.TableTitle
	if title == "" {
		title = "导出预览"
	}

	switch cfg.Format {
	case "html":
		r.Mime = "text/html"
		r.Filename = "export.html"
		r.Sections = renderHTML(title, cfg, rows)
	case "markdown":
		r.Mime = "text/markdown"
		r.Filename = "export.md"
		r.Sections = []Section{{Key: "doc", Content: renderMarkdown(title, cfg, rows)}}
	case "csv":
		r.Mime = "text/csv"
		r.Filename = "export.csv"
		r.Sections = []Section{{Key: "doc", Content: renderCSV(cfg, rows)}}
	case "json":
		r.Mime = "application/json"
		r.Filename = "export.json"
		r.Sections = []Section{{Key: "doc", Content: renderJSON(title, cfg, rows)}}
	}
	return r
}

// linkText applies the link handling mode, returning inline text and
// (for footnote mode) appending to the footnote collector.
func linkText(mode, text, url string, notes *[]string) string {
	if url == "" {
		return text
	}
	switch mode {
	case LinkFlatten:
		return text
	case LinkFootnote:
		*notes = append(*notes, url)
		return fmt.Sprintf("%s[%d]", text, len(*notes))
	default: // preserve
		return fmt.Sprintf("%s (%s)", text, url)
	}
}

func renderHTML(title string, cfg Config, rows []Row) []Section {
	var notes []string
	sections := []Section{
		{Key: "caption", Content: "<caption>" + html.EscapeString(title) + "</caption>"},
		{Key: "head", Content: "<thead><tr><th>ID</th><th>标题</th><th>链接</th><th>备注</th></tr></thead>"},
	}
	for _, row := range rows {
		var b strings.Builder
		b.WriteString(fmt.Sprintf("<tr data-id=\"%d\"><td>%d</td><td>%s</td><td>", row.ID, row.ID, html.EscapeString(row.Title)))
		if row.Link == "" {
			b.WriteString("")
		} else if cfg.LinkMode == LinkPreserve {
			esc := html.EscapeString(row.Link)
			b.WriteString(fmt.Sprintf("<a href=\"%s\">%s</a>", esc, esc))
		} else {
			b.WriteString(html.EscapeString(linkText(cfg.LinkMode, row.Link, row.Link, &notes)))
		}
		b.WriteString("</td><td>" + html.EscapeString(row.Note) + "</td></tr>")
		sections = append(sections, Section{Key: fmt.Sprintf("row-%d", row.ID), Content: b.String()})
	}
	if len(notes) > 0 {
		var f strings.Builder
		f.WriteString("<ol class=\"footnotes\">")
		for i, n := range notes {
			f.WriteString(fmt.Sprintf("<li>[%d] %s</li>", i+1, html.EscapeString(n)))
		}
		f.WriteString("</ol>")
		sections = append(sections, Section{Key: "footnotes", Content: f.String()})
	}
	return sections
}

func renderMarkdown(title string, cfg Config, rows []Row) string {
	var notes []string
	var b strings.Builder
	b.WriteString("# " + title + "\n\n")
	b.WriteString("| ID | 标题 | 链接 | 备注 |\n| --- | --- | --- | --- |\n")
	esc := func(s string) string {
		return strings.ReplaceAll(strings.ReplaceAll(s, "|", "\\|"), "\n", " ")
	}
	for _, row := range rows {
		link := ""
		if row.Link != "" {
			if cfg.LinkMode == LinkPreserve {
				link = fmt.Sprintf("[%s](%s)", row.Link, row.Link)
			} else {
				link = linkText(cfg.LinkMode, row.Link, row.Link, &notes)
			}
		}
		b.WriteString(fmt.Sprintf("| %d | %s | %s | %s |\n", row.ID, esc(row.Title), esc(link), esc(row.Note)))
	}
	for i, n := range notes {
		b.WriteString(fmt.Sprintf("\n[%d]: %s", i+1, n))
	}
	return b.String()
}

func csvField(s string) string {
	if strings.ContainsAny(s, ",\"\n\r") {
		return "\"" + strings.ReplaceAll(s, "\"", "\"\"") + "\""
	}
	return s
}

func renderCSV(cfg Config, rows []Row) string {
	var notes []string
	var b strings.Builder
	b.WriteString("id,title,link,note\n")
	for _, row := range rows {
		link := row.Link
		if cfg.LinkMode != LinkPreserve && link != "" {
			link = linkText(cfg.LinkMode, link, link, &notes)
		}
		b.WriteString(fmt.Sprintf("%d,%s,%s,%s\n", row.ID, csvField(row.Title), csvField(link), csvField(row.Note)))
	}
	return b.String()
}

func renderJSON(title string, cfg Config, rows []Row) string {
	var notes []string
	type outRow struct {
		ID    int    `json:"id"`
		Title string `json:"title"`
		Link  string `json:"link"`
		Note  string `json:"note"`
	}
	out := make([]outRow, 0, len(rows))
	for _, row := range rows {
		link := row.Link
		if cfg.LinkMode != LinkPreserve && link != "" {
			link = linkText(cfg.LinkMode, link, link, &notes)
		}
		out = append(out, outRow{ID: row.ID, Title: row.Title, Link: link, Note: row.Note})
	}
	payload := map[string]any{"title": title, "rows": out}
	if len(notes) > 0 {
		payload["footnotes"] = notes
	}
	buf, _ := json.MarshalIndent(payload, "", "  ")
	return string(buf)
}

// detectConflicts checks a batch of (id, config) pairs and reports any
// contradictory inputs. Contradictions must surface as an error instead
// of being silently merged.
func detectConflicts(items []BatchItem) []string {
	seen := map[int]Config{}
	var conflicts []string
	for _, it := range items {
		cfg, err := it.Config.normalize()
		if err != nil {
			conflicts = append(conflicts, fmt.Sprintf("记录 %d: %v", it.ID, err))
			continue
		}
		if prev, ok := seen[it.ID]; ok {
			if prev != cfg {
				conflicts = append(conflicts,
					fmt.Sprintf("记录 %d 存在互相矛盾的配置，已拒绝合并", it.ID))
			}
			continue
		}
		seen[it.ID] = cfg
	}
	sort.Strings(conflicts)
	return conflicts
}

// BatchItem is one record of a batch preview request.
type BatchItem struct {
	ID     int    `json:"id"`
	Config Config `json:"config"`
}
