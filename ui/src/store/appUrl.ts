// A wildcard is a bind address. Only browser links should use the host
// that served Dash. Hurl and traffic matching need Spin's original address.
export function browserAppUrl(address: string | undefined, hostname: string) {
  return address?.replace(/^(https?:\/\/)(?:0\.0\.0\.0|\[::\])(?=[:/]|$)/, (_, scheme) => scheme + hostname)
}
