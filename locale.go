package main

import (
	"encoding/json"
	"fmt"
	"html"
	"io/fs"
	"maps"
	"net/url"
	"sort"
	"strings"
)

type localeContextKey struct{}

// Insert after the workspace URL rewrite so that the main site link never
// points back at /viewer/ or /viewer/en/.
func siteHomeLink(english bool) string {
	title, label := "返回 BoshGG 首页", "首页"
	if english {
		title, label = "Back to BoshGG home", "Home"
	}
	return fmt.Sprintf(`<a class="site-home" href="/" aria-label="%s" title="%s"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg><strong>BOSHGG</strong><span>%s</span></a>`, title, title, label)
}

// Render real links in the first response, including when the language script
// is still downloading or the user opens a link in a separate tab.
func languageLinks(base string, page *url.URL, english bool) string {
	path := strings.TrimPrefix(page.Path, "/")
	query := page.Query()
	query.Del("lang")
	en := url.URL{Path: base + "en/" + path, RawQuery: query.Encode()}
	query.Set("lang", "zh")
	zh := url.URL{Path: base + path, RawQuery: query.Encode()}
	return fmt.Sprintf(`<div class="viewer-language" role="group" aria-label="中文 / English"><a data-viewer-lang="zh" lang="zh-CN" hreflang="zh-CN" aria-current="%t" href="%s">中文</a><a data-viewer-lang="en" lang="en" hreflang="en" aria-current="%t" href="%s">English</a></div>`,
		!english, html.EscapeString(zh.String()), english, html.EscapeString(en.String()))
}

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
	// Search accepts both languages at once, including bilingual callout data.
	// Translating the vocabulary itself would destroy aliases on the English page.
	if strings.HasPrefix(name, "search-") {
		return value
	}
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
