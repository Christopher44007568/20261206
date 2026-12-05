// Command freezed runs a demo HTTP server exposing the page freeze/resume
// state machine through the fixed-structure request proxy.
package main

import (
	"log"
	"net/http"
	"os"

	"github.com/Christopher44007568/20261206/freeze"
	"github.com/Christopher44007568/20261206/proxy"
)

func main() {
	registry := freeze.NewRegistry()
	handler := proxy.New(registry)

	address := ":19091"
	if port := os.Getenv("PORT"); port != "" {
		address = ":" + port
	}
	log.Printf("freeze/resume demo listening on %s (protocol %s)", address, freeze.ProtocolVersion)
	log.Printf("try: curl -H 'X-Client-Version: 1.0.0' http://localhost%s/v1/sample/freeze", address)
	if err := http.ListenAndServe(address, handler); err != nil {
		log.Fatal(err)
	}
}
