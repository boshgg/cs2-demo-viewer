package main

import (
	"encoding/json"
	"io/fs"
	"maps"
	"sort"
	"strings"
)

type localeContextKey struct{}

type viewerLocale struct {
	catalog []byte
	sources map[string]*strings.Replacer
}

// Compile the UI source phrases once. Some short labels differ by workspace,
// e.g. a round phase on the map and a half in the statistics workspace.
func newViewerLocale(assets fs.FS) viewerLocale {
	combined := map[string]string{}
	domains := map[string]map[string]string{}
	files, _ := fs.Glob(assets, "locales/*.en.json")
	for _, file := range files {
		src, err := fs.ReadFile(assets, file)
		if err != nil {
			panic(err)
		}
		var entries map[string]string
		if err := json.Unmarshal(src, &entries); err != nil {
			panic(file + ": " + err.Error())
		}
		delete(entries, "")
		domain := strings.TrimSuffix(strings.TrimPrefix(file, "locales/"), ".en.json")
		domains[domain] = entries
		maps.Copy(combined, entries)
	}
	keys := make([]string, 0, len(combined))
	for key := range combined {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if len(keys[i]) == len(keys[j]) {
			return keys[i] < keys[j]
		}
		return len(keys[i]) > len(keys[j])
	})
	sources := map[string]*strings.Replacer{}
	for domain, entries := range domains {
		pairs := make([]string, 0, len(keys)*2)
		for _, key := range keys {
			value, ok := entries[key]
			if !ok {
				value = combined[key]
			}
			pairs = append(pairs, key, value)
		}
		sources[domain] = strings.NewReplacer(pairs...)
	}
	data, _ := json.Marshal(combined)
	return viewerLocale{sources: sources, catalog: data}
}

func (l viewerLocale) source(name, value string) string {
	domain := "replay"
	switch {
	case strings.Contains(name, "insights"):
		domain = "ai"
	case strings.HasPrefix(name, "analysis"), strings.HasPrefix(name, "heat"), strings.HasPrefix(name, "tactical"):
		domain = "map"
	case strings.HasPrefix(name, "statistics"), strings.HasPrefix(name, "impact"), strings.HasPrefix(name, "team-economy"), name == "postplant.js", name == "trades.js":
		domain = "stats"
	}
	if translator := l.sources[domain]; translator != nil {
		return translator.Replace(value)
	}
	return value
}

func localizedScript(name string) bool {
	return strings.HasSuffix(name, ".js") && name != "offline-go.js" && name != "offline-shell.js"
}
