/** Discovery-source bucketing for pending inventory devices.
 *
 * A device may be observed by more than one discovery path (e.g. an IP scan and
 * a Proxmox import); `discovery_sources` holds every one. These helpers map that
 * raw list to the UI's filter/badge buckets so a merged device shows under each
 * matching filter and renders one badge per source.
 */
import type { PendingDevice } from '@/types'

export type SourceBucket = 'ip' | 'zigbee' | 'zwave' | 'proxmox' | 'unifi' | 'rack' | 'canvas'

export const SOURCE_META: Record<SourceBucket, { color: string; label: string }> = {
  zigbee: { color: '#00d4ff', label: 'ZIGBEE' },
  zwave: { color: '#ff6e00', label: 'Z-WAVE' },
  proxmox: { color: '#e57000', label: 'PROXMOX' },
  unifi: { color: '#0559c9', label: 'UNIFI' },
  ip: { color: '#a855f7', label: 'IP' },
  rack: { color: '#39d353', label: 'RACK' },
  // Documented straight on a canvas — no scan ever saw it.
  canvas: { color: '#8b949e', label: 'CANVAS' },
}

// Stable badge order (IP first — it's the primary discovery path).
const SOURCE_ORDER: SourceBucket[] = ['ip', 'proxmox', 'unifi', 'zigbee', 'zwave', 'rack', 'canvas']

/** Map a raw source tag to its filter bucket. Handles both the short flags
 *  (zigbee/zwave/proxmox) and the gateway-named discovery_source values
 *  (zigbee2mqtt/zwavejs2mqtt) the mesh importers write. */
function classify(s: string): SourceBucket {
  if (s === 'zwave' || s === 'zwavejs2mqtt') return 'zwave'
  if (s === 'zigbee' || s === 'zigbee2mqtt' || s === 'zha') return 'zigbee'
  if (s === 'proxmox' || s === 'proxmox_cluster') return 'proxmox'
  // Adopted gear and clients alike: one UniFi filter.
  if (s === 'unifi' || s === 'unifi-client') return 'unifi'
  // Created from a rack canvas: inventory gear that never lands on a logical
  // canvas.
  if (s === 'rack') return 'rack'
  // Drawn on a canvas rather than discovered.
  if (s === 'canvas') return 'canvas'
  return 'ip' // arp / mdns / tcp / anything else → IP scan
}

/** Every source bucket that has observed this device. A device found by both an
 *  IP scan and a Proxmox import returns {ip, proxmox}. */
export function sourceBuckets(d: PendingDevice): Set<SourceBucket> {
  // `discovery_sources` is the full multi-source set (scan + Proxmox merges);
  // fall back to the single `discovery_source`, and always fold in the `source`
  // flag the mesh importers set (zigbee/zwave) which the strings above miss.
  const raw = [
    ...(d.discovery_sources && d.discovery_sources.length > 0
      ? d.discovery_sources
      : d.discovery_source ? [d.discovery_source] : []),
    ...(d.source ? [d.source] : []),
  ]
  const buckets = new Set<SourceBucket>()
  for (const s of raw) buckets.add(classify(s))
  if (buckets.size === 0) {
    // No source recorded — legacy heuristic (mesh rows carry a non-pve ieee).
    if (d.ieee_address && !d.ieee_address.startsWith('pve-')) buckets.add('zigbee')
    else buckets.add('ip')
  }
  return buckets
}

/**
 * Created from a rack canvas. Such an entry describes a mount (a chassis, a
 * patch panel, a shelf), so it is never placed on a logical canvas — the
 * approve paths refuse it on both sides of the wire.
 */
export function isRackDevice(d: PendingDevice): boolean {
  return sourceBuckets(d).has('rack')
}

/** Ordered bucket list for badge rendering. */
export function orderedSources(d: PendingDevice): SourceBucket[] {
  const buckets = sourceBuckets(d)
  return SOURCE_ORDER.filter((b) => buckets.has(b))
}
