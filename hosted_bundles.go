package main

import (
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"regexp"
	"strings"
)

// Keep executable code on the application origin. Build from the existing
// script order, so desktop, hosted and translated pages use the same files.
type hostedBundles struct {
	pages     map[string]hostedBundle
	bootstrap map[bool]string
	paths     []string
	inlined   map[string]bool
}

type hostedBundle struct{ tags, zh, en, styles, css string }

var pageScriptTag = regexp.MustCompile(`<script src="/([a-z0-9-]+\.js)" defer></script>`)
var pageStyleTag = regexp.MustCompile(`<link rel="stylesheet" href="/([a-z0-9-]+\.css)">`)

func registerHostedBundles(mux *http.ServeMux, assets fs.FS, locale viewerLocale, writePublicConfig func(io.Writer, bool)) hostedBundles {
	out := hostedBundles{pages: map[string]hostedBundle{}, inlined: map[string]bool{}, bootstrap: map[bool]string{}}
	language, err := fs.ReadFile(assets, "lang.js")
	if err != nil || len(language) == 0 {
		return hostedBundles{}
	}
	for _, page := range []string{"index", "analysis", "statistics", "insights"} {
		name := page + ".html"
		html, err := fs.ReadFile(assets, name)
		if err != nil {
			return hostedBundles{}
		}
		// Defer preserves script execution order. Leave a partial tree or
		// interleaved markup untouched rather than reordering its dependencies.
		source := string(html)
		tags := pageScriptTag.FindAllStringSubmatchIndex(source, -1)
		if len(tags) < 4 || source[tags[0][2]:tags[0][3]] != "lang.js" || source[tags[1][2]:tags[1][3]] != "hosted-config.js" {
			return hostedBundles{}
		}
		start := tags[1][0]
		end := tags[1][1]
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
		styles := pageStyleTag.FindAllStringSubmatchIndex(source, -1)
		if len(styles) == 0 {
			return hostedBundles{}
		}
		var css strings.Builder
		last := styles[0][0]
		for _, tag := range styles {
			file := source[tag[2]:tag[3]]
			body, err := fs.ReadFile(assets, file)
			if strings.TrimSpace(source[last:tag[0]]) != "" || err != nil || len(body) == 0 {
				return hostedBundles{}
			}
			css.Write(body)
			css.WriteByte('\n')
			last = tag[1]
			out.inlined[file] = true
		}
		b := hostedBundle{tags: source[start:end], zh: registerViewerJS(mux, base, []byte(zh.String()))}
		b.styles = source[styles[0][0]:last]
		b.css = registerViewerAsset(mux, base, ".css", "text/css; charset=utf-8", []byte(css.String()))
		b.en = b.zh
		if en.String() != zh.String() {
			b.en = registerViewerJS(mux, base, []byte(en.String()))
		}
		out.pages[name] = b
		out.paths = append(out.paths, b.zh, "en/"+b.en, b.css)
	}
	// One public bootstrap per language, shared between all four pages.
	// A map catalogue, base URL or edge change also changes its content hash.
	for _, english := range []bool{false, true} {
		var boot strings.Builder
		prefix := ""
		if english {
			prefix = "en/"
			fmt.Fprintf(&boot, "window.ReplayEnglish=%s;\n", locale.catalog)
		}
		boot.Write(language)
		boot.WriteString("\n;\n")
		writePublicConfig(&boot, english)
		out.bootstrap[english] = registerViewerJS(mux, "page-bootstrap", []byte(boot.String()))
		out.paths = append(out.paths, prefix+out.bootstrap[english])
	}
	out.inlined["lang.js"] = true
	out.inlined["hosted-config.js"] = true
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
	source = strings.Replace(source, `src="/lang.js"`, `src="/`+b.bootstrap[english]+`"`, 1)
	source = strings.Replace(source, v.styles, `<link rel="stylesheet" href="/`+v.css+`">`, 1)
	return strings.Replace(source, v.tags, `<script src="/`+path+`" defer></script>`, 1)
}
