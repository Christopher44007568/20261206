package orch

import (
	"fmt"
	"strconv"
	"strings"
	"unicode"
)

// 表达式语言（无外部依赖、无副作用）：
//
//	字面量：数字、"字符串"、'字符串'、true、false、null
//	引用  ：字段 ID（字母/下划线开头，可含数字/中文/点？这里允许 Unicode 字母数字与 _-）
//	运算  ：+ - * / %、== != > >= < <=、&& || !、三元 cond ? a : b、x in [a,b]
//
// 缺失引用不会被伪造为 0 或空串：求值返回 ErrMissingRef，
// 由引擎把对应计算标记为 blocked。

var ErrMissingRef = fmt.Errorf("missing field reference")

type exprTokenKind int

const (
	tkNumber exprTokenKind = iota
	tkString
	tkIdent
	tkOp
	tkEOF
)

type exprToken struct {
	kind exprTokenKind
	text string
	num  float64
	pos  int
}

func tokenizeExpr(src string) ([]exprToken, error) {
	var toks []exprToken
	runes := []rune(src)
	i := 0
	for i < len(runes) {
		c := runes[i]
		if unicode.IsSpace(c) {
			i++
			continue
		}
		pos := i
		if c >= '0' && c <= '9' || c == '.' && i+1 < len(runes) && runes[i+1] >= '0' && runes[i+1] <= '9' {
			start := i
			dot := false
			for i < len(runes) {
				ch := runes[i]
				if ch >= '0' && ch <= '9' {
					i++
				} else if ch == '.' && !dot {
					dot = true
					i++
				} else {
					break
				}
			}
			text := string(runes[start:i])
			n, err := strconv.ParseFloat(text, 64)
			if err != nil {
				return nil, fmt.Errorf("表达式第 %d 位数字非法: %q", pos+1, text)
			}
			toks = append(toks, exprToken{kind: tkNumber, text: text, num: n, pos: pos})
			continue
		}
		if c == '"' || c == '\'' {
			quote := c
			i++
			var sb strings.Builder
			closed := false
			for i < len(runes) {
				ch := runes[i]
				if ch == '\\' && i+1 < len(runes) {
					i++
					switch runes[i] {
					case 'n':
						sb.WriteByte('\n')
					case 't':
						sb.WriteByte('\t')
					case '"':
						sb.WriteByte('"')
					case '\'':
						sb.WriteByte('\'')
					case '\\':
						sb.WriteByte('\\')
					default:
						sb.WriteRune(runes[i])
					}
					i++
					continue
				}
				if ch == quote {
					i++
					closed = true
					break
				}
				sb.WriteRune(ch)
				i++
			}
			if !closed {
				return nil, fmt.Errorf("表达式第 %d 位字符串未闭合", pos+1)
			}
			toks = append(toks, exprToken{kind: tkString, text: sb.String(), pos: pos})
			continue
		}
		if isIdentStart(c) {
			start := i
			for i < len(runes) && isIdentPart(runes[i]) {
				i++
			}
			text := string(runes[start:i])
			toks = append(toks, exprToken{kind: tkIdent, text: text, pos: pos})
			continue
		}
		two := ""
		if i+1 < len(runes) {
			two = string(c) + string(runes[i+1])
		}
		switch two {
		case "==", "!=", ">=", "<=", "&&", "||":
			toks = append(toks, exprToken{kind: tkOp, text: two, pos: pos})
			i += 2
			continue
		}
		switch c {
		case '+', '-', '*', '/', '%', '>', '<', '!', '?', ':', '(', ')', '[', ']', ',':
			toks = append(toks, exprToken{kind: tkOp, text: string(c), pos: pos})
			i++
			continue
		}
		return nil, fmt.Errorf("表达式第 %d 位存在无法识别的字符 %q", pos+1, string(c))
	}
	toks = append(toks, exprToken{kind: tkEOF, text: "", pos: len(runes)})
	return toks, nil
}

func isIdentStart(c rune) bool {
	return c == '_' || c == '-' || unicode.IsLetter(c)
}

func isIdentPart(c rune) bool {
	return isIdentStart(c) || unicode.IsDigit(c)
}

// AST 节点。
type exprNode interface{ node() }

type literalNode struct{ value any }
type identNode struct{ name string }
type unaryNode struct {
	op   string
	expr exprNode
}
type binaryNode struct {
	op    string
	left  exprNode
	right exprNode
}
type ternaryNode struct {
	cond exprNode
	then exprNode
	els  exprNode
}
type inNode struct {
	left exprNode
	list []exprNode
}

