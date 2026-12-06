package samples

// FieldRule 描述单个字段的校验规则。字符偏移量均以 Unicode 码点
// （code point）计，与前端 position.js 的位置口径保持一致。
type FieldRule struct {
	FieldID     string `json:"fieldId"`
	Label       string `json:"label"`
	Required    bool   `json:"required"`
	MinRunes    int    `json:"minRunes"`
	MaxRunes    int    `json:"maxRunes"`
	Pattern     string `json:"pattern,omitempty"`
	PatternHint string `json:"patternHint,omitempty"`
}

// Sample 是某个业务标识 + 版本对应的样例数据。
type Sample struct {
	BizID      string      `json:"bizId"`
	Version    string      `json:"version"`
	RuleLang   string      `json:"ruleLang"`
	Fields     []FieldRule `json:"fields"`
	Example    string      `json:"example"`
	Supersedes string      `json:"supersedes,omitempty"`
}
