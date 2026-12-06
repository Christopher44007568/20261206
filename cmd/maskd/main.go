// Command maskd runs the mask input validator as a backend HTTP process.
//
// It accepts validation and confirmation requests from many entry points in
// parallel, records each request's origin, reconciles late responses into a
// per-entry history, protects explicit confirmations, and persists accepted
// data through a retrying writeback queue with a dead-letter store.
package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"

	"maskkit/mask"
	"maskkit/validator"
)

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	flag.Parse()

	registry, err := mask.NewRegistry()
	if err != nil {
		log.Fatalf("load mask rules: %v", err)
	}
	sink := validator.NewMemorySink()
	svc := validator.New(registry, sink)

	server := &http.Server{Addr: *addr, Handler: svc.HTTPHandler()}
	go func() {
		log.Printf("maskd listening on %s", *addr)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	log.Printf("shutting down: draining writeback queue")
	svc.Shutdown()
	if dead := svc.DeadLetters(); len(dead) > 0 {
		log.Printf("WARNING: %d items remain in the dead-letter store", len(dead))
	}
	log.Printf("final metrics: %+v", svc.Metrics())
}
