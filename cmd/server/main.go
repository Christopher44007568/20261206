// Command server runs the route-level search state migration stub and serves
// the browser demo, multi-version local link samples and test console.
package main

import (
	"flag"
	"log"
	"net/http"

	"searchroute/internal/stub"
)

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	webDir := flag.String("web", "web", "static web directory")
	flag.Parse()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/scenarios", stub.HandleScenarios)
	mux.HandleFunc("GET /api/search/state", stub.HandleSearch)
	mux.HandleFunc("POST /api/search", stub.HandleSearch)
	mux.Handle("/", http.FileServer(http.Dir(*webDir)))

	log.Printf("search route stub listening on http://localhost%s", *addr)
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatal(err)
	}
}
