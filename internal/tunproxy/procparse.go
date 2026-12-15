package tunproxy

import (
	"context"
	"encoding/csv"
	"os/exec"
	"strconv"
	"strings"
)

// CommandRunner abstracts process execution for local-proxy discovery.
type CommandRunner interface {
	Run(ctx context.Context, name string, args ...string) ([]byte, error)
}

// ExecRunner runs commands with os/exec.
type ExecRunner struct{}

func (ExecRunner) Run(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	return cmd.CombinedOutput()
}

// ParseNetstatListeners maps listening TCP ports to owning PIDs. IPv4 and
// IPv6 local addresses are both supported; UDP/established rows are ignored.
func ParseNetstatListeners(output string) map[int]uint32 {
	out := map[int]uint32{}
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || !strings.EqualFold(fields[0], "TCP") {
			continue
		}
		if !strings.EqualFold(fields[3], "LISTENING") {
			continue
		}
		local := strings.TrimSpace(fields[1])
		idx := strings.LastIndex(local, ":")
		if idx < 0 || idx == len(local)-1 {
			continue
		}
		port, err := strconv.Atoi(local[idx+1:])
		if err != nil || port < 1 || port > 65535 {
			continue
		}
		pid, err := strconv.ParseUint(fields[4], 10, 32)
		if err != nil {
			continue
		}
		out[port] = uint32(pid)
	}
	return out
}

// ParseTasklistCSV maps PID to image name from `tasklist /FO CSV /NH` output.
func ParseTasklistCSV(output string) map[uint32]string {
	out := map[uint32]string{}
	r := csv.NewReader(strings.NewReader(output))
	r.FieldsPerRecord = -1
	r.LazyQuotes = true
	for {
		rec, err := r.Read()
		if err != nil {
			break
		}
		if len(rec) < 2 {
			continue
		}
		pid, err := strconv.ParseUint(strings.TrimSpace(rec[1]), 10, 32)
		if err != nil {
			continue
		}
		name := strings.TrimSpace(rec[0])
		if name == "" {
			continue
		}
		out[uint32(pid)] = name
	}
	return out
}
