//go:build js && wasm

package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
	"syscall/js"
)

// Worker FileReaderSync provides random access without copying the entire DEM
// into WebAssembly memory. archive/zip uses the same reader for its directory.
type browserFile struct {
	size int64
	read js.Value
}

func (file browserFile) ReadAt(dst []byte, offset int64) (int, error) {
	if offset < 0 || offset >= file.size {
		return 0, io.EOF
	}
	chunk := file.read.Invoke(float64(offset), len(dst))
	n := js.CopyBytesToGo(dst, chunk)
	if n != len(dst) {
		return n, io.EOF
	}
	return n, nil
}

const maxOfflineDemoBytes = 2 << 30

type offlineMember struct {
	Name          string `json:"name"`
	Size          uint64 `json:"size"`
	ContentSHA256 string `json:"contentSHA256,omitempty"`
}

// Hash the complete uncompressed file, including any bytes after the demo end marker.
func browserContentSHA256(src io.Reader, size int64) (string, error) {
	h := sha256.New()
	n, err := io.Copy(h, src)
	if err != nil {
		return "", err
	}
	if n != size {
		return "", io.ErrUnexpectedEOF
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func offlineEntries(file browserFile) ([]*zip.File, error) {
	r, err := zip.NewReader(file, file.size)
	if err != nil {
		return nil, errors.New("无法读取 ZIP 目录，请确认压缩包完整")
	}
	entries := make([]*zip.File, 0)
	names := make(map[string]bool)
	for _, f := range r.File {
		if f.FileInfo().IsDir() || !safeArchiveMember(f.Name) {
			continue
		}
		if names[f.Name] {
			return nil, errors.New("ZIP 中存在重名的 Demo 条目")
		}
		names[f.Name] = true
		if f.UncompressedSize64 > 0 && f.UncompressedSize64 <= maxOfflineDemoBytes {
			entries = append(entries, f)
		}
	}
	if len(entries) == 0 {
		return nil, errors.New("ZIP 中没有可读取的 .dem 文件（单个录像最大 2 GiB）")
	}
	return entries, nil
}

func sendOfflineJSON(send js.Value, key string, data any) error {
	encoded, err := json.Marshal(data)
	if err != nil {
		return err
	}
	output := js.Global().Get("Uint8Array").New(len(encoded))
	js.CopyBytesToJS(output, encoded)
	send.Invoke(key, output)
	return nil
}

func processBrowserFile(req js.Value) error {
	file := browserFile{size: int64(req.Get("size").Float()), read: req.Get("read")}
	send := req.Get("send")
	name := req.Get("name").String()
	size := file.size
	if size <= 0 {
		return errors.New("所选文件为空")
	}
	var src io.Reader = io.NewSectionReader(file, 0, size)
	derived := req.Get("derived").String()
	tactics := req.Get("tactics")
	if req.Get("evidence").Bool() || derived == "statistics" || derived == "analysis" || tactics.Type() == js.TypeString {
		var replay DemoData
		if err := json.NewDecoder(src).Decode(&replay); err != nil {
			return errors.New("浏览器中的回放数据不完整，请重新导入该录像")
		}
		if replay.ID != req.Get("id").String() {
			return errors.New("浏览器回放与所选录像不匹配")
		}
		if derived == "analysis" {
			return sendOfflineJSON(send, "analysis", BuildAnalysis(&replay))
		}
		if derived == "statistics" {
			return sendOfflineJSON(send, "statistics", BuildStatistics(&replay))
		}
		if tactics.Type() == js.TypeString {
			var q tacticalQuery
			if err := json.Unmarshal([]byte(tactics.String()), &q); err != nil {
				return err
			}
			result, err := searchTacticalRounds(context.Background(), &replay, q)
			if err != nil {
				return err
			}
			return sendOfflineJSON(send, "result", result)
		}
		scope := insightsRequest{Team: req.Get("team").String(), PlayerID: req.Get("playerId").String()}
		stats := BuildStatistics(&replay)
		spatial := newSpatialBuilder()
		if err := spatial.observe(context.Background(), &replay, stats, scope); err != nil {
			return err
		}
		if err := sendOfflineJSON(send, "match", summarizeInsightsMatch(&replay, stats, scope)); err != nil {
			return err
		}
		return sendOfflineJSON(send, "spatial", spatial.report())
	}
	isArchive := req.Get("archive").Bool()
	fingerprint := req.Get("fingerprint").Truthy()
	if isArchive {
		entries, err := offlineEntries(file)
		if err != nil {
			return err
		}
		if req.Get("list").Bool() || fingerprint {
			members := make([]offlineMember, 0, len(entries))
			for _, f := range entries {
				m := offlineMember{Name: f.Name, Size: f.UncompressedSize64}
				if fingerprint {
					reader, err := f.Open()
					if err != nil {
						return err
					}
					m.ContentSHA256, err = browserContentSHA256(reader, int64(m.Size))
					reader.Close()
					if err != nil {
						return fmt.Errorf("%s：%w", f.Name, err)
					}
				}
				members = append(members, m)
			}
			return sendOfflineJSON(send, "members", members)
		}
		var selected *zip.File
		member := req.Get("member").String()
		for _, f := range entries {
			if f.Name == member || (member == "" && len(entries) == 1) {
				selected = f
				break
			}
		}
		if selected == nil {
			return errors.New("请先从 ZIP 中选择一个 Demo")
		}
		r, err := selected.Open()
		if err != nil {
			return err
		}
		defer r.Close()
		name = path.Base(selected.Name)
		size = int64(selected.UncompressedSize64)
		src = r
	} else if !strings.EqualFold(path.Ext(name), ".dem") || size > maxOfflineDemoBytes {
		return errors.New("请选择不超过 2 GiB 的 .dem 文件")
	}
	if fingerprint {
		digest, err := browserContentSHA256(src, size)
		if err != nil {
			return err
		}
		return sendOfflineJSON(send, "members", []offlineMember{{Size: uint64(size), ContentSHA256: digest}})
	}
	progress := req.Get("progress")
	replay, err := parseDemoReader(context.Background(), src, size, req.Get("id").String(), name, func(n float64) {
		progress.Invoke(n * .85)
	})
	if err != nil {
		return err
	}
	req.Get("metadata").Invoke(replay.Name, replay.Map, replay.MovementVersion, replay.ViewVersion)
	if isArchive {
		// The parser can stop at a demo end marker before ZIP validates its CRC.
		if _, err := io.Copy(io.Discard, src); err != nil {
			return fmt.Errorf("ZIP 校验失败：%w", err)
		}
	}
	if err := sendOfflineJSON(send, "analysis", BuildAnalysis(replay)); err != nil {
		return err
	}
	progress.Invoke(.91)
	if err := sendOfflineJSON(send, "statistics", BuildStatistics(replay)); err != nil {
		return err
	}
	progress.Invoke(.96)
	return sendOfflineJSON(send, "replay", replay)
}

func main() {
	js.Global().Set("parseBrowserDemo", js.FuncOf(func(_ js.Value, args []js.Value) (message any) {
		defer func() {
			if x := recover(); x != nil {
				message = fmt.Sprintf("浏览器解析失败：%v", x)
			}
		}()
		if err := processBrowserFile(args[0]); err != nil {
			return err.Error()
		}
		return nil
	}))
	select {}
}
