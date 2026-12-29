//go:build !unix

package plugin

import "os/exec"

// CommandContext already cancels a directly launched CLI executable.
func isolateCLIProcess(_ *exec.Cmd) {}
