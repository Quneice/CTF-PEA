package db

import "testing"

func TestNowIsStrictlyIncreasing(t *testing.T) {
	d, err := Open(testDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })

	var first, second, third string
	if err := d.QueryRow(`SELECT now(), now(), now()`).Scan(&first, &second, &third); err != nil {
		t.Fatal(err)
	}
	if !(first < second && second < third) {
		t.Fatalf("now() must be strictly increasing: %q, %q, %q", first, second, third)
	}
}
