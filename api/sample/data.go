package main

// APIVersion 标明样例接口的响应版本；头部与载荷同时输出。
const APIVersion = "sample-api/1.0"

// Record 是样例记录。字段稳定，接口不返回任何选择状态（selected），
// 页面选择完全由浏览器侧基于稳定 id 维护。
type Record struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	City  string `json:"city"`
	Score int    `json:"score"`
}

// records 生成确定性的样例数据：同一查询永远得到同一批 id，
// 便于本地测试断言“响应版本标明”与“不改变页面选择”。
func records() []Record {
	cities := []string{"Beijing", "Shanghai", "Guangzhou", "Shenzhen", "Hangzhou"}
	out := make([]Record, 0, 40)
	for i := 1; i <= 40; i++ {
		out = append(out, Record{
			ID:    recordID(i),
			Name:  "Item " + itoa(i),
			City:  cities[(i-1)%len(cities)],
			Score: ((i * 7) % 100),
		})
	}
	return out
}

func recordID(i int) string {
	return "rec-" + itoa(i)
}

func filterRecords(all []Record, q string) []Record {
	if q == "" {
		return all
	}
	out := make([]Record, 0)
	for _, rec := range all {
		if containsFold(rec.Name, q) || containsFold(rec.City, q) || containsFold(rec.ID, q) {
			out = append(out, rec)
		}
	}
	return out
}

func paginate(items []Record, page, pageSize int) []Record {
	start := (page - 1) * pageSize
	if start >= len(items) {
		return []Record{}
	}
	end := start + pageSize
	if end > len(items) {
		end = len(items)
	}
	return items[start:end]
}

func containsFold(haystack, needle string) bool {
	return len(needle) > 0 && indexFold(haystack, needle) >= 0
}

func indexFold(s, substr string) int {
	ls, lsub := len(s), len(substr)
	if lsub > ls {
		return -1
	}
	for i := 0; i+lsub <= ls; i++ {
		match := true
		for j := 0; j < lsub; j++ {
			if lowerByte(s[i+j]) != lowerByte(substr[j]) {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

func lowerByte(b byte) byte {
	if b >= 'A' && b <= 'Z' {
		return b + ('a' - 'A')
	}
	return b
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	neg := i < 0
	if neg {
		i = -i
	}
	var buf [20]byte
	pos := len(buf)
	for i > 0 {
		pos--
		buf[pos] = byte('0' + i%10)
		i /= 10
	}
	if neg {
		pos--
		buf[pos] = '-'
	}
	return string(buf[pos:])
}
