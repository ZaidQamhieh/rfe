package main

import (
	"net"
	"net/http"
)

// fromLoopback returns a client like c whose connections leave from another
// loopback address, so the agent sees a second pairing source (one live
// pairing request is kept per source).
func fromLoopback(c *http.Client, ip string) *http.Client {
	tr := c.Transport.(*http.Transport).Clone()
	tr.DialContext = (&net.Dialer{LocalAddr: &net.TCPAddr{IP: net.ParseIP(ip)}}).DialContext
	return &http.Client{Timeout: c.Timeout, Transport: tr}
}
