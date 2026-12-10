package server

import (
	"context"
	"net"
	"net/http"
	"net/http/httputil"
	"strings"
)

// unixReverseProxy forwards a request to the unix socket at socketPath,
// after removing stripPrefix from the path, so the peer uid the service
// sees is this process's — the local-mode boundary. docs/architecture.md
// §Request path, local mode.
func unixReverseProxy(socketPath, stripPrefix string) http.Handler {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socketPath)
		},
	}
	return &httputil.ReverseProxy{
		Transport: transport,
		// Flush every write at once. skift's WatchEvents and mill's
		// WatchRuns are server streams: a message held in a buffer is an
		// update the screen does not show (console#42). ReverseProxy
		// already flushes a response of unknown length this way; this says
		// so rather than rely on it.
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "http"
			pr.Out.URL.Host = "unix"
			pr.Out.Host = pr.In.Host
			path := strings.TrimPrefix(pr.In.URL.Path, stripPrefix)
			if path == "" {
				path = "/"
			}
			pr.Out.URL.Path = path
			pr.Out.URL.RawQuery = pr.In.URL.RawQuery
		},
	}
}
