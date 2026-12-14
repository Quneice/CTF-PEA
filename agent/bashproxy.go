package agent

// bashProxyConfig carries the capture-aware proxy override for Bash child
// processes. SetBashProxy is authoritative once called — an explicitly empty
// pair means "no proxy / no CA", not "fall back to the WebFetch proxy".
//
// The WebFetch proxy and the traffic-tool prompt gating keep using the older
// proxyAddr/proxyCACert fields (capture state at run start); only Bash gets the
// stable forwarder + combined CA bundle that survives a live capture toggle.
type bashProxyConfig struct {
	addr string
	ca   string
	set  bool
}

func (c *bashProxyConfig) Configure(addr, caBundle string) {
	c.addr, c.ca, c.set = addr, caBundle, true
}

func (c *bashProxyConfig) Resolve(fallbackAddr, fallbackCA string) (string, string) {
	if c.set {
		return c.addr, c.ca
	}
	return fallbackAddr, fallbackCA
}
