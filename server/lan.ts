import os from "node:os";

/**
 * Best-guess LAN IPv4 for this machine — the address a phone on the same wifi
 * would use. Prefers common private ranges and skips loopback / internal /
 * link-local (169.254.x) addresses. Returns null if none found.
 */
export function lanIPv4(): string | null {
  const ifaces = os.networkInterfaces();
  const candidates: { ip: string; iface: string }[] = [];
  for (const name of Object.keys(ifaces)) {
    // Skip virtual / tunnel / bridge interfaces — a phone can't reach the app
    // via a VPN tunnel (utun), a container bridge, or a virtual switch.
    const lname = name.toLowerCase();
    if (/^(utun|tun|tap|vpn|bridge|awdl|llw|vmnet|vboxnet|docker|gif|stf|ppp)/.test(lname)) continue;
    for (const info of ifaces[name] || []) {
      if (info.family !== "IPv4" || info.internal) continue;
      if (info.address.startsWith("169.254.")) continue; // link-local, not routable
      candidates.push({ ip: info.address, iface: name });
    }
  }
  // Rank by: real Wi-Fi/Ethernet interface (en0 first, then other en*), then by
  // typical home/office private range (192.168 → 10 → 172.16/12).
  const ifaceRank = (name: string) => {
    const l = name.toLowerCase();
    if (l === "en0") return 0; // Wi-Fi on most Macs
    if (/^en\d+$/.test(l)) return 1; // other Ethernet/Wi-Fi
    if (/^eth\d+$/.test(l)) return 2; // Linux-style names
    return 3;
  };
  const rangeRank = (ip: string) =>
    ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  candidates.sort((a, b) => ifaceRank(a.iface) - ifaceRank(b.iface) || rangeRank(a.ip) - rangeRank(b.ip));
  return candidates[0]?.ip ?? null;
}

/** The full http URL a phone would open, or null if we can't find a LAN IP. */
export function lanUrl(port: number): string | null {
  const ip = lanIPv4();
  return ip ? `http://${ip}:${port}` : null;
}
