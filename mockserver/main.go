// Command mockserver hosts the pure-frontend signed-link tool and serves
// boundary test vectors for cross-checking.
package main
import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// demoKey is a public demonstration key. It exists only so the frontend can
// cross-check the mock vectors; it is never a real secret.
const demoKey = "demo-hmac-key-20261206"

func normalizeScope(scope string) string {
	parts := strings.Split(scope, ",")
	out := parts[:0]
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return strings.Join(out, ",")
}

func canonical(path string, exp int64, scope string) string {
	return "v1\n" + path + "\n" + strconv.FormatInt(exp, 10) + "\n" + normalizeScope(scope)
}

func sign(key, path string, exp int64, scope string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(canonical(path, exp, scope)))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func buildLink(path string, exp int64, scope string, sig string) string {
	return path + "?exp=" + strconv.FormatInt(exp, 10) +
		"&scope=" + url.QueryEscape(normalizeScope(scope)) +
		"&sig=" + sig
}
type vector struct {
	ID            string `json:"id"`
	Kind          string `json:"kind"` // valid | expired | tampered_sig | tampered_path | permission | malformed
	Desc          string `json:"desc"`
	Link          string `json:"link"`
	RequiredScope string `json:"requiredScope"`
	Exp           int64  `json:"exp,omitempty"`
}

type vectorSet struct {
	GeneratedAt int64    `json:"generatedAt"`
	DemoKey     string   `json:"demoKey"`
	Vectors     []vector `json:"vectors"`
}

func buildVectors(now time.Time) vectorSet {
	ts := now.Unix()
	signAt := func(path string, exp int64, scope string) string {
		return sign(demoKey, path, exp, scope)
	}

	validSig := signAt("/reports/2026", ts+300, "read")

	// Tampered signature: flip one character of an otherwise valid signature.
	tamperedSig := []byte(validSig)
	if tamperedSig[0] == 'A' {
		tamperedSig[0] = 'B'
	} else {
		tamperedSig[0] = 'A'
	}

	// Tampered path: signature was made for /reports/2026, link points elsewhere.
	forgedPathSig := signAt("/reports/2026", ts+300, "read")

	return vectorSet{
		GeneratedAt: ts,
		DemoKey:     demoKey,
		Vectors: []vector{
			{ID: "valid_5min", Kind: "valid", Desc: "有效链接：5 分钟后过期，read 权限",
				Link: buildLink("/reports/2026", ts+300, "read", validSig), RequiredScope: "read", Exp: ts + 300},
			{ID: "boundary_plus_2s", Kind: "valid", Desc: "边界：2 秒后过期（生成后立刻验证为通过，随后变为过期）",
				Link: buildLink("/reports/2026", ts+2, "read", signAt("/reports/2026", ts+2, "read")), RequiredScope: "read", Exp: ts + 2},
			{ID: "boundary_now", Kind: "expired", Desc: "边界：过期时间等于当前时间（exp <= now 视为过期）",
				Link: buildLink("/reports/2026", ts, "read", signAt("/reports/2026", ts, "read")), RequiredScope: "read", Exp: ts},
			{ID: "expired_1s", Kind: "expired", Desc: "已过期：1 秒前过期",
				Link: buildLink("/reports/2026", ts-1, "read", signAt("/reports/2026", ts-1, "read")), RequiredScope: "read", Exp: ts - 1},
			{ID: "tampered_sig", Kind: "tampered_sig", Desc: "篡改签名：签名首字符被替换",
				Link: buildLink("/reports/2026", ts+300, "read", string(tamperedSig)), RequiredScope: "read", Exp: ts + 300},
			{ID: "tampered_path", Kind: "tampered_path", Desc: "篡改路径：签名属于 /reports/2026，链接指向 /admin/panel",
				Link: buildLink("/admin/panel", ts+300, "read", forgedPathSig), RequiredScope: "read", Exp: ts + 300},
			{ID: "scope_insufficient", Kind: "permission", Desc: "权限不足：链接仅含 read，业务要求 write",
				Link: buildLink("/reports/2026", ts+300, "read", validSig), RequiredScope: "write", Exp: ts + 300},
			{ID: "malformed_missing_sig", Kind: "malformed", Desc: "格式错误：缺少 sig 参数",
				Link: "/reports/2026?exp=" + strconv.FormatInt(ts+300, 10) + "&scope=read", RequiredScope: "read"},
			{ID: "malformed_bad_exp", Kind: "malformed", Desc: "格式错误：exp 不是整数",
				Link: "/reports/2026?exp=tomorrow&scope=read&sig=" + validSig, RequiredScope: "read"},
			{ID: "malformed_bad_sig", Kind: "malformed", Desc: "格式错误：sig 不是合法的 base64url 或长度不对",
				Link: buildLink("/reports/2026", ts+300, "read", "!!!not-base64url!!!"), RequiredScope: "read"},
		},
	}
}
func main() {
	addr := flag.String("addr", ":8091", "listen address")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("GET /api/testvectors", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(buildVectors(time.Now()))
	})
	mux.Handle("/", http.FileServer(http.Dir("web")))

	log.Printf("mock server listening on http://localhost%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
