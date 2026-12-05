package simulator

import (
	"sync"
	"testing"
)

func TestConcurrentRequestsReturnDifferentInstances(t *testing.T) {
	factory := NewFactory()
	const count = 64
	instances := make([]Instance, count)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			instances[i] = factory.New("concurrent-request")
		}(i)
	}
	close(start)
	wg.Wait()

	ids := map[string]struct{}{}
	nonces := map[string]struct{}{}
	sequences := map[uint64]struct{}{}
	for _, instance := range instances {
		if instance.Feature != Feature {
			t.Fatalf("unexpected feature %q", instance.Feature)
		}
		ids[instance.InstanceID] = struct{}{}
		nonces[instance.Nonce] = struct{}{}
		sequences[instance.Sequence] = struct{}{}
		if instance.ResetGuard == "" || instance.CreatedAt.IsZero() || instance.PID == 0 {
			t.Fatalf("instance missing checkable fields: %+v", instance)
		}
	}
	if len(ids) != count {
		t.Fatalf("unique instance IDs = %d, want %d", len(ids), count)
	}
	if len(nonces) != count {
		t.Fatalf("unique nonces = %d, want %d", len(nonces), count)
	}
	if len(sequences) != count {
		t.Fatalf("unique sequences = %d, want %d", len(sequences), count)
	}
}

func TestCheckConcurrentReportsAllDistinct(t *testing.T) {
	result := CheckConcurrent(NewFactory(), 20)
	if !result.AllDistinct || result.UniqueIDs != 20 || result.UniqueNonces != 20 {
		t.Fatalf("unexpected batch result: %+v", result)
	}
}