func (*literalNode) node() {}
func (*identNode) node()   {}
func (*unaryNode) node()   {}
func (*binaryNode) node()  {}
func (*ternaryNode) node() {}
func (*inNode) node()      {}

type exprParser struct {
	toks []exprToken
	idx  int
}

func parseExpr(src string) (exprNode, error) {
	toks, err := tokenizeExpr(src)
	if err != nil {
		return nil, err
	}
	p := &exprParser{toks: toks}
	n, err := p.parseTernary()
	if err != nil {
		return nil, err
	}
	if p.peek().kind != tkEOF {
		return nil, fmt.Errorf("表达式第 %d 位附近有多余 token %q", p.peek().pos+1, p.peek().text)
	}
	return n, nil
}

func (p *exprParser) peek() exprToken { return p.toks[p.idx] }
func (p *exprParser) next() exprToken {
	t := p.toks[p.idx]
	if p.idx < len(p.toks)-1 {
		p.idx++
	}
	return t
}
func (p *exprParser) acceptOp(text string) bool {
	t := p.peek()
	if t.kind == tkOp && t.text == text {
		p.next()
		return true
	}
	return false
}

func (p *exprParser) parseTernary() (exprNode, error) {
	cond, err := p.parseOr()
	if err != nil {
		return nil, err
	}
	if p.acceptOp("?") {
		thenN, err := p.parseTernary()
		if err != nil {
			return nil, err
		}
		if !p.acceptOp(":") {
			return nil, fmt.Errorf("三元表达式缺少 ':'（第 %d 位）", p.peek().pos+1)
		}
		elsN, err := p.parseTernary()
		if err != nil {
			return nil, err
		}
		return &ternaryNode{cond: cond, then: thenN, els: elsN}, nil
	}
	return cond, nil
}

func (p *exprParser) parseOr() (exprNode, error) {
	left, err := p.parseAnd()
	if err != nil {
		return nil, err
	}
	for p.peek().kind == tkOp && p.peek().text == "||" {
		op := p.next()
		right, err := p.parseAnd()
		if err != nil {
			return nil, err
		}
		left = &binaryNode{op: op.text, left: left, right: right}
	}
	return left, nil
}

func (p *exprParser) parseAnd() (exprNode, error) {
	left, err := p.parseEquality()
	if err != nil {
		return nil, err
	}
	for p.peek().kind == tkOp && p.peek().text == "&&" {
		op := p.next()
		right, err := p.parseEquality()
		if err != nil {
			return nil, err
		}
		left = &binaryNode{op: op.text, left: left, right: right}
	}
	return left, nil
}

func (p *exprParser) parseEquality() (exprNode, error) {
	left, err := p.parseComparison()
	if err != nil {
		return nil, err
	}
	for {
		t := p.peek()
		if t.kind == tkOp && (t.text == "==" || t.text == "!=") {
			op := p.next()
			right, err := p.parseComparison()
			if err != nil {
				return nil, err
			}
			left = &binaryNode{op: op.text, left: left, right: right}
			continue
		}
		if t.kind == tkIdent && t.text == "in" {
			p.next()
			list, err := p.parseList()
			if err != nil {
				return nil, err
			}
			left = &inNode{left: left, list: list}
			continue
		}
		return left, nil
	}
}

func (p *exprParser) parseList() ([]exprNode, error) {
	if !p.acceptOp("[") {
		return nil, fmt.Errorf("'in' 后需要 [列表]（第 %d 位）", p.peek().pos+1)
	}
	var list []exprNode
	if p.acceptOp("]") {
		return list, nil
	}
	for {
		n, err := p.parseTernary()
		if err != nil {
			return nil, err
		}
		list = append(list, n)
		if p.acceptOp(",") {
			continue
		}
		if p.acceptOp("]") {
			return list, nil
		}
		return nil, fmt.Errorf("列表缺少 ']'（第 %d 位）", p.peek().pos+1)
	}
}

func (p *exprParser) parseComparison() (exprNode, error) {
	left, err := p.parseAdd()
	if err != nil {
		return nil, err
	}
	for {
		t := p.peek()
		if t.kind == tkOp && (t.text == ">" || t.text == ">=" || t.text == "<" || t.text == "<=") {
			op := p.next()
			right, err := p.parseAdd()
			if err != nil {
				return nil, err
			}
			left = &binaryNode{op: op.text, left: left, right: right}
			continue
		}
		return left, nil
	}
}

