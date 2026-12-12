//go:build !windows && !darwin

package native

import "errors"

func load(string) (uintptr, error) { return 0, errors.New("unsupported speech runtime") }
