package main

import (
	"io/fs"
	"net/http"
	"regexp"
	"strings"
)

// Keep executable code on the application origin. Build from the existing
// script order, so desktop, hosted and translated pages use the same files.
type hostedBundles struct {
	pages   map[string]hostedBundle
	paths   []string
	inlined map[string]bool
}

type hostedBundle struct{ tags, zh, en string }

var pageScriptTag = regexp.MustCompile(`<script src="/([a-z0-9-]+\.js)" defer></script>`)

func registerHostedBundles(mux *http.ServeMux, assets fs.FS, locale viewerLocale) hostedBundles {
	out := hostedBundles{pages: map[string]hostedBundle{}, inlined: map[string]bool{}}
	for _, page := range []string{"index", "analysis", "statistics", "insights"} {
		name := page + ".html"
		html, err := fs.ReadFile(assets, name)
		if err != nil {
			return hostedBundles{}
		}
		// Leave the language bootstrap and dynamic site configuration separate.
		// Decline to combine non-contiguous scripts or a partial development tree.
		source := string(html)
		tags := pageScriptTag.FindAllStringSubmatchIndex(source, -1)
		if len(tags) < 4 || source[tags[0][2]:tags[0][3]] != "lang.js" || source[tags[1][2]:tags[1][3]] != "hosted-config.js" {
			return hostedBundles{}
		}
		start := tags[2][0]
		end := start
		var zh, en strings.Builder
		for _, tag := range tags[2:] {
			if strings.TrimSpace(source[end:tag[0]]) != "" {
				return hostedBundles{}
			}
			end = tag[1]
			file := source[tag[2]:tag[3]]
			body, err := fs.ReadFile(assets, file)
			if err != nil || len(body) == 0 {
				return hostedBundles{}
			}
			raw := string(body)
			zh.WriteString(raw)
			zh.WriteString("\n;\n")
			if file != "icons.js" && localizedScript(file) {
				raw = strings.ReplaceAll(locale.source(file, raw), "'zh-CN'", "'en-US'")
			}
			en.WriteString(raw)
			en.WriteString("\n;\n")
			out.inlined[file] = true
		}
		// Register each distinct body once. The request handler removes the
		// language prefix before dispatch, including when both bodies match.
		base := "page-" + page
		b := hostedBundle{tags: source[start:end], zh: registerViewerJS(mux, base, []byte(zh.String()))}
		b.en = b.zh
		if en.String() != zh.String() {
			b.en = registerViewerJS(mux, base, []byte(en.String()))
		}
		out.pages[name] = b
		out.paths = append(out.paths, b.zh, "en/"+b.en)
	}
	// Classic workers also import these as standalone files, in either locale.
	for _, file := range []string{"analysis-core.js", "heat-compare.js", "search-areas.js", "search-engine.js", "playback.js"} {
		delete(out.inlined, file)
	}
	return out
}

func (b hostedBundles) rewrite(page, source string, english bool) string {
	v, ok := b.pages[page]
	if !ok {
		return source
	}
	path := v.zh
	if english {
		path = v.en
	}
	return strings.Replace(source, v.tags, `<script src="/`+path+`" defer></script>`, 1)
}