func (p *exprParser) parseAdd() (exprNode, error) {
	left, err := p.parseMul()
	if err != nil {
		return nil, err
	}
	for {
		t := p.peek()
		if t.kind == tkOp && (t.text == "+" || t.text == "-") {
			op := p.next()
			right, err := p.parseMul()
			if err != nil {
				return nil, err
			}
			left = &binaryNode{op: op.text, left: left, right: right}
			continue
		}
		return left, nil
	}
}

func (p *exprParser) parseMul() (exprNode, error) {
	left, err := p.parseUnary()
	if err != nil {
		return nil, err
	}
	for {
		t := p.peek()
		if t.kind == tkOp && (t.text == "*" || t.text == "/" || t.text == "%") {
			op := p.next()
			right, err := p.parseUnary()
			if err != nil {
				return nil, err
			}
			left = &binaryNode{op: op.text, left: left, right: right}
			continue
		}
		return left, nil
	}
}

func (p *exprParser) parseUnary() (exprNode, error) {
	t := p.peek()
	if t.kind == tkOp && (t.text == "!" || t.text == "-") {
		p.next()
		e, err := p.parseUnary()
		if err != nil {
			return nil, err
		}
		return &unaryNode{op: t.text, expr: e}, nil
	}
	return p.parsePrimary()
}

func (p *exprParser) parsePrimary() (exprNode, error) {
	t := p.peek()
	switch t.kind {
	case tkNumber:
		p.next()
		return &literalNode{value: t.num}, nil
	case tkString:
		p.next()
		return &literalNode{value: t.text}, nil
	case tkIdent:
		switch t.text {
		case "true":
			p.next()
			return &literalNode{value: true}, nil
		case "false":
			p.next()
			return &literalNode{value: false}, nil
		case "null", "nil":
			p.next()
			return &literalNode{value: nil}, nil
		}
		p.next()
		return &identNode{name: t.text}, nil
	case tkOp:
		if t.text == "(" {
			p.next()
			n, err := p.parseTernary()
			if err != nil {
				return nil, err
			}
			if !p.acceptOp(")") {
				return nil, fmt.Errorf("括号未闭合（第 %d 位）", p.peek().pos+1)
			}
			return n, nil
		}
	}
	return nil, fmt.Errorf("第 %d 位出现意外 token %q", t.pos+1, t.text)
}

// EvalExpr 解析并求值表达式。values 中缺失的字段引用返回 ErrMissingRef。
func EvalExpr(src string, values map[string]any) (any, error) {
	node, err := parseExpr(src)
	if err != nil {
		return nil, err
	}
	return evalNode(node, values)
}

// ExtractRefs 返回表达式中出现的全部标识符（字段引用候选），去重保序。
func ExtractRefs(src string) ([]string, error) {
	node, err := parseExpr(src)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var refs []string
	var walk func(e exprNode)
	walk = func(e exprNode) {
		switch n := e.(type) {
		case *identNode:
			if !seen[n.name] {
				seen[n.name] = true
				refs = append(refs, n.name)
			}
		case *unaryNode:
			walk(n.expr)
		case *binaryNode:
			walk(n.left)
			walk(n.right)
		case *ternaryNode:
			walk(n.cond)
			walk(n.then)
			walk(n.els)
		case *inNode:
			walk(n.left)
			for _, l := range n.list {
				walk(l)
			}
		}
	}
	walk(node)
	return refs, nil
}

func evalNode(n exprNode, values map[string]any) (any, error) {
	switch v := n.(type) {
	case *literalNode:
		return v.value, nil
	case *identNode:
		val, ok := values[v.name]
		if !ok {
			return nil, fmt.Errorf("%w: %s", ErrMissingRef, v.name)
		}
		return val, nil
	case *unaryNode:
		x, err := evalNode(v.expr, values)
		if err != nil {
			return nil, err
		}
		switch v.op {
		case "!":
			return !truthy(x), nil
		case "-":
			num, ok := toNumber(x)
			if !ok {
				return nil, fmt.Errorf("一元 '-' 不能作用于 %v", x)
			}
			return -num, nil
		}
	case *ternaryNode:
		c, err := evalNode(v.cond, values)
		if err != nil {
			return nil, err
		}
		if truthy(c) {
			return evalNode(v.then, values)
		}
		return evalNode(v.els, values)
	case *inNode:
		left, err := evalNode(v.left, values)
		if err != nil {
			return nil, err
		}
		for _, item := range v.list {
			rv, err := evalNode(item, values)
			if err != nil {
				return nil, err
			}
			if valuesEqual(left, rv) {
				return true, nil
			}
		}
		return false, nil
	case *binaryNode:
		return evalBinary(v, values)
	}
	return nil, fmt.Errorf("未知 AST 节点")
}

