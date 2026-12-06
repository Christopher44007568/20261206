// Command failcenterd runs an end-to-end local demo: it creates a job, drives
// workers with deterministic failures, retries one failure group, then rebuilds
// the center from disk to prove reports and the completed range survive.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"failcenter/failcenter"
	"failcenter/worker"
)

func main() {
	dir := os.Getenv("FAILCENTER_DIR")
	if dir == "" {
		dir = filepath.Join(os.TempDir(), "failcenter-demo")
	}
	if err := run(dir); err != nil {
		fmt.Fprintln(os.Stderr, "demo failed:", err)
		os.Exit(1)
	}
}

func run(dir string) error {
	ctx := context.Background()
	center, err := failcenter.Open(dir)
	if err != nil {
		return err
	}
	defer center.Close()

	if center.JobID() == "" {
		if _, err := center.CreateJob(failcenter.Plan{
			Inputs: []string{"input-A", "input-B", "input-C"},
			Stages: []string{"validate", "transform", "load"},
		}, "demo-bootstrap"); err != nil {
			return err
		}
	}

	w := worker.New(center, worker.Config{
		ID:      "worker-1",
		Handler: demoHandler,
	})
	drain(ctx, w)

	rep, _ := center.BuildReport()
	printReport("after first run", rep)

	if len(rep.ActiveGroups) > 0 {
		g := rep.ActiveGroups[0]
		retry, err := center.RetryGroup(failcenter.RetryRequest{
			GroupID: g.ID, SourceID: "demo-user", Reason: "manual retry",
		})
		if err != nil {
			return err
		}
		fmt.Printf("retry created: %s for group %s\n", retry.ID, g.ID)
		drain(ctx, w)
	}

	rep, _ = center.BuildReport()
	printReport("after retry", rep)

	// Rebuild from the journal: a brand-new center process over the same dir.
	if err := center.Close(); err != nil {
		return err
	}
	rebuilt, err := failcenter.Open(dir)
	if err != nil {
		return err
	}
	defer rebuilt.Close()
	rebuiltReport, _ := rebuilt.BuildReport()
	printReport("after rebuild from journal", rebuiltReport)
	return nil
}

// demoHandler fails input-B/validate once and input-C/load once, then succeeds
// on later attempts.
func demoHandler(_ context.Context, inputID, stage string, attempt int) error {
	if (inputID == "input-B" && stage == "validate" ||
		inputID == "input-C" && stage == "load") && attempt == 1 {
		return worker.Failure{ErrorType: "TRANSIENT", Message: stage + " timed out"}
	}
	return nil
}

func drain(ctx context.Context, w *worker.Worker) {
	for {
		ok, err := w.ProcessOne(ctx)
		if err != nil || !ok {
			return
		}
	}
}

func printReport(title string, rep *failcenter.Report) {
	raw, _ := json.MarshalIndent(rep, "", "  ")
	fmt.Printf("==== %s ====\n%s\n", title, raw)
}
