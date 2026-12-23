package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// NewHandler builds the mux for cfg: the bundle at "/", the runtime
// document at "/config.json", and — only in local mode — the two proxy
// prefixes. assets is the bundle's file tree, rooted at index.html. cfg
// must already have passed Config.Validate.
//
// The bundle is a single-page application whose routes live in the browser
// (web/src/routes), so a path the file tree does not hold is a route, not a
// missing file: it is answered with index.html and the router renders it.
// A path with a file extension is an asset reference, and a missing one
// stays a 404 so a broken reference shows in the network tab rather than
// as HTML parsed as script.
func NewHandler(cfg Config, assets fs.FS) http.Handler {
	doc := NewDocument(cfg)
	csp := CSP(doc)

	mux := http.NewServeMux()
	mux.Handle("/", bundleHandler(assets))
	mux.HandleFunc("/config.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		// doc is a fixed struct of strings; the only way Encode fails here
		// is a write error after headers are already sent, which the caller
		// can do nothing about.
		_ = json.NewEncoder(w).Encode(doc)
	})
	if cfg.Mode == Local {
		mux.Handle("/mill/", unixReverseProxy(cfg.MillSocket, "/mill"))
		mux.Handle("/skift/", unixReverseProxy(cfg.SkiftSocket, "/skift"))
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", csp)
		mux.ServeHTTP(w, r)
	})
}

// bundleHandler serves the bundle's files, and index.html for every path
// that is a route rather than a file. index.html is sent with no-cache so a
// redeploy is seen on the next load, while the hashed assets keep the file
// server's defaults.
func bundleHandler(assets fs.FS) http.Handler {
	files := http.FileServerFS(assets)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if name == "" || name == "index.html" {
			serveIndex(w, r, assets)
			return
		}
		if info, err := fs.Stat(assets, name); err == nil && !info.IsDir() {
			files.ServeHTTP(w, r)
			return
		}
		if isFilePath(name) || !isRoute(r) {
			http.NotFound(w, r)
			return
		}
		serveIndex(w, r, assets)
	})
}

// isFilePath says whether a path that names no file in the bundle is one
// where the bundle keeps files, so it is a missing file, a 404, and never
// index.html (a missing script answered with HTML would be parsed as
// script). The bundle keeps them where Vite emits them: under assets/, or
// at the top (a favicon, robots.txt), with an extension. Any other path is
// a route, dots and all: a worker's page is /workers/<user@host>, and a
// user or host name can hold a dot (console#145).
func isFilePath(name string) bool {
	if strings.HasPrefix(name, "assets/") {
		return true
	}
	return !strings.Contains(name, "/") && path.Ext(name) != ""
}

// isRoute says whether a request that names no file is one the router
// answers: a page load, and never a call to a service prefix, which the mux
// routes in local mode and which stays a 404 in tailnet mode.
func isRoute(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	p := r.URL.Path
	return !strings.HasPrefix(p, "/mill/") && !strings.HasPrefix(p, "/skift/")
}

func serveIndex(w http.ResponseWriter, r *http.Request, assets fs.FS) {
	index, err := fs.ReadFile(assets, "index.html")
	if err != nil {
		http.Error(w, "steading: the bundle has no index.html", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = w.Write(index)
}
