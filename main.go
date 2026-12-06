package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "scan":
			os.Exit(runCLIScan(os.Args[2:]))
		case "apply":
			os.Exit(runCLIApply(os.Args[2:]))
		case "revert":
			os.Exit(runCLIRevert(os.Args[2:]))
		case "help", "-h", "--help":
			printUsage()
			return
		}
	}
	os.Exit(runServer(os.Args[1:]))
}

func runServer(args []string) int {
	fs := flag.NewFlagSet("css-logical-preview", flag.ContinueOnError)
	addr := fs.String("addr", "", "listen address (default 127.0.0.1:18022; PORT/ADDR env supported)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	listenAddr := strings.TrimSpace(*addr)
	if listenAddr == "" {
		if envAddr := strings.TrimSpace(os.Getenv("ADDR")); envAddr != "" {
			listenAddr = envAddr
		} else if port := strings.TrimSpace(os.Getenv("PORT")); port != "" {
			listenAddr = "127.0.0.1:" + port
		} else {
			listenAddr = "127.0.0.1:18022"
		}
	}

	app := NewApp()
	server := NewServer(app)
	httpServer := &http.Server{
		Addr:              listenAddr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("CSS 逻辑属性迁移预览器已启动：http://%s/", listenAddr)
	log.Printf("扫描目录默认：%s（可用 ?root= 或请求 root 覆盖）", DefaultRoot())
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Printf("server error: %v", err)
		return 1
	}
	return 0
}

func runCLIScan(args []string) int {
	fs := flag.NewFlagSet("scan", flag.ContinueOnError)
	root := fs.String("root", DefaultRoot(), "component style directory")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	report, err := ScanDirectory(*root)
	if err != nil {
		printCLIError(err)
		return 1
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(report); err != nil {
		printCLIError(err)
		return 1
	}
	return 0
}

func runCLIApply(args []string) int {
	fs := flag.NewFlagSet("apply", flag.ContinueOnError)
	root := fs.String("root", DefaultRoot(), "component style directory")
	ids := fs.String("ids", "", "comma-separated replacement IDs")
	operationID := fs.String("operation-id", "", "idempotency operation id")
	faultPath := fs.String("fault-path", "", "optional fault path/stage")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	req := ImportRequest{
		OperationID:    *operationID,
		Entry:          "cli",
		Root:           *root,
		ReplacementIDs: splitCSV(*ids),
		FaultPath:      *faultPath,
	}
	response, _, err := NewApp().Import(req)
	if err != nil {
		printCLIError(err)
		return 1
	}
	return printCLIJSON(response)
}

func runCLIRevert(args []string) int {
	fs := flag.NewFlagSet("revert", flag.ContinueOnError)
	changeID := fs.String("change", "", "change record ID")
	operationID := fs.String("operation-id", "", "idempotency operation id")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	response, _, err := NewApp().Revert(RevertRequest{
		OperationID: *operationID,
		Entry:       "cli",
		ChangeID:    *changeID,
	})
	if err != nil {
		printCLIError(err)
		return 1
	}
	return printCLIJSON(response)
}

func splitCSV(value string) []string {
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	return out
}

func printCLIJSON(value any) int {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(value); err != nil {
		printCLIError(err)
		return 1
	}
	return 0
}

func printCLIError(err error) {
	fault := asFault(err)
	data, _ := json.MarshalIndent(errorEnvelope{OK: false, Error: fault}, "", "  ")
	fmt.Fprintln(os.Stderr, string(data))
}

func printUsage() {
	fmt.Println(`CSS 物理属性到逻辑属性迁移预览器

用法:
  css-logical-preview serve [-addr 127.0.0.1:18022]
  css-logical-preview scan [-root components]
  css-logical-preview apply -root components -ids R-0001,R-0002 [-operation-id OP] [-fault-path stage:commit]
  css-logical-preview revert -change CHG-000001 [-operation-id OP]

不带子命令时启动 HTTP 服务。`)
}
