package main

import (
	"flag"
	"log"

	"errgrouper/server"
)

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	flag.Parse()
	if err := server.Run(*addr); err != nil {
		log.Fatal(err)
	}
}
