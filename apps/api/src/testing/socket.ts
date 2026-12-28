/**
 * `app.request` has no Node socket, so `getConnInfo` would throw. Pass this as the
 * third argument to pose as a client at the given address.
 */
export function fromIp(remoteAddress = '203.0.113.1') {
  return { incoming: { socket: { remoteAddress, remotePort: 50_000, remoteFamily: 'IPv4' } } };
}
