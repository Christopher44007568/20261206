// Command mockapi serves the mock migration API used by the local-state
// serializer. Responses are artificially delayed (MOCK_DELAY, default
// 150ms) so clients can exercise stale-result handling.
package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"time"

	"localstate/mockapi"
)

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	delay := flag.Duration("delay", 150*time.Millisecond, "default response latency")
	flag.Parse()
	if v := os.Getenv("MOCK_DELAY"); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			*delay = d
		}
	}

	initial := []byte(`{"version":1,"filter":"status:open","sort":"-created","ui":{"sidebar":true}}`)
	srv := mockapi.NewServer(initial, *delay)
	log.Printf("mockapi listening on %s (delay=%s)", *addr, *delay)
	log.Fatal(http.ListenAndServe(*addr, srv.Handler()))
}
