// Package web 内嵌静态演示界面，使服务可构建为单二进制。
package web

import "embed"

//go:embed *
var FS embed.FS