func evalBinary(n *binaryNode, values map[string]any) (any, error) {
	if n.op == "&&" || n.op == "||" {
		l, err := evalNode(n.left, values)
		if err != nil {
			return nil, err
		}
		lt := truthy(l)
		if n.op == "&&" {
			if !lt {
				return false, nil
			}
			r, err := evalNode(n.right, values)
			if err != nil {
				return nil, err
			}
			return truthy(r), nil
		}
		if lt {
			return true, nil
		}
		r, err := evalNode(n.right, values)
		if err != nil {
			return nil, err
		}
		return truthy(r), nil
	}
	l, err := evalNode(n.left, values)
	if err != nil {
		return nil, err
	}
	r, err := evalNode(n.right, values)
	if err != nil {
		return nil, err
	}
	switch n.op {
	case "==":
		return valuesEqual(l, r), nil
	case "!=":
		return !valuesEqual(l, r), nil
	case "+":
		if ls, ok := l.(string); ok {
			return ls + toString(r), nil
		}
		if rs, ok := r.(string); ok {
			return toString(l) + rs, nil
		}
		ln, lok := toNumber(l)
		rn, rok := toNumber(r)
		if !lok || !rok {
			return nil, fmt.Errorf("'+' 不能作用于 %v 与 %v", l, r)
		}
		return ln + rn, nil
	case "-", "*", "/", "%":
		ln, lok := toNumber(l)
		rn, rok := toNumber(r)
		if !lok || !rok {
			return nil, fmt.Errorf("%s 不能作用于 %v 与 %v", n.op, l, r)
		}
		switch n.op {
		case "-":
			return ln - rn, nil
		case "*":
			return ln * rn, nil
		case "/":
			if rn == 0 {
				return nil, fmt.Errorf("除数为零")
			}
			return ln / rn, nil
		case "%":
			if rn == 0 {
				return nil, fmt.Errorf("取模除数为零")
			}
			return mathMod(ln, rn), nil
		}
	case ">", ">=", "<", "<=":
		return compare(n.op, l, r)
	}
	return nil, fmt.Errorf("不支持的运算符 %s", n.op)
}

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case float64:
		return x != 0
	case int:
		return x != 0
	case string:
		return x != ""
	case []any:
		return len(x) > 0
	default:
		return true
	}
}

func toNumber(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case float32:
		return float64(x), true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case jsonNumber:
		f, err := strconv.ParseFloat(x.String(), 64)
		return f, err == nil
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return 0, false
		}
		f, err := strconv.ParseFloat(s, 64)
		return f, err == nil
	case bool:
		if x {
			return 1, true
		}
		return 0, true
	case nil:
		return 0, false
	}
	return 0, false
}

// jsonNumber 避免直接依赖 encoding/json 的类型别名循环，用本地定义。
type jsonNumber = interface{ String() string }

func toString(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		if x == float64(int64(x)) && !strings.Contains(strconv.FormatFloat(x, 'f', -1, 64), "e") {
			return strconv.FormatInt(int64(x), 10)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	default:
		return fmt.Sprintf("%v", x)
	}
}

func valuesEqual(a, b any) bool {
	if isEmptyCompare(a) && isEmptyCompare(b) {
		return true
	}
	if a == nil || b == nil {
		return false
	}
	if an, ok := toNumber(a); ok {
		if bn, ok2 := toNumber(b); ok2 {
			return an == bn
		}
	}
	return toString(a) == toString(b)
}

func isEmptyCompare(v any) bool {
	if v == nil {
		return true
	}
	if s, ok := v.(string); ok {
		return strings.TrimSpace(s) == ""
	}
	return false
}

func compare(op string, a, b any) (bool, error) {
	if a == nil || b == nil {
		return false, nil
	}
	an, aok := toNumber(a)
	bn, bok := toNumber(b)
	if aok && bok {
		switch op {
		case ">":
			return an > bn, nil
		case ">=":
			return an >= bn, nil
		case "<":
			return an < bn, nil
		case "<=":
			return an <= bn, nil
		}
	}
	as, bs := toString(a), toString(b)
	switch op {
	case ">":
		return as > bs, nil
	case ">=":
		return as >= bs, nil
	case "<":
		return as < bs, nil
	case "<=":
		return as <= bs, nil
	}
	return false, fmt.Errorf("未知比较符 %s", op)
}

func mathMod(a, b float64) float64 {
	return a - float64(int64(a/b))*b
}
