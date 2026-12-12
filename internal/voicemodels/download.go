package voicemodels

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"engineering-flow-platform-spark/internal/portalapi"
)

// The profile advertises files on the Portal itself. Do not let a redirect
// send the token to another host, even one under the same domain.
func download(ctx context.Context, client portalapi.Client, r Resource, dir string, report func(int64)) (installed, error) {
	ask, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	req, err := client.Request(ask, http.MethodGet, r.URL, nil)
	if err != nil {
		return installed{}, err
	}
	req.Header.Set("Accept", "application/zip, application/octet-stream")
	httpClient := client.HTTP
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	local := *httpClient
	local.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := local.Do(req)
	if err != nil {
		return installed{}, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusUpgradeRequired:
		if client.Ended != nil {
			client.Ended(ctx)
		}
		if resp.StatusCode == http.StatusUnauthorized {
			return installed{}, portalapi.ErrSignedOut
		}
		return installed{}, portalapi.ErrTooOld
	default:
		return installed{}, fmt.Errorf("the Portal answered %d", resp.StatusCode)
	}
	if resp.ContentLength >= 0 && resp.ContentLength != r.Size {
		return installed{}, errors.New("unexpected download size")
	}
	file := filepath.Join(dir, "download.zip")
	out, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return installed{}, err
	}
	defer os.Remove(file)
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, sum, counter(report)), io.LimitReader(resp.Body, r.Size+1))
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return installed{}, err
	}
	if n != r.Size || hex.EncodeToString(sum.Sum(nil)) != r.SHA256 {
		return installed{}, errors.New("the voice package does not match the Portal's size or checksum")
	}
	return unpack(ctx, r, file, dir)
}

type counter func(int64)

func (report counter) Write(b []byte) (int, error) {
	report(int64(len(b)))
	return len(b), nil
}

// Voice packages contain data only. Do not inherit execute bits, accept
// symbolic links, use a program entry point or descend into subdirectories.
func unpack(ctx context.Context, r Resource, file, dir string) (installed, error) {
	reader, err := zip.OpenReader(file)
	if err != nil {
		return installed{}, err
	}
	defer reader.Close()
	want := files[r.ID]
	result := installed{SHA256: r.SHA256, Dir: filepath.Base(dir), Files: map[string]stamp{}}
	if len(reader.File) != len(want) {
		return installed{}, errors.New("unexpected number of files in voice package")
	}
	for _, entry := range reader.File {
		limit, ok := want[entry.Name]
		_, duplicate := result.Files[entry.Name]
		if !ok || duplicate || !entry.Mode().IsRegular() || entry.UncompressedSize64 == 0 || entry.UncompressedSize64 > uint64(limit) {
			return installed{}, errors.New("unexpected or oversized file in voice package")
		}
		path := filepath.Join(dir, entry.Name)
		if err := writeEntry(ctx, path, entry); err != nil {
			return installed{}, err
		}
		info, err := os.Stat(path)
		if err != nil {
			return installed{}, err
		}
		result.Files[entry.Name] = stamp{Size: info.Size(), Modified: info.ModTime().UnixNano()}
	}
	return result, nil
}

func writeEntry(ctx context.Context, path string, entry *zip.File) error {
	src, err := entry.Open()
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	// Reading to EOF also checks the zip member's CRC.
	n, err := io.Copy(dst, io.LimitReader(cancelReader{ctx, src}, int64(entry.UncompressedSize64)+1))
	if closeErr := dst.Close(); err == nil {
		err = closeErr
	}
	if err == nil && uint64(n) != entry.UncompressedSize64 {
		return errors.New("a voice file has an unexpected size")
	}
	return err
}

type cancelReader struct {
	ctx context.Context
	io.Reader
}

func (r cancelReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}
