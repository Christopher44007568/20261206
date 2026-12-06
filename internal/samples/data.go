package samples

const BizID = "ime-composition-validation"

func init() {
	register(Sample{
		BizID:    BizID,
		Version:  "1.0.0",
		RuleLang: "zh",
		Example:  "你好，世界",
		Fields: []FieldRule{
			{FieldID: "title", Label: "标题", Required: true, MinRunes: 2, MaxRunes: 20,
				Pattern:     `[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\w\s，。、！？-]*`,
				PatternHint: "仅允许中英文、日文假名、朝鲜文及常用标点"},
			{FieldID: "nickname", Label: "昵称", Required: false, MinRunes: 1, MaxRunes: 12},
		},
	})

	register(Sample{
		BizID:      BizID,
		Version:    "1.1.0",
		RuleLang:   "ja",
		Example:    "こんにちは、世界",
		Supersedes: "1.0.0",
		Fields: []FieldRule{
			{FieldID: "title", Label: "タイトル", Required: true, MinRunes: 2, MaxRunes: 24,
				Pattern:     `[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\w\s、。！？・ー]*`,
				PatternHint: "漢字・ひらがな・カタカナと常用記号のみ"},
			{FieldID: "nickname", Label: "ニックネーム", Required: false, MinRunes: 1, MaxRunes: 12},
			{FieldID: "memo", Label: "メモ", Required: false, MinRunes: 0, MaxRunes: 40},
		},
	})

	register(Sample{
		BizID:      BizID,
		Version:    "2.0.0",
		RuleLang:   "ko",
		Example:    "안녕하세요, 세계",
		Supersedes: "1.1.0",
		Fields: []FieldRule{
			{FieldID: "title", Label: "제목", Required: true, MinRunes: 2, MaxRunes: 24,
				Pattern:     `[\p{Script=Hangul}\p{Script=Han}\w\s\.,!？\-]*`,
				PatternHint: "한글, 한자와 자주 쓰는 기호만 허용"},
			{FieldID: "nickname", Label: "닉네임", Required: true, MinRunes: 2, MaxRunes: 12},
			{FieldID: "memo", Label: "메모", Required: false, MinRunes: 0, MaxRunes: 40},
		},
	})
}
